#!/usr/bin/env node
// ============================================================================
// scripts/_test_swarm.mjs — swarm of agents inside one musician (0.178.0)
// ============================================================================
// User request (2026-11-13, verbatim): « Il faudrait que fable 5.2 se penche sur
// la mise en parallele des process au sein d'un meme musicien, s'il peut
// l'ameliorer, et introduire la notion d'essaim d'agents si ce n'est pas deja le
// cas. Il faut toujours garder les pipelines, et les modeles assignes, et les
// respecter, tout comme les prompts a toutes les étapes. »
//
// Protected (permanent requirement test):
//   1. pure rules (scripts/swarm.mjs): which tasks form a swarm, what a member
//      may carry (never a model, a provider, a prompt, an off-pipeline flag);
//   2. the guarantee, statically and on the real launch: a member leaves through
//      dispatch.mjs with its text only; declared resources travel as the closed
//      list of the lane rules;
//   3. Routage (real dispatch.mjs + engine, fake claude): switch off = exactly
//      as before; switch on = the Découper step is told about swarms, several
//      tasks of the request for one musician are registered as ONE swarm (a
//      task that waits for another one included), states followed, closed and
//      reported ONCE when the last one ends;
//   4. pipelines, models and prompts respected, end to end: a swarm of three
//      members on a project in service — each member is a pipeline RUN, every
//      step is served by the model of its case and receives the prompt of its
//      slot, two lanes work at the same time, the closing report reaches the chef.
//
//   node scripts/_test_swarm.mjs
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath } from 'node:url';
import * as S from './swarm.mjs';
import * as E from './pipeline-engine.mjs';
import { launchTask } from './routage-pending.mjs';
import { TUNING_LEVERS } from './pipeline-tuning.mjs';
import { DECLARED_RESOURCES } from './lane-rules.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FAKE = path.join(ROOT, 'tests', 'fake_claude', 'fake_claude.mjs');
let pass = 0, fail = 0;
const ok = (c, l, d) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}${!c && d ? `\n      ${String(d).slice(0, 1200)}` : ''}`); };
const section = (n) => console.log(`\n── ${n}`);
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const until = async (fn, ms) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await fn()) return true; await sleep(300); } return false; };
const g = (cwd, ...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', ...a], { cwd, encoding: 'utf8' });
const jl = (f) => { try { return fs.readFileSync(f, 'utf8').split('\n').filter(l => l.trim()).map(l => { try { return JSON.parse(l); } catch { return {}; } }); } catch { return []; } };

// ---------------------------------------------------------------------------
section('1. Règles pures : qui forme un essaim, ce qu’un membre peut porter');
{
  const tasks = [{ n: 1, projet: 'Q' }, { n: 2, projet: 'R' }, { n: 3, projet: 'Q' }, { n: 4, projet: 'Q' }, { n: 5, projet: 'U' }, { n: 6, projet: 'U' }];
  const frozen = JSON.stringify(tasks);
  const plan = S.planSwarms(tasks, { enabled: (p) => p !== 'U', lanes: () => 2 });
  ok(plan.length === 1 && plan[0].project === 'Q' && plan[0].members.join() === '1,3,4', `plusieurs tâches d’une demande pour un même musicien = un essaim (${JSON.stringify(plan)})`);
  ok(JSON.stringify(tasks) === frozen, 'les tâches reçues ne sont pas modifiées');
  ok(!S.planSwarms(tasks, { enabled: () => true, lanes: (p) => (p === 'Q' ? 1 : 2) }).some(s => s.project === 'Q'), 'musicien à un seul couloir : pas d’essaim (ses tâches partent l’une après l’autre)');
  ok(!S.planSwarms(tasks).length, 'interrupteur coupé : aucun essaim');
  const big = S.planSwarms(Array.from({ length: 11 }, (_, i) => ({ n: i + 1, projet: 'Q' })), { enabled: () => true, lanes: () => 2 })[0];
  ok(big.members.length === S.SWARM_MAX && big.beyond.length === 3, `au plus ${S.SWARM_MAX} membres ; les autres tâches partent comme avant, hors essaim`);
  const m = (o = {}) => ({ titre: 'titre du membre', demande: 'Une demande complète et autonome.', ...o });
  ok(S.membersProblem([m(), m({ titre: 'autre titre', demande: 'Une autre demande, distincte.' })]) === null, 'deux membres valides');
  ok(/au moins 2/.test(S.membersProblem([m()])), 'un seul membre : refusé (une tâche seule se lance par dispatch.mjs)');
  for (const f of S.FORBIDDEN_FIELDS) {
    const why = S.membersProblem([m({ [f]: 'x' }), m({ titre: 'autre titre', demande: 'Une autre demande, distincte.' })]);
    if (!/refusé/.test(why || '')) { ok(false, `champ « ${f} » accepté`, why); }
  }
  ok(['model', 'provider', 'prompt', 'hors_pipeline', 'second_model', 'pipeline'].every(f => S.FORBIDDEN_FIELDS.includes(f)), 'un membre ne peut porter ni model, ni fournisseur, ni prompt, ni second model, ni « hors pipeline », ni pipeline imposé : refusé, jamais ignoré');
  ok(/ambigu/.test(S.membersProblem([m(), m()]) || ''), 'deux membres au même titre : refusé (mêmes règles que le Routage)');
  ok(S.swarmRule(null) === null && /ESSAIM/.test(S.swarmRule(true)) && /tu ne choisis ni l’un ni l’autre/.test(S.swarmRule(['Q'])) && DECLARED_RESOURCES.every(r => S.swarmRule(true).includes(`"${r}"`)),
    'consigne de l’étape Découper : absente interrupteur coupé ; allumé, elle dit que chaque tâche garde son pipeline, ses models et ses prompts, et donne la liste fermée des ressources');
  ok(typeof TUNING_LEVERS.swarm === 'string', 'interrupteur « swarm » connu de pipeline-enforce.mjs tuning');
}

// ---------------------------------------------------------------------------
section('2. La garantie : un membre part par dispatch.mjs, avec son texte seulement');
{
  const src = fs.readFileSync(path.join(ROOT, 'scripts', 'swarm.mjs'), 'utf8');
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter(l => !/^\s*\/\//.test(l)).join('\n');
  ok(!/['"`]--(model|provider|second-model|second-provider|hors-pipeline|pipeline|mode|new-session)['"`]/.test(code), 'swarm.mjs ne construit aucun drapeau de model, de fournisseur, de pipeline ni « hors pipeline »');
  ok(/import \{[^}]*\blaunchTask\b[^}]*\} from '\.\/routage-pending\.mjs'/.test(src) && !/child_process/.test(src), 'il lance par launchTask du Routage (dispatch.mjs), jamais un model lui-même');
  // The real launchTask, with a recorder in place of dispatch.mjs.
  const T = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-swarm-argv-'));
  fs.mkdirSync(path.join(T, 'logs'), { recursive: true });
  fs.writeFileSync(path.join(T, 'config.json'), JSON.stringify({ conductor: 'chef', projects: [] }));
  const rec = path.join(T, 'rec.mjs'), out = path.join(T, 'argv.ndjson');
  fs.writeFileSync(rec, `import fs from 'node:fs';let s='';process.stdin.on('data',d=>s+=d).on('end',()=>fs.appendFileSync(${JSON.stringify(out)},JSON.stringify({argv:process.argv.slice(2),stdin:s})+'\\n'));`);
  launchTask(T, { projet: 'Q', titre: 'membre', demande: 'DEMANDE-MEMBRE', ressources: ['serveur', 'base'] }, rec);
  launchTask(T, { projet: 'Q', titre: 'membre 2', demande: 'DEMANDE-SANS-RESSOURCE' }, rec);
  await until(() => jl(out).length === 2, 15_000);
  const a = jl(out).find(x => x.stdin === 'DEMANDE-MEMBRE'), b = jl(out).find(x => x.stdin === 'DEMANDE-SANS-RESSOURCE');
  ok(a && a.argv[0] === 'Q' && a.argv.includes('--queue-if-busy') && a.argv.join(' ').includes('--callback chef --source chef'), `lancement réel : ${a?.argv.join(' ')}`);
  ok(a && !a.argv.some(x => /^--(model|provider|second-model|hors-pipeline)$/.test(x)), 'aucun model, aucun fournisseur, aucun « hors pipeline » dans la commande');
  ok(a?.argv.join(' ').includes('--ressources serveur,base') && b && !b.argv.includes('--ressources'), 'les ressources déclarées voyagent (liste fermée des règles de couloir) ; sans déclaration, rien');
  ok(E.validateUnitTasks(T, [{ projet: 'Q', titre: 'tâche une', demande: 'x', ressources: ['serveur'] }]) !== null, 'validation du Routage appelée (projet inconnu refusé)');
  ok(/ressources/.test(E.validateUnitTasks(T, [{ projet: 'Q', titre: 'tâche une', demande: 'x', ressources: ['gpu'] }]) || ''), 'ressource hors de la liste fermée : la découpe est refusée, jamais devinée');
  fs.rmSync(T, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
// Shared throw-away root: chef routed, Q (not in service: ordinary fast turns),
// SV (in service, pipeline runs in lanes).
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-swarm-'));
const LOGS = path.join(T, 'logs');
for (const d of ['logs', 'chef', 'Q', 'SV']) fs.mkdirSync(path.join(T, d), { recursive: true });
fs.writeFileSync(path.join(T, 'chef', 'CLAUDE.md'), '# Chef\n\nContrat du chef (doublure).\n');
for (const n of ['Q', 'SV']) {
  const dir = path.join(T, n);
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: n, version: '1.0.0', type: 'module' }) + '\n');
  g(dir, 'init', '-q', '-b', 'master'); g(dir, 'add', '-A'); g(dir, 'commit', '-q', '-m', 'init');
}
fs.writeFileSync(path.join(T, 'config.json'), JSON.stringify({
  conductor: 'chef', defaults: { model: 'claude-haiku-5-5', allowedTools: 'Read,Edit,Write,Bash', provider: 'claude' },
  projects: [{ name: 'chef', path: path.join(T, 'chef') }, { name: 'Q', path: path.join(T, 'Q') }, { name: 'SV', path: path.join(T, 'SV'), pipelineLanes: true }],
}));
fs.writeFileSync(path.join(T, '.token'), 'a'.repeat(64));
const CLAUDE_JSON = path.join(T, 'claude.json');
fs.writeFileSync(CLAUDE_JSON, JSON.stringify({ projects: {} }));
const SLOT = 'PROMPT-EMPLACEMENT-ESSAIM : commence par dire ce que tu as lu.';
const CASES = { 'discussion.comprendre': 'claude-opus-5-5', 'discussion.rechercher': 'claude-sonnet-5-5', 'discussion.repondre': 'claude-fable-5-1' };
const routing = (tuning) => fs.writeFileSync(path.join(T, 'model-routing.json'), JSON.stringify({
  version: 2, history: [],
  enforcement: { projects: ['SV'], pipelines: E.ENGINE_PIPELINES, chef: true, tuning },
  assignments: { ...Object.fromEntries(['lire', 'classifier', 'decomposer', 'rapporter'].map(s => [`routage.${s}`, { provider: 'anthropic', model: 'claude-haiku-5-5' }])),
    ...Object.fromEntries(Object.entries(CASES).map(([k, model]) => [k, { provider: 'anthropic', model }])) },
  slotPrompts: { 'discussion.repondre': { principal: { text: SLOT, at: '2026-11-13T00:00:00.000Z', by: 'test', model: 'anthropic:claude-fable-5-1' } } },
}, null, 2));
const posts = [];
const srv = http.createServer((req, res) => { let b = ''; req.on('data', d => { b += d; }); req.on('end', () => { try { posts.push({ url: req.url, body: JSON.parse(b || '{}') }); } catch {} res.writeHead(202, { 'Content-Type': 'application/json' }); res.end('{"ok":true}'); }); });
await new Promise(r => srv.listen(0, '127.0.0.1', r));
const baseEnv = { ...process.env, DISPATCH_ROOT_FOR_TESTS: T, CLAUDE_BIN: FAKE, FAKE_CLAUDE_PIPELINE: '1', FAKE_CLAUDE_ECHO_MODEL: '1', FAKE_CLAUDE_LATENCY_MS: '5', FAKE_CLAUDE_TOOL_USES: '0',
  ORCH_PERM_DISABLE: '1', ORCH_PORT: String(srv.address().port), ORCH_PIPE_PROGRESS_MS: '200', ORCH_NO_PENDING_RELEASE: '1', ORCH_TURN_LOCK_POLL_MS: '100', ORCH_CLAUDE_JSON: CLAUDE_JSON, ORCH_REGRESS_LIVE: '0' };
for (const k of Object.keys(baseEnv)) if (/^(ANTHROPIC|OPENAI|OPENROUTER|NVIDIA)_API_KEY$|^ORCH_(TURN_PROJECT|TURN_STEP|STEP_TOKEN|OBS_ID|TEST_LABEL|TURN_ID|REQUEST_ID)$|^DISPATCH_(SLOT|TICKET|REPORT_ONLY)$|^FAKE_PIPE_|^FAKE_CLAUDE_CLASSIFY|^CODEX_HOME$|^CLAUDECODE$/.test(k)) delete baseEnv[k];
const node = (args, env = {}) => { const r = spawnSync(process.execPath, args, { env: { ...baseEnv, ...env }, encoding: 'utf8', timeout: 240_000, windowsHide: true }); return { code: r.status, out: `${r.stdout || ''}${r.stderr || ''}` }; };
const swarmsOnDisk = () => S.listSwarms(LOGS, { all: true });
const notified = () => posts.filter(p => p.url === '/api/notify' && /^\[ESSAIM e-/.test(p.body?.text || ''));

try {
  // -------------------------------------------------------------------------
  section('3. Routage : coupé = comme avant ; allumé = un essaim par musicien, suivi et clos une seule fois');
  const tA = 'ALPHA-ESSAIM : ajoute une page d’aide au projet Q.';
  const tB = 'BRAVO-ESSAIM : corrige le libellé du bouton du projet Q.';
  const tC = 'CHARLIE-ESSAIM : puis rédige la note de version du projet Q.';
  const pipeJson = JSON.stringify({ comprendre: { nature: 'taches', sens: 'trois travaux sur Q', raison: 'deux indépendants, un qui suit' },
    decomposer: { taches: [{ projet: 'Q', titre: 'page d’aide', demande: tA }, { projet: 'Q', titre: 'libellé du bouton', demande: tB, ressources: ['serveur'] }, { projet: 'Q', titre: 'note de version', demande: tC, apres: 1 }] } });
  const classify = JSON.stringify({ 'ESSAIM': { pipeline: 'discussion', mode: 'leger', raison: 'recette' } });
  let turn = 0;
  const chefTurn = (text) => {
    const dump = path.join(T, `routage-${++turn}.ndjson`);
    const n0 = jl(path.join(LOGS, 'chef.jsonl')).length;
    const r = node([path.join(ROOT, 'scripts', 'dispatch.mjs'), 'chef', text, '--test', 'essaim'], { FAKE_CLAUDE_DUMP_PROMPT: dump, FAKE_PIPE_JSON: pipeJson, FAKE_CLAUDE_CLASSIFY_MAP: classify });
    const evs = jl(path.join(LOGS, 'chef.jsonl')).slice(n0);
    const run = evs.find(e => e.type === 'user_prompt')?.pipeline?.run;
    let disp = null; try { disp = JSON.parse(fs.readFileSync(path.join(T, 'chef', '.orchestrateur', 'runs', run, 'dispatch.json'), 'utf8')); } catch {}
    let cls = null; try { cls = JSON.parse(fs.readFileSync(path.join(T, 'chef', '.orchestrateur', 'runs', run, 'classement.json'), 'utf8')); } catch {}
    return { ...r, evs, run, disp, cls, decompose: jl(dump).map(p => p.prompt).find(p => /PIPELINE_STEP=decomposer/.test(p)) || '' };
  };
  const idleQ = () => until(() => ![path.join(LOGS, 'Q.turnlock'), path.join(LOGS, 'lanes', 'Q', '1.turnlock')].some(f => { try { process.kill(JSON.parse(fs.readFileSync(f, 'utf8')).pid, 0); return true; } catch { return false; } }), 60_000);

  routing({});
  let x = chefTurn('Trois travaux pour Q (interrupteur coupé).');
  ok(x.code === 0 && x.disp?.dispatched?.length === 2 && x.disp.waiting?.length === 1, `interrupteur coupé : le Routage lance ses tâches comme avant (2 lancées, 1 en attente)`, JSON.stringify(x.disp) + JSON.stringify(x.cls) + x.out.slice(-300));
  ok(!/ESSAIM/.test(x.decompose) && x.decompose.length > 200, 'coupé : la consigne de Découper ne parle pas d’essaim');
  ok(!x.disp.swarms && !swarmsOnDisk().length && !x.evs.some(e => e.subtype === 'swarm_start') && !fs.existsSync(path.join(LOGS, 'swarms')), 'coupé : aucun essaim, rien d’écrit');
  await idleQ();
  node([path.join(ROOT, 'scripts', 'routage-pending.mjs'), 'drop', '--all']);

  routing({ swarm: ['Q'] });
  x = chefTurn('Trois travaux pour Q (interrupteur allumé).');
  ok(x.code === 0 && /ESSAIM \(travail en parallèle au sein d’un même musicien\)/.test(x.decompose) && /les musiciens Q/.test(x.decompose), 'allumé : la consigne de Découper explique l’essaim, pour les musiciens concernés', x.out.slice(-900));
  const sw = swarmsOnDisk()[0];
  ok(swarmsOnDisk().length === 1 && sw?.project === 'Q' && sw.members.length === 3 && sw.origin.run === x.run && S.SWARM_RE.test(sw.id), `un essaim enregistré pour Q, trois membres (${sw?.id})`, JSON.stringify(sw));
  ok(x.disp?.swarms?.[0]?.id === sw?.id && x.disp.swarms[0].taches.join() === '1,2,3' && x.evs.some(e => e.subtype === 'swarm_start' && e.swarm === sw.id && /3 tâches menées en parallèle/.test(e.text)),
    'dispatch.json et le journal du chef le disent (swarm_start)', JSON.stringify(x.disp));
  ok(sw.members.find(m => m.n === 3)?.waiting === true && sw.members.find(m => m.n === 2)?.ressources?.join() === 'serveur', 'le membre qui suit une autre tâche (« apres ») en fait partie ; la ressource déclarée est gardée');
  await until(() => { const st = S.swarmStatus(LOGS, S.readSwarm(LOGS, sw.id)); return st.counts['terminée'] === 2; }, 90_000);
  let st = S.swarmStatus(LOGS, S.readSwarm(LOGS, sw.id));
  ok(st.counts['terminée'] === 2 && st.counts.attend === 1 && !st.finished, `état lu là où sont les tâches : ${S.statusLine(st)}`, JSON.stringify(st.members));
  ok(st.members.some(m => m.lane === 1), 'un des deux membres a travaillé dans le couloir 1 (copie isolée), l’autre dans la copie principale', JSON.stringify(st.members));
  ok((await S.sweepSwarms({ root: T, notify: () => 200 })).closed.length === 0, 'tant qu’un membre n’a pas fini : essaim ouvert, aucun compte rendu');
  const rel = node([path.join(ROOT, 'scripts', 'routage-pending.mjs'), 'release']);
  await until(() => S.swarmStatus(LOGS, S.readSwarm(LOGS, sw.id)).finished, 90_000);
  st = S.swarmStatus(LOGS, S.readSwarm(LOGS, sw.id));
  ok(st.finished && st.counts['terminée'] === 3, `le membre en attente part quand sa tâche attendue a fini, puis l’essaim est complet : ${S.statusLine(st)}`, rel.out.slice(-600) + JSON.stringify(st.members));
  const cli = node([path.join(ROOT, 'scripts', 'swarm.mjs'), 'show', sw.id]);
  ok(cli.code === 0 && /3\/3 terminée/.test(cli.out) && /page d’aide/.test(cli.out), `commande de lecture : ${cli.out.split('\n')[0]}`);
  const sent = [];
  const c1 = await S.sweepSwarms({ root: T, notify: (text) => { sent.push(text); return 200; } });
  const c2 = await S.sweepSwarms({ root: T, notify: (text) => { sent.push(text); return 200; } });
  ok(c1.closed.length === 1 && c2.closed.length === 0 && sent.length === 1, 'clos et rapporté UNE seule fois');
  ok(/^\[ESSAIM e-/.test(sent[0]) && /3 tâche\(s\) menées en parallèle, 3 terminée/.test(sent[0]) && ['page d’aide', 'libellé du bouton', 'note de version'].every(t => sent[0].includes(t)) && /models et les prompts de ses étapes/.test(sent[0]),
    'compte rendu : une ligne par tâche, en clair', sent[0]);
  const closed = S.readSwarm(LOGS, sw.id);
  ok(closed.closedAt && closed.members.every(m => m.final?.state === 'terminée') && S.swarmStatus(LOGS, closed).counts['terminée'] === 3 && !S.listSwarms(LOGS).length, 'essaim clos : gardé avec l’état final de chaque membre, plus dans la liste des essaims en cours');

  // -------------------------------------------------------------------------
  section('4. Pipelines, models et prompts respectés : essaim de trois membres sur un projet en service');
  routing({});
  const file = path.join(T, 'essaim.json');
  const members = [1, 2, 3].map(i => ({ titre: `question ${i} de l’essaim`, demande: `MEMBRE-${i} : explique le point ${i} du fonctionnement de ce projet, sans rien modifier.` }));
  fs.writeFileSync(file, JSON.stringify({ titre: 'trois questions', taches: members }));
  const DUMP = path.join(T, 'essaim-prompts.ndjson');
  // The end-of-turn hook is ON here: the swarm must close by itself.
  const envSV = { FAKE_CLAUDE_DUMP_PROMPT: DUMP, FAKE_CLAUDE_CLASSIFY: JSON.stringify({ pipeline: 'discussion', mode: 'leger', raison: 'question' }), FAKE_CLAUDE_LATENCY_MS: '250', ORCH_NO_PENDING_RELEASE: '' };
  let r = node([path.join(ROOT, 'scripts', 'swarm.mjs'), 'launch', 'SV', '--file', file], envSV);
  ok(r.code === 64 && /essaim coupé pour SV/.test(r.out) && !S.listSwarms(LOGS).length, 'interrupteur coupé : lancement refusé (64), rien n’est lancé ni écrit', r.out);
  routing({ swarm: ['SV'] });
  fs.writeFileSync(path.join(T, 'bad.json'), JSON.stringify([{ ...members[0], model: 'claude-opus-5-5' }, members[1]]));
  r = node([path.join(ROOT, 'scripts', 'swarm.mjs'), 'launch', 'SV', '--file', path.join(T, 'bad.json')], envSV);
  ok(r.code === 64 && /model refusé/.test(r.out) && !S.listSwarms(LOGS).length, 'membre qui nomme un model : essaim refusé en entier (64)', r.out);
  r = node([path.join(ROOT, 'scripts', 'swarm.mjs'), 'launch', 'chef', '--file', file], envSV);
  ok(r.code === 64 && /le chef n’a pas d’essaim/.test(r.out), 'le chef : refusé (il a son pool)');
  const n0 = notified().length;
  r = node([path.join(ROOT, 'scripts', 'swarm.mjs'), 'launch', 'SV', '--file', file], envSV);
  const sv = S.listSwarms(LOGS)[0];
  ok(r.code === 0 && sv?.project === 'SV' && sv.members.length === 3 && sv.lanes === 2, `essaim lancé : ${r.out.split('\n')[0]}`, r.out);
  const done = await until(() => { const s = S.readSwarm(LOGS, sv.id); return !!s?.closedAt; }, 240_000);
  const fin = S.swarmStatus(LOGS, S.readSwarm(LOGS, sv.id));
  ok(done && fin.counts['terminée'] === 3, `les trois membres finissent et l’essaim se clôt de lui-même à la fin du dernier tour (${S.statusLine(fin)})`, JSON.stringify(fin.members));
  const runs = fs.readdirSync(path.join(LOGS, 'runs')).map(d => { try { return JSON.parse(fs.readFileSync(path.join(LOGS, 'runs', d, 'run.json'), 'utf8')); } catch { return null; } }).filter(s => s && s.project === 'SV');
  ok(runs.length === 3 && runs.every(s => s.pipeline === 'discussion' && s.status === 'done'), `chaque membre est une EXÉCUTION de pipeline (${runs.map(s => `${s.pipeline}:${s.status}`).join(', ')})`);
  const all = [...jl(path.join(LOGS, 'SV.jsonl')), ...jl(path.join(LOGS, 'lanes', 'SV', '1.jsonl'))];
  ok(!all.some(e => e.pipelineBypass || e.subtype === 'pipeline_bypass' || e.subtype === 'pipeline_hors_pipeline'), 'aucun tour hors pipeline');
  const prompts = jl(DUMP);
  const steps = Object.fromEntries(Object.keys(CASES).map(k => [k, prompts.filter(p => new RegExp(`PIPELINE_STEP=${k.split('.')[1]}\\b`).test(p.prompt))]));
  ok(Object.entries(CASES).every(([k, model]) => steps[k].length === 3 && steps[k].every(p => p.model === model)),
    `chaque étape est servie par le model de SA case, pour les trois membres (${Object.entries(steps).map(([k, v]) => `${k.split('.')[1]} : ${[...new Set(v.map(p => p.model))].join('/')} ×${v.length}`).join(' ; ')})`);
  ok(steps['discussion.repondre'].every(p => p.prompt.includes(SLOT)) && !steps['discussion.comprendre'].some(p => p.prompt.includes(SLOT)), 'le prompt de l’emplacement est reçu à son étape par chaque membre, et seulement là');
  const used = new Set(prompts.map(p => p.model));
  ok([...used].every(mdl => [...Object.values(CASES), 'claude-haiku-5-5'].includes(mdl)), `aucun autre model que ceux des cases (${[...used].join(', ')})`);
  const laneOf = runs.map(s => Number(s.lane?.k) || 0);
  ok(laneOf.includes(1) && laneOf.includes(0), `deux couloirs ont travaillé (${laneOf.join(', ')})`);
  const span = (s) => { const evs = all.filter(e => e.pipeline?.run === s.run || e.pipeline?.run === s.id); const ts = evs.map(e => Date.parse(e.timestamp)).filter(Number.isFinite); return [Math.min(...ts), Math.max(...ts)]; };
  const spans = runs.map(span).sort((a, b) => a[0] - b[0]);
  ok(spans.some((sp, i) => i > 0 && sp[0] < spans[i - 1][1]), 'au moins deux membres ont tourné en même temps', JSON.stringify(spans));
  await until(() => notified().length > n0, 20_000);
  const note = notified().slice(n0);
  ok(note.length === 1 && note[0].body.project === 'chef' && note[0].body.source === 'swarm' && /3 terminée/.test(note[0].body.text), 'UN compte rendu final envoyé au chef (source « swarm »)', JSON.stringify(note.map(p => p.body)).slice(0, 600));
  ok(g(path.join(T, 'SV'), 'status', '--porcelain', '--untracked-files=no').stdout.trim() === '', 'copie principale du projet propre à la fin');
} finally {
  srv.close();
  await sleep(500);
  // Lanes are worktrees with junctions to dependencies: remove junctions first (never follow them).
  for (const p of ['Q', 'SV']) for (const k of [1, 2, 3]) for (const l of ['node_modules', '.venv', 'venv']) { try { const f = path.join(T, 'lanes', p, String(k), l); if (fs.lstatSync(f).isSymbolicLink()) fs.unlinkSync(f); } catch {} }
  try { fs.rmSync(T, { recursive: true, force: true }); } catch {}
}

console.log(`\n${pass} ok, ${fail} échec(s)`);
process.exit(fail ? 1 : 0);
