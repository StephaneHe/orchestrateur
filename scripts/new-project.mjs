#!/usr/bin/env node
// ============================================================================
// scripts/new-project.mjs — fleet project scaffolder
// ============================================================================
//
// Creates (or completes) a fleet project from templates/project/ and
// registers it in config.json.
//
// Usage:
//   node scripts/new-project.mjs <name>
//   node scripts/new-project.mjs <name> --path I:\Dev\<name>
//   node scripts/new-project.mjs <name> --tools "Read,Edit,Write,Bash"
//   node scripts/new-project.mjs <name> --model claude-sonnet-4-6
//
// OUTILS (0.28.0) — règle utilisateur : « tous les projets doivent avoir droit
// au web et à la lecture ». defaults.allowedTools vaut désormais
// Read,Edit,Write,Bash,WebFetch,WebSearch,Grep,Glob et un nouveau projet en
// HÉRITE (pas d'entrée `tools`). `--tools` ne sert plus qu'à AJOUTER des
// outils : il est fusionné avec le défaut, un projet n'a jamais moins que lui.
// `--web` (0.27.0) est obsolète : accepté sans effet, pour ne pas casser de
// commande existante.
//
// PRÊT À TOURNER (0.30.0) — règle utilisateur : « les autorisations auraient
// dû être données à la création ». Le projet reçoit un .claude/settings.json
// (outils standard + PowerShell) et son workspace est marqué de confiance dans
// ~/.claude.json : sans cela, claude -p ignore les permissions du projet.
// Voir workspace-trust.mjs.
//
// EN SERVICE (0.109.0) — règle utilisateur : « Tout nouveau musicien est sensé
// en être ». Le projet est mis en service dans les pipelines obligatoires
// (serviceNewProject de pipeline-onboard.mjs) : dépôt git (dossier neuf
// seulement), suite de tests vérifiée verte (générée si le projet n'en déclare
// aucune et n'a pas d'autre pile), .orchestrateur/pipeline.json commité,
// enforcement.projects. Impossible ⇒ « ⚠ HORS SERVICE » avec la raison, code 67.
// Depuis 0.145.0, la commande de test doit aussi passer dans une copie propre
// du commit (git worktree, clean-copy-check.mjs), sinon hors service.
//
// DESIGN — deterministic + idempotent:
//   • No LLM in the loop. Pure mechanics, like restart-orchestrateur.mjs.
//   • NEVER overwrites an existing file. Missing → created. Present →
//     left untouched, logged "exists, skipped". Running this on an
//     already-scaffolded project therefore only fills in what's missing;
//     it can never clobber real work.
//   • config.json entry added only if absent (matched by name). Present →
//     logged "exists, skipped", never duplicated.
//   • Does NOT restart the server. The new project is picked up by the
//     server's 3s config poll for watchers; a restart is the operator's
//     call.
//
// Exit codes: 0 = success (including full no-op), 64 = usage error,
//             65 = template missing, 66 = filesystem/config write failure,
//             67 = scaffolded but NOT in pipeline service (reason printed).
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { STANDARD_TOOLS, ensureProjectPermissions, trustWorkspace } from './workspace-trust.mjs';
import { serviceNewProject } from './pipeline-onboard.mjs';
import { registerDownloadApp } from './downloads-register.mjs';
import { snapshotProd, enforceProdClean, refusalText } from './prod-tracked-guard.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Même racine alternative que dispatch.mjs, pour les recettes (jamais en prod).
const ROOT          = process.env.DISPATCH_ROOT_FOR_TESTS
  ? path.resolve(process.env.DISPATCH_ROOT_FOR_TESTS)
  : path.resolve(__dirname, '..');
const TEMPLATE_DIR  = path.join(ROOT, 'templates', 'project');
const CONFIG_PATH   = path.join(ROOT, 'config.json');
const DEFAULT_DEV_ROOT = 'I:\\Dev';

function log(msg)  { console.log(`[new-project] ${msg}`); }
function warn(msg) { console.warn(`[new-project] ${msg}`); }
function die(msg, code = 64) { console.error(`[new-project] ${msg}`); process.exit(code); }

// ---------- argv ------------------------------------------------------------
//
// Hand-rolled parse (no dependency). Flags may appear in any order after the
// project name; each takes exactly one value.

const argv = process.argv.slice(2);
if (argv.length < 1 || argv[0].startsWith('--')) {
  die('usage: node scripts/new-project.mjs <name> [--path <dir>] [--tools "Read,Edit,Write,Bash"] [--model <id>] [--web]');
}

const name = argv[0];

// Project names are interpolated into paths and matched against the config
// allowlist by the server — keep them boring and filesystem-safe.
if (!/^[A-Za-z][A-Za-z0-9._-]{0,63}$/.test(name)) {
  die(`invalid project name "${name}" — must start with a letter and contain only letters, digits, dot, dash, underscore (max 64 chars)`);
}

const opts = { path: null, tools: null, model: null };
let web = false;
for (let i = 1; i < argv.length; i++) {
  const flag = argv[i];
  if (!flag.startsWith('--')) die(`unexpected argument "${flag}"`);
  if (flag === '--web') { web = true; continue; }   // drapeau sans valeur
  const key = flag.slice(2);
  if (!(key in opts)) die(`unknown flag "${flag}" — supported: --path, --tools, --model, --web`);
  if (i + 1 >= argv.length) die(`${flag} requires a value`);
  opts[key] = argv[++i];
}

const projectPath = path.resolve(opts.path || path.join(DEFAULT_DEV_ROOT, name));

// ---------- template substitution -------------------------------------------

// Only two placeholders exist, both injected here. `new Date()` is fine:
// this is an ordinary Node script, not a replayable workflow.
const SUBSTITUTIONS = {
  '{{NAME}}': name,
  '{{DATE}}': new Date().toISOString().slice(0, 10),   // YYYY-MM-DD
};

function substitute(text) {
  let out = text;
  for (const [needle, value] of Object.entries(SUBSTITUTIONS)) {
    out = out.split(needle).join(value);
  }
  return out;
}

/** Recursively list template files as paths relative to TEMPLATE_DIR. */
function listTemplateFiles(dir, prefix = '') {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? path.join(prefix, entry.name) : entry.name;
    if (entry.isDirectory())   out.push(...listTemplateFiles(path.join(dir, entry.name), rel));
    else if (entry.isFile())   out.push(rel);
  }
  return out;
}

// ---------- run -------------------------------------------------------------

if (!fs.existsSync(TEMPLATE_DIR)) {
  die(`template directory missing: ${TEMPLATE_DIR}`, 65);
}

// 0.239.1 (incident 2026-11-30, v0.238.0 jump refused): in the production
// checkout this script only writes gitignored files; anything tracked it would
// still change is put back and reported (exit 66). See prod-tracked-guard.mjs.
const prodSnapshot = snapshotProd(ROOT);

const created = [];
const skipped = [];
const scaffolded = [];      // template files created in this run (committed by step 5)
let fresh = false;          // folder created or empty: holds nothing but our scaffolding

// 1. Project directory ------------------------------------------------------
try {
  if (fs.existsSync(projectPath)) {
    if (!fs.statSync(projectPath).isDirectory()) {
      die(`path exists but is not a directory: ${projectPath}`, 66);
    }
    fresh = fs.readdirSync(projectPath).length === 0;
    log(`dir  ${projectPath} — exists, skipped`);
    skipped.push('<project dir>');
  } else {
    fs.mkdirSync(projectPath, { recursive: true });
    fresh = true;
    log(`dir  ${projectPath} — created`);
    created.push('<project dir>');
  }
} catch (e) {
  die(`cannot create project directory: ${e.message}`, 66);
}

// 2. Template files ---------------------------------------------------------
//
// The existence check + write are deliberately NOT atomic-guarded: this is a
// single-operator local tool, and the failure mode we care about (clobbering
// real work) is fully covered by the existsSync gate.
for (const rel of listTemplateFiles(TEMPLATE_DIR)) {
  const src  = path.join(TEMPLATE_DIR, rel);
  const dest = path.join(projectPath, rel);
  if (fs.existsSync(dest)) {
    log(`file ${rel} — exists, skipped`);
    skipped.push(rel);
    continue;
  }
  try {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, substitute(fs.readFileSync(src, 'utf8')));
    log(`file ${rel} — created`);
    created.push(rel);
    scaffolded.push(rel);
  } catch (e) {
    warn(`file ${rel} — FAILED: ${e.message}`);
  }
}

// 3. config.json entry ------------------------------------------------------

let configChanged = false;
let finalTools = null;
const splitTools = (s) => String(s || '').split(',').map(x => x.trim()).filter(Boolean);
/** Défaut + outils demandés, défaut en tête ; null si rien de plus que le défaut
 *  (l'entrée hérite alors, et suivra toute évolution future du défaut). */
function toolsBeyondDefault(base, requested) {
  const b = splitTools(base);
  const extra = splitTools(requested).filter(t => !b.includes(t));
  return extra.length ? [...b, ...extra].join(',') : null;
}
try {
  const config = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  if (!Array.isArray(config.projects)) die('config.projects is not an array — refusing to write', 66);

  const baseTools = config.defaults?.allowedTools || 'Read,Edit,Write,Bash,WebFetch,WebSearch,Grep,Glob';
  const existing = config.projects.find(p => p.name === name);
  if (web) warn('--web est obsolète depuis 0.28.0 : le web est dans le défaut de tous les projets (sans effet)');
  if (existing) {
    finalTools = existing.tools || baseTools;
    log(`config.json entry "${name}" — exists, skipped`);
    skipped.push('config.json entry');
  } else {
    const entry = { name, path: projectPath };
    const merged = opts.tools ? toolsBeyondDefault(baseTools, opts.tools) : null;
    if (merged) entry.tools = merged;
    if (opts.model) entry.model = opts.model;
    finalTools = entry.tools || baseTools;
    config.projects.push(entry);
    // Write via temp + rename so a crash mid-write can't truncate the
    // fleet's only source of truth for project routing.
    const tmp = CONFIG_PATH + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(config, null, 2) + '\n');
    fs.renameSync(tmp, CONFIG_PATH);
    configChanged = true;
    log(`config.json entry "${name}" — created`);
    created.push('config.json entry');
  }
} catch (e) {
  if (e.code === 'ENOENT') die(`config.json not found at ${CONFIG_PATH}`, 66);
  die(`config.json update failed: ${e.message}`, 66);
}

// 4. Ready to run without anyone clicking (0.30.0) --------------------------
//
// Additive and idempotent like the rest: allow rules are only appended, and
// the trust flag is only ever set to true. Test roots never touch the real
// ~/.claude.json unless ORCH_CLAUDE_JSON points at a sandbox copy.
try {
  const r = ensureProjectPermissions(projectPath, finalTools || STANDARD_TOOLS);
  if (r.added.length) { log(`perm .claude/settings.json — allow += ${r.added.join(',')}`); created.push('permissions'); }
  else { log('perm .claude/settings.json — standard tools already allowed, skipped'); skipped.push('permissions'); }
} catch (e) {
  warn(`perm .claude/settings.json — FAILED: ${e.message}`);
}
if (process.env.DISPATCH_ROOT_FOR_TESTS && !process.env.ORCH_CLAUDE_JSON) {
  log('trust skipped (test root, no ORCH_CLAUDE_JSON)');
} else {
  try {
    const t = trustWorkspace(projectPath);
    if (t.changed) { log(`trust ${t.key} — hasTrustDialogAccepted=true (${t.touched.join(', ')})`); created.push('workspace trust'); }
    else { log(`trust ${t.key} — already trusted, skipped`); skipped.push('workspace trust'); }
  } catch (e) {
    warn(`trust — FAILED: ${e.message}. Run: node scripts/trust-projects.mjs ${name}`);
  }
}

// 4b. /downloads card of an Android project (0.159.2) -----------------------
//
// Only when the app module already exists; a fresh project gets its entry
// from copy-build.mjs at its first APK publication.
try {
  const d = registerDownloadApp(ROOT, { name, dir: projectPath });
  const dlFile = path.basename(d.file || 'downloads.json');
  if (d.status === 'added') { log(`dl   ${dlFile} entry "${name}" — created`); created.push(`${dlFile} entry`); }
  else if (d.status === 'exists') { log(`dl   downloads.json entry "${d.as || name}" — exists, skipped`); skipped.push('downloads.json entry'); }
  else if (d.status === 'invalid') warn(`dl   downloads.json — not updated: ${d.why}`);
} catch (e) {
  warn(`dl   downloads.json — FAILED: ${e.message}`);
}

// 5. In service in the mandatory pipelines (0.109.0) ------------------------
//
// User rule (2026-10-16): « Tout nouveau musicien est sensé en être ». Any
// case where it cannot be done is reported loudly with its reason and remedy,
// and the exit code is 67: never left out of service in silence.
let service;
try {
  service = serviceNewProject(ROOT, { name, dir: projectPath, fresh, scaffolded });
} catch (e) {
  service = { status: 'exclu', why: `erreur : ${e.message}`, actions: [] };
}
for (const a of service.actions) log(`pipe ${a}`);
if (service.status === 'service') { log('pipe EN SERVICE dans les pipelines obligatoires'); created.push('pipelines (en service)'); }
else if (service.status === 'already') { log('pipe déjà en service, skipped'); skipped.push('pipelines (déjà en service)'); }
else if (service.status === 'chef') log(`pipe ${service.why}`);

// 6. Summary ----------------------------------------------------------------

console.log('');
log(`project : ${name}`);
log(`path    : ${projectPath}`);
if (finalTools) log(`tools   : ${finalTools}`);
if (opts.model) log(`model   : ${opts.model}`);
// Garde-fou si quelqu'un réduit un jour le défaut : on le dit plutôt que de le taire.
if (finalTools && !['WebFetch', 'WebSearch'].every(t => splitTools(finalTools).includes(t))) {
  log('web     : AUCUN accès web (WebFetch/WebSearch absents du défaut et de ce projet)');
}
log(`created : ${created.length ? created.join(', ') : '(nothing — already fully scaffolded)'}`);
log(`skipped : ${skipped.length ? skipped.join(', ') : '(none)'}`);
if (configChanged) {
  log('note    : config.json changed — the running server picks up new projects');
  log('          within ~3s for log watchers. Restart only if you need more.');
}
const prodWrites = enforceProdClean(prodSnapshot);
if (prodWrites.changed.length) {
  console.error('');
  for (const l of refusalText(ROOT, prodWrites)) console.error(`[new-project] ${l}`);
  process.exit(66);
}
if (service.status === 'exclu') {
  console.error('');
  console.error(`[new-project] ⚠ HORS SERVICE : ${name} n'a PAS pu être mis en service dans les pipelines obligatoires.`);
  console.error(`[new-project]   raison : ${service.why}`);
  for (const l of service.details || []) console.error(`[new-project] ${l}`);
  console.error('[new-project]   (règle : tout nouveau musicien est en service dès sa création — corriger puis relancer)');
  process.exit(67);
}
process.exit(0);
