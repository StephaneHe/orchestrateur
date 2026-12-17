// ============================================================================
// scripts/pause-diagnosis.mjs — the cause of a pause, and choices that act on it
// ============================================================================
//
// User report (2026-10-20): « Une chose qui me gene c'est de porposer des choix
// stupides. Si quelque chose a provoquer une erreur, proposer de continuer ou de
// changer de modele ne resoudra pas l'erreur. Il faudrait un choix plus
// intelligent ».
//
// Before this module every pause offered the same menu (continuer, simplifier,
// changer le model, abandonner). Now, before any pause:
//   1. DIAGNOSIS, by the code first, in this order: refused criterion and its
//      reason, test output, diff, provider error, limit reached, missing file.
//      A model is asked only when the code finds nothing (`diagnoseWithModel`:
//      one short choice on the model of the case routage.classifier).
//      The cause is stated in one plain French sentence.
//   2. MENU derived from the cause (`smartMenu`): each option acts on it and
//      says concretely what it will do; one is recommended, with its reason.
//      - « continuer » only for a transient cause (outage, limit, network,
//        interruption);
//      - « changer le model » only with a proof that the model is at fault
//        (unknown model, failed model test, refusal) — a usage limit is not one;
//      - « abandonner » always.
//   `checkMenu` enforces those rules; the engine never pauses with a menu that
//   breaks them.
//
// Matching on error messages here reads MACHINE output (orchestrator criteria,
// test runners, provider errors), never the user's text: it is not routing by
// keywords (0.66.0 rule), which concerns the meaning of a request.
// ============================================================================

import path from 'node:path';
import { parseTestOutput, expectedActualText } from './test-failures.mjs';
import { leftoverText, cutAtDeadline } from './test-process.mjs';
import { gateOptions } from './video-montage.mjs';
import { gateOptions as interfaceGateOptions, GATE_LIMIT as INTERFACE_GATE } from './interface.mjs';

// ---------------------------------------------------------------------------
// Detection patterns (machine messages)
// ---------------------------------------------------------------------------
const AUTH_RE = /Failed to authenticate|OAuth (?:session|token)[^\n]{0,60}(?:expired|invalid|revoked|could not be refreshed)|authentication_error|invalid (?:x-)?api[ -]?key|please run \/login|not logged in/i;
const LIMIT_RE = /you'?ve hit your (?:[\w-]+ ){0,2}limit|out of usage credits|usage_limit_reached|(?:session|usage) limit reached|\d+-hour limit reached|usage limit|limite de session|limite d.utilisation|rate[ _-]?limit|\b429\b|quota/i;
const REFUSAL_RE = /can['’]t help with (?:this|that)|usage policy|\baup\b/i;
const PERMANENT_MODEL_RE = /not[ _-]?found|invalid[ _-]?model|unknown[ _-]?model|unrecognized[ _-]?model|no such model|model_not_found|does not exist|n['’]existe pas/i;
const TRANSIENT_RE = /sans result|\b5\d\d\b|overload|unavailable|indisponible|timed? ?out|délai dépassé|ECONN\w*|ETIMEDOUT|EAI_AGAIN|socket hang up|fetch failed|network|réseau/i;
const NET_RE = /\bE(?:TIMEDOUT|CONNREFUSED|CONNRESET|NOTFOUND|AI_AGAIN|HOSTUNREACH|NETUNREACH)\b|getaddrinfo|Name or service not known|Temporary failure in name resolution|Network is unreachable|No such host is known|ConnectionError|ReadTimeout|ConnectTimeout|socket\.timeout/i;
const PORT_RE = /EADDRINUSE[^\n]*?(?::(\d{2,5}))?|address already in use[^\n]*?(?::(\d{2,5}))?/i;
const DISK_RE = /ENOSPC|no space left on device|espace disque insuffisant|There is not enough space on the disk/i;
const NODE_PKG_RE = /Cannot find (?:module|package) ['"]([^'"\n]+)['"]/;
const PY_PKG_RE = /(?:ModuleNotFoundError|ImportError): No module named ['"]?([\w.]+)['"]?/;
const ENOENT_RE = /ENOENT[^\n]*?['"]([^'"\n]+)['"]|No such file or directory:? ['"]?([^'"\n]+?)['"]?(?:\n|$)|FileNotFoundError[^\n]*?['"]([^'"\n]+)['"]/;
const TEST_FILE_RE = /(^|[\\/])(tests?|__tests__|spec)[\\/]|[._-](test|spec)\.[a-z]+$|^test_[\w-]+\.py$|[\\/]test_[\w-]+\.py$|Test\.(kt|java)$/i;
const TEST_SELF_ERROR_RE = /\b(SyntaxError|ReferenceError|IndentationError|NameError)\b[^\n]*/;
// A line that marks a failure (trimmed). « expected … to » alone is not one: a
// passing test's title may say it.
const FAILURE_LINE_RE = /^(?:● |AssertionError\b|assert(?:ion)? failed\b|✖ |not ok \d+|FAIL(?:ED)?\b|E\s+assert\b)/;
// A line that reports a PASSING test: never an « exact failure ».
const PASSED_LINE_RE = /^\s*(?:✔|ok \d+\b|PASS(?:ED)?\b|\[\s*OK\s*\])/;

const clean = (s, n = 220) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);
const firstLine = (s) => String(s || '').split('\n').map(l => l.trim()).find(Boolean) || '';
const STRIP = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/** Causes the user calls « passagères » (outage, limit, network, interruption). */
export const TRANSIENT_KINDS = Object.freeze(['provider_transient', 'limit', 'network', 'launch', 'interrupted']);

/** Plain description of every cause kind (also the options of the model diagnosis). */
export const CAUSE_KINDS = Object.freeze({
  test_passes: 'le nouveau test passe déjà sans code nouveau (il ne vérifie pas ce qui manque, ou le comportement existe déjà)',
  no_test: 'aucun test n’a été écrit ni modifié',
  test_wrong: 'le test lui-même est en erreur (syntaxe, nom inconnu), pas le code testé',
  code_wrong: 'le code ne fait pas encore passer le test (assertion en échec)',
  no_failure: 'la suite de tests s’arrête en erreur sans nommer aucun test en échec (processus arrêté, sortie sans échec)',
  suite_timeout: 'les tests n’ont pas fini dans leur délai, sans aucun test en échec : suite trop longue ou bloquée',
  lingering_process: 'un processus lancé par les tests (navigateur headless, serveur…) est resté ouvert et empêchait la suite de se terminer',
  no_change: 'l’étape n’a modifié aucun fichier',
  missing_sections: 'le compte rendu de l’étape n’a pas les sections exigées',
  scope_violation: 'l’étape a modifié des fichiers qu’elle n’a pas le droit de toucher',
  bad_format: 'le compte rendu de l’étape n’a pas le format exigé (JSON…)',
  cited_paths: 'l’étape cite des chemins introuvables dans le projet',
  missing_file: 'un fichier ou un compte rendu attendu est absent',
  no_commit: 'la livraison n’a créé aucun commit',
  version_stale: 'la livraison par le programme a laissé une mention de version à l’ancienne valeur',
  delivery_gate: 'le hook pre-commit de livraison (delivery-gate) a refusé le commit : aucun rapport de non-régression vert pour l’arbre exact de la release',
  code_delivery: 'tests rouges après livraison : la livraison casse un test du projet',
  criterion_strict: 'un critère automatique est plus strict que le travail ne le justifie',
  too_big: 'la demande est trop grosse pour une seule exécution',
  review_defects: 'la relecture relève encore des défauts précis',
  env_dependency: 'une dépendance n’est pas installée',
  env_port: 'un port réseau est déjà occupé',
  env_disk: 'le disque est plein',
  env_auth: 'la connexion du fournisseur a expiré (OAuth)',
  network: 'le réseau ou un service distant ne répond pas',
  provider_transient: 'le fournisseur du model a une panne passagère',
  limit: 'une limite d’utilisation du model est atteinte',
  model_unknown: 'le model choisi n’existe pas ou n’est pas servi',
  refusal: 'le fournisseur du model refuse la demande',
  launch: 'le model ne démarre pas (sorties sans résultat)',
  orchestrator: 'l’orchestrateur a refusé de lancer l’étape',
  tooling: 'l’outillage de tests n’a pas exécuté les tests attendus',
  base_red: 'les tests du projet échouent déjà avant toute modification',
  classifier: 'le choix automatique (routage interne, variante) a échoué',
  missing_info: 'une information de l’utilisateur est nécessaire',
  items_blocked: 'des items ont été mis de côté',
  aside_conflict: 'un item mis de côté ne s’applique plus',
  git_commit: 'git a refusé le commit',
  undelivered_work: 'du travail de l’exécution reste non livré alors qu’il ne reste rien à livrer d’après elle',
  interrupted: 'l’exécution a été interrompue (processus arrêté)',
  repeated: 'la même erreur se répète d’un essai à l’autre',
  structural: 'l’étape ne peut pas réussir par construction : le travail exige des fichiers qu’elle n’a pas le droit de toucher',
  authorization: 'une action irréversible attend l’autorisation explicite de l’utilisateur',
  operation_failed: 'une opération n’a pas produit l’effet vérifié (condition préalable ou postcondition fausse)',
  user_decision: 'un point d’arrêt où l’utilisateur décide (valider ou corriger)',
  unknown: 'cause non établie',
});

// ---------------------------------------------------------------------------
// Pieces of diagnosis
// ---------------------------------------------------------------------------

/** Paths cited by a refused step, each judged: orchestrator name, abbreviated, outside, absent. */
export function judgeMissingPaths(list, { files = [], orchNames = new Set() } = {}) {
  const byBase = new Map();
  for (const f of files) {
    const b = path.posix.basename(String(f).replace(/\\/g, '/')).toLowerCase();
    if (!byBase.has(b)) byBase.set(b, []);
    byBase.get(b).push(String(f).replace(/\\/g, '/'));
  }
  return list.map((p0) => {
    const p = String(p0).trim();
    const n = p.replace(/\\/g, '/');
    const base = path.posix.basename(n).toLowerCase();
    if (/^(system|notification|result|assistant|user|user_prompt)\/[a-z_]+$/.test(n)) return { path: p, verdict: 'not_a_path', why: 'type d’événement de l’orchestrateur, pas un fichier' };
    if (/…|\.\.\.$/.test(n)) return { path: p, verdict: 'elided', why: 'chemin abrégé (…)' };
    if (orchNames.has(base) && !n.includes('/')) return { path: p, verdict: 'orchestrator', why: 'fichier de l’orchestrateur (artefact d’exécution), pas du projet' };
    if (/^[A-Za-z]:\//.test(n) || n.startsWith('/')) return { path: p, verdict: 'outside', why: 'chemin d’un autre dossier que le projet' };
    const cands = (byBase.get(base) || []).filter(c => c.toLowerCase() !== n.toLowerCase());
    if (cands.length) return { path: p, verdict: 'elsewhere', where: cands.slice(0, 3), why: `existe sous ${cands.slice(0, 3).map(c => `\`${c}\``).join(', ')}` };
    return { path: p, verdict: 'absent', why: 'introuvable dans le projet' };
  });
}

/** What a failing test output says, read by the code. */
export function readTestOutput(out) {
  const text = String(out || '');
  if (!text.trim()) return null;
  let m;
  if ((m = DISK_RE.exec(text))) return { kind: 'env_disk', line: clean(m[0]) };
  if ((m = PORT_RE.exec(text))) return { kind: 'env_port', port: m[1] || m[2] || null, line: clean(m[0]) };
  if ((m = NET_RE.exec(text))) return { kind: 'network', line: clean(m[0]) };
  if ((m = NODE_PKG_RE.exec(text))) {
    const mod = m[1];
    if (/^[./]|^[A-Za-z]:[\\/]/.test(mod)) return { kind: 'missing_file', file: mod, line: clean(m[0]) };
    return { kind: 'env_dependency', ecosystem: 'node', package: mod.startsWith('@') ? mod.split('/').slice(0, 2).join('/') : mod.split('/')[0], line: clean(m[0]) };
  }
  if ((m = PY_PKG_RE.exec(text))) return { kind: 'env_dependency', ecosystem: 'python', package: m[1].split('.')[0], line: clean(m[0]) };
  if ((m = ENOENT_RE.exec(text))) return { kind: 'missing_file', file: m[1] || m[2] || m[3], line: clean(m[0]) };
  if ((m = TEST_SELF_ERROR_RE.exec(text))) {
    // Where the error is: a frame of a test file ⇒ the test itself is broken.
    const after = text.slice(Math.max(0, m.index - 600), m.index + 1200);
    const frame = [...after.matchAll(/([\w./\\:-]+\.(?:m?js|cjs|ts|tsx|py|kt|java))(?::(\d+))?/g)].map(x => ({ file: x[1], line: x[2] || null }));
    const inTest = frame.find(f => TEST_FILE_RE.test(f.file));
    if (inTest) return { kind: 'test_wrong', file: inTest.file, at: inTest.line, line: clean(m[0]) };
    return { kind: 'code_wrong', line: clean(m[0]) };
  }
  // A REAL failure only (run p-20261113T142948-efad77: a suite stopped by its
  // timeout printed only ✔ lines, and its last one was handed to the fix step as
  // « the exact failure », 150 min in a loop). The runners' own reports first
  // (test-failures.mjs), then a line that marks a failure; never a passing line.
  const f = parseTestOutput(text);
  if (f.kind === 'tests' && f.failed.length) {
    const first = f.failed[0];
    const n = f.counts?.failed ?? f.failed.length;
    return { kind: 'code_wrong', line: clean(failureText(first), 300), failures: f.failed.slice(0, 5).map(x => clean(failureText(x), 300)), failed: n,
      ...(first.expected != null ? { expected: first.expected } : {}), ...(first.actual != null ? { actual: first.actual } : {}) };
  }
  const line = text.split('\n').map(l => l.trim()).find(l => FAILURE_LINE_RE.test(l) && !PASSED_LINE_RE.test(l) && !/^✖\s*failing tests:?$/i.test(l));
  if (line) return { kind: 'code_wrong', line: clean(line) };
  // No failing test in the output: said as such, never a target made up.
  return { kind: 'no_failure', line: '', reason: f.kind === 'not-run' ? f.reason : null, tail: f.tail.filter(l => !PASSED_LINE_RE.test(l)).slice(-6) };
}

/** Last useful lines of a test output, joined on one line and bounded (cause of a « no failure » pause). */
export function rawTail(lines, max = 600) {
  const text = (Array.isArray(lines) ? lines : []).map(l => String(l).trim()).filter(Boolean).slice(-6).join(' | ');
  return text.length > max ? `…${text.slice(-max)}` : text;
}

/** One failed test in one line: its runner line (or name), first error line, expected and actual. */
function failureText(t) {
  const ea = expectedActualText(t);
  const err = t.error && !(t.raw || '').includes(t.error) ? ` — ${t.error}` : '';
  return `${t.raw || `✖ ${t.name}`}${err}${ea ? ` — ${ea}` : ''}`;
}

/** A provider message read by the code (auth, limit, refusal, unknown model, outage). */
export function readProviderError(text) {
  const t = String(text || '');
  if (!t.trim()) return null;
  let m;
  if ((m = AUTH_RE.exec(t))) return { kind: 'env_auth', line: clean(lineAt(t, m.index)) };
  if ((m = REFUSAL_RE.exec(t))) return { kind: 'refusal', line: clean(lineAt(t, m.index)) };
  if ((m = LIMIT_RE.exec(t))) return { kind: 'limit', line: clean(lineAt(t, m.index)), until: (/jusqu'?à\s+(\S+)|until\s+(\S+)|resets?\s+(?:at\s+)?([^\s.]+)/i.exec(t) || []).slice(1).find(Boolean) || null };
  if ((m = PERMANENT_MODEL_RE.exec(t)) && /model|modèle/i.test(t)) return { kind: 'model_unknown', line: clean(lineAt(t, m.index)) };
  if ((m = TRANSIENT_RE.exec(t))) return { kind: 'provider_transient', line: clean(lineAt(t, m.index)) };
  return null;
}
function lineAt(t, i) { return t.slice(t.lastIndexOf('\n', i) + 1).split('\n')[0]; }

// Budget limits: their reason is a message of the orchestrator itself, which
// quotes the work (item text, review defects). « Voix indisponible » in an item
// is not a provider outage (run of 2026-10-23): only a real provider error,
// passed apart, is read for them.
export const BUDGET_LIMITS = Object.freeze(['items', 'duration', 'review', 'item_tests']);
const QUOTED_RE = /«[^»]*»?/g;

// Test output is never a provider message: « network error » in a CHANGELOG
// line, « 509.2256ms » read as a 5xx (runs of 2026-10-23).
const SUITE_REASON_RE = /^(la suite échoue|la suite passe encore|la suite reste rouge|les tests échouent)/i;
const TEST_LINE_RE = /^\s*(✔|✖|ℹ|▶|#|ok \d|not ok \d|at |test at |actual:|expected:|operator:|generatedMessage:|code: 'ERR_|diff:|AssertionError|\+ |- |'.*' !== )/;

/**
 * The text where a provider error may be read: what the model call passed apart
 * (providerError), plus the reason of a refusal that is not a test result,
 * stripped of the work it quotes and of any test-runner line.
 */
export function providerText(input = {}) {
  const raw = String(input.why || '');
  const out = String(input.testOutput || '').trim().slice(0, 200);
  const testReason = SUITE_REASON_RE.test(firstLine(raw)) || (out.length >= 20 && raw.includes(out));
  const why = BUDGET_LIMITS.includes(input.limit) || testReason ? ''
    : raw.split('\n').filter(l => !TEST_LINE_RE.test(l)).join('\n').replace(QUOTED_RE, '« … »');
  const apart = input.providerError && input.providerError !== input.why ? String(input.providerError) : '';
  return [apart, why].filter(Boolean).join('\n');
}

/** The same refusal twice in a row (numbers and hashes aside). */
export function isRepeated(attempts) {
  const sig = (w) => STRIP(firstLine(w)).replace(/[0-9a-f]{7,}/g, '#').replace(/\d+/g, 'n').slice(0, 160);
  const ws = (attempts || []).map(a => (typeof a === 'string' ? a : a?.why)).filter(Boolean);
  return ws.length >= 2 && sig(ws.at(-1)) === sig(ws.at(-2));
}

// ---------------------------------------------------------------------------
// The diagnosis
// ---------------------------------------------------------------------------

/**
 * input: {
 *   limit, step: {id, label}, why, attempts: [why], testOutput, changed: [file],
 *   providerError, model, slot, itemsLeft: [{n,text}], itemsDone, itemsMax,
 *   item: {n,text,declared}, written, files: [project files], orchNames: Set,
 *   modelTest: {model, ok, why}, defects: [text], aside: [...], extra: {...}
 * }
 * → { kind, transient, cause, evidence: [{source, text}], source: 'code', proof?, ...details }
 */
export function diagnosePause(input = {}) {
  const ev = [];
  const why = String(input.why || '');
  const motif = firstLine(why);
  const step = input.step?.label || input.step?.id || 'l’étape';
  const out = (kind, cause, extra = {}) => ({ kind, transient: TRANSIENT_KINDS.includes(kind), cause, evidence: ev, source: 'code', ...extra });
  const proof = modelProof(input);

  // A cause already established by the caller (infrastructure hold).
  if (input.known?.kind) {
    const k = input.known;
    return out(k.kind, k.cause || `${cap(CAUSE_KINDS[k.kind] || k.kind)}.`, { ...(k.proof ? { proof: k.proof } : {}), ...(k.until ? { until: k.until } : {}) });
  }
  // Pauses whose cause is their very nature (no criterion to read).
  switch (input.limit) {
    // Generics (pipelines phase 1): an irreversible operation without the user's words; an operation that failed.
    case 'autoriser': return out('authorization', `Ces opérations sont irréversibles et votre demande ne les autorise pas en toutes lettres : ${(input.extra?.operations || []).join(' ; ') || 'voir la liste'}. Rien n’a été lancé.`, { operations: input.extra?.operations || [] });
    case 'operation': return out('operation_failed', `${input.extra?.stage === 'precondition' ? 'Une condition préalable n’est pas remplie' : input.extra?.stage === 'execution' ? 'Une opération de fichiers a échoué' : `L’opération ${input.extra?.operation || ''} n’a pas produit l’effet vérifié`} : ${clean(motif, 260)}.`, { stage: input.extra?.stage || 'postcondition', operation: input.extra?.operation || null });
    // Vidéo « montage » (2026-11-09): a stopping point the user decides — its nature is the cause.
    case 'montage_plan': case 'montage_relecture': {
      const x = input.extra || {};
      const what = x.point === 'plan' ? 'le plan de montage' : 'le montage';
      return out('user_decision', x.atLimit
        ? `Point d’arrêt : ${what} a atteint sa limite de corrections (${x.max}) ; seule votre décision fait continuer.`
        : `Point d’arrêt : ${what} attend votre décision (validation ou corrections ; ${x.rounds || 0} correction(s) faite(s) sur ${x.max ?? '?'}).`,
      { point: x.point || null, rounds: x.rounds || 0, max: x.max ?? null, atLimit: !!x.atLimit });
    }
    // Interface (0.180.0): the mockup waits for the user's validation (or, after the delay, the model's).
    case INTERFACE_GATE: {
      const x = input.extra || {};
      return out('user_decision', x.atLimit
        ? `Point d’arrêt : la maquette de l’interface a atteint sa limite de corrections (${x.max}) ; seule votre décision fait continuer.`
        : `Point d’arrêt : la maquette de l’interface attend votre décision avant toute réalisation (validation ou corrections ; ${x.rounds || 0} correction(s) faite(s) sur ${x.max ?? '?'}).`,
      { point: 'maquette', rounds: x.rounds || 0, max: x.max ?? null, atLimit: !!x.atLimit });
    }
    case 'doutes': return out('missing_info', `Avant toute suppression, ${input.extra?.doubts || 'des'} fichier(s) sont en doute : seule votre réponse dit s’il faut les supprimer.`);
    // Lot 4 (loop-guard.mjs, lever methodChange): a step that cannot succeed by construction.
    case 'structural': return out('structural', `L’étape « ${step} » ne peut pas réussir par construction : ${clean(input.extra?.why || motif, 400)}. La relancer échouerait encore ; une tâche directe (un tour ordinaire, hors pipeline) peut faire ce travail.`, { reason: input.extra?.reason || null, files: input.extra?.files || [] });
    case 'orphaned': return out('interrupted', `L’exécution s’est arrêtée sans finir : ${clean(why || 'son processus n’existe plus', 200)}.`);
    case 'items_blocked': return out('items_blocked', `${(input.aside || []).length} item(s) ont été mis de côté pour une raison précise (${(input.aside || []).map(a => `item ${a.group} : ${clean(a.reason || a.why, 80)}`).join(' ; ')})${deliveryState(input)}.`, { aside: input.aside || [], provisional: input.provisional || [] });
    case 'aside_conflict': return out('aside_conflict', `Les modifications d’un item mis de côté ne s’appliquent plus sur le travail livré depuis : ${clean(motif, 200)}.`);
    case 'launch_refused': return out('orchestrator', `L’orchestrateur (dispatch.mjs) a refusé de lancer l’étape « ${step} » avant d’appeler le model : ${clean(motif, 200)}.`);
    case 'classifier': {
      const empty = /case[^\n]*(vide|absent|aucun model|pas de model)|no model|non affect/i.test(why);
      if (empty) return out('classifier', `Le choix automatique a échoué parce qu’aucun model n’est affecté à la case « routage.classifier » : ${clean(motif, 160)}.`, { repair: 'case' });
      const p = readProviderError(why);
      if (p && TRANSIENT_KINDS.includes(p.kind)) { ev.push({ source: 'fournisseur', text: p.line }); return out(p.kind, `Le choix automatique a échoué à cause d’une panne passagère du model de la case « routage.classifier » : ${p.line}.`); }
      return out('classifier', `Le model de la case « routage.classifier » n’a pas pu faire le choix : ${clean(motif, 200)}.`);
    }
    default: break;
  }

  // 1. Refused criterion and its reason (orchestrator messages).
  if (motif) ev.push({ source: 'critère', text: clean(motif, 300) });
  let m;
  // The item's tests were not executed at a Red / Green check: nothing about the code or the model.
  if ((m = /^erreur d.outillage\s*:\s*(.*)$/i.exec(motif))) {
    return out('tooling', `Erreur de l’outillage de tests à l’étape « ${step} » : ${clean(m[1], 600)}. Aucun verdict n’a été rendu sur le test ni sur le code.`);
  }
  // Livrer done by the program (0.140.0): its own release broke the delivery —
  // never « corriger le code », which would relaunch the identical release.
  if (input.codeDelivery) {
    const cd = input.codeDelivery;
    const st = cd.stale || [];
    if (st.length) {
      const list = st.map(x => `\`${x.file}\`${x.line ? ` ligne ${x.line}` : ''}${x.found ? ` (« ${x.found} »)` : ''}${x.why ? ` — ${x.why}` : ''}`).join(', ');
      ev.push({ source: 'livraison', text: clean(list, 300) });
      return withRepeat(out('version_stale', `La livraison faite par le programme a passé la version de ${cd.from || '?'} à ${cd.to || '?'}, mais ${st.length > 1 ? 'ces mentions de version ne sont' : 'cette mention de version n’est'} pas à jour : ${list}. Le programme ne met à jour que les fichiers de version et les mentions déclarées (pipeline.json → versionMentions, ou la ligne « Version » du README).`,
        { stale: st, from: cd.from || null, to: cd.to || null }), input);
    }
    const t = cd.red ? readTestOutput(input.testOutput || why) : null;
    if (t && ['code_wrong', 'test_wrong'].includes(t.kind)) {
      ev.push({ source: 'sortie des tests', text: t.line });
      return withRepeat(out('code_delivery', `Tests rouges après livraison : la suite échoue après la livraison faite par le programme (version ${cd.from || '?'} → ${cd.to || '?'}, CHANGELOG, exigence, commit) : ${t.line || 'test en échec'}. Le travail était vert avant Livrer : c’est la livraison qui casse ce test, et la refaire à l’identique échouerait encore.`,
        { failure: t.line, from: cd.from || null, to: cd.to || null }), input);
    }
  }
  // Livrer refused by the pre-commit hook (runs of 26-27/10): not « no file changed »,
  // the work is there but no green report covers the release tree.
  if (/^commit impossible\s*:.*delivery-gate/i.test(motif)) {
    ev.push({ source: 'hook pre-commit', text: clean(motif, 300) });
    return withRepeat(out('delivery_gate', `Le hook pre-commit de livraison a refusé le commit de l’étape « ${step} » : ${clean(motif.replace(/^commit impossible\s*:\s*/i, ''), 220)}. Le travail des étapes précédentes est bien présent dans la copie (non commité) ; il manque un rapport de non-régression vert sur l’arbre exact de la release.`, { }), input);
  }
  // Livrer refused because the suite is red after the delivery (whoever wrote
  // it): a deterministic cause, never an outage nor « continuer » (2026-10-23).
  if (/^la suite échoue après la livraison/i.test(motif)) {
    const t = readTestOutput(input.testOutput || why);
    if (!t || ['code_wrong', 'test_wrong'].includes(t.kind)) {
      if (t) ev.push({ source: 'sortie des tests', text: t.line });
      return withRepeat(out('code_delivery', `Tests rouges après livraison : la suite échoue après l’étape « ${step} » (version, CHANGELOG, exigence, commit) : ${t?.line || 'test en échec'}. Le travail était vert avant Livrer : c’est la livraison qui casse ce test, et la refaire à l’identique échouerait encore.`,
        { failure: t?.line || null }), input);
    }
  }
  if (/^la suite passe encore/i.test(motif)) {
    const item = input.item?.text ? ` « ${input.item.text} »` : '';
    return withRepeat(out('test_passes', `Le nouveau test${item} passe déjà sans aucun code nouveau : soit il ne vérifie pas le comportement qui manque, soit ce comportement existe déjà dans le code.`), input);
  }
  if ((m = /^chemins cités inexistants\s*:\s*(.+)$/i.exec(motif))) {
    const judged = judgeMissingPaths(m[1].split(/\s*,\s*/).filter(Boolean), { files: input.files || [], orchNames: input.orchNames || new Set() });
    const parts = judged.map(j => `\`${j.path}\` (${j.why})`);
    const absent = judged.filter(j => j.verdict === 'absent');
    const falsePos = judged.filter(j => j.verdict !== 'absent' && j.verdict !== 'elsewhere');
    const kind = absent.length ? 'cited_paths' : 'criterion_strict';
    const head = absent.length ? `L’étape « ${step} » a été refusée parce qu’elle cite ${judged.length} chemin(s) introuvable(s) dans le projet` : `L’étape « ${step} » a été refusée à tort : les ${judged.length} chemin(s) qu’elle cite ne sont pas inventés`;
    return out(kind, `${head} : ${parts.join(', ')}.`, { paths: judged, criterion: 'citedPaths', falsePositives: falsePos.length });
  }
  if (/aucun test ajouté ni modifié/i.test(motif)) return withRepeat(out('no_test', `L’étape « ${step} » n’a ajouté ni modifié aucun fichier de test${input.item?.text ? ` pour « ${input.item.text} »` : ''}.`), input);
  if ((m = /^artefact\s+(\S+)\s+absent ou vide/i.exec(motif))) return withRepeat(out('missing_file', `L’étape « ${step} » n’a pas écrit son compte rendu \`${m[1]}\`, exigé pour la valider.`, { file: m[1] }), input);
  if (/aucun commit créé/i.test(motif)) return withRepeat(out('no_commit', 'La livraison n’a créé aucun commit : rien n’est enregistré dans git.'), input);
  if (/^aucune modification\b/i.test(motif) && input.limit !== 'review') return withRepeat(out('no_change', `L’étape « ${step} » n’a modifié aucun fichier du projet.`), input);
  if ((m = /^(\S+)\s*:\s*sections? manquantes?\s*:?\s*(.+)$/i.exec(motif)) || (m = /^()sections? manquantes?\s*:?\s*(.+)$/i.exec(motif))) {
    return withRepeat(out('missing_sections', `Le compte rendu${m[1] ? ` \`${m[1]}\`` : ''} de l’étape « ${step} » n’a pas les sections exigées : ${clean(m[2], 200)}.`, { file: m[1] || null, sections: clean(m[2], 200) }), input);
  }
  if ((m = /lecture seule, mais des fichiers du projet ont changé\s*:\s*(.+)$/i.exec(motif)) || (m = /ne touche que des tests ; modifiés hors tests\s*:\s*(.+)$/i.exec(motif))
    || (m = /fichiers de test modifiés \([^)]*\)\s*:\s*(.+)$/i.exec(motif))) {
    return withRepeat(out('scope_violation', `L’étape « ${step} » a modifié des fichiers hors de ce qu’elle a le droit de toucher : ${clean(m[1], 200)}.`, { files: clean(m[1], 200) }), input);
  }
  // Design (0.146.0): a critique refused by the code (screen missing or not looked at, gravity,
  // stop criterion) is the step's work to complete — never « a criterion too strict ».
  if (/^(critique|second-avis)\.json : /.test(motif)) return withRepeat(out('bad_format', `La critique de l’étape « ${step} » est incomplète : ${clean(motif.replace(/^[\w-]+\.json : /, ''), 240)}.`), input);
  if (/\bJSON\b[^\n]*(invalide|illisible|attendu)|(invalide|illisible)[^\n]*\bJSON\b|n.est pas un JSON/i.test(motif)) return withRepeat(out('bad_format', `Le compte rendu de l’étape « ${step} » n’a pas le format exigé : ${clean(motif, 220)}.`), input);
  // An argument refusal of dispatch.mjs (exit 64/65), not a provider failure it relays.
  if (/\(code 6[45]\)/.test(why) && (m = /\[dispatch\]\s*(.+)$/.exec(why)) && !readProviderError(m[1])) return out('orchestrator', `L’orchestrateur (dispatch.mjs) a refusé de lancer l’étape « ${step} » avant d’appeler le model : ${clean(m[1], 200)}.`);
  if (input.limit === 'item_tests') {
    const d = input.item?.declared, w = input.written;
    return out('criterion_strict', `L’item n° ${input.item?.n ?? '?'}${input.item?.text ? ` « ${clean(input.item.text, 80)} »` : ''} annonçait ${d ?? '?'} test(s) mais en a écrit ${w ?? '?'} : le critère du nombre de tests le refuse.`, { criterion: 'itemTests', declared: d, written: w });
  }

  // 2. Test output.
  const t = readTestOutput(input.testOutput || (/la suite échoue/i.test(motif) ? why : ''));
  // 0.194.0: the suite did not end by itself, no test failing, and the orchestrator found (and
  // closed) the processes it left open — that is the cause, named; never a blind replay.
  const lg = Array.isArray(input.test?.leftovers) ? input.test.leftovers : [];
  // 0.219.4: the test command itself still running at its deadline means the processes
  // closed were the tests in progress, not left open — a timeout, never « fix the closing »
  // (run p-20261127T131756-bcc958: 126 suites cut at 30 min, no test leaking anything).
  if (cutAtDeadline(input.test) && !['code_wrong', 'test_wrong'].includes(t?.kind)) {
    ev.push({ source: 'processus', text: `encore en cours au délai (la commande de tests tournait toujours), arrêtés par l’orchestrateur : ${leftoverText(lg)}` });
    return suiteTimeoutOut(input, out, motif);
  }
  if (lg.length && (input.test.timedOut || input.test.heldOpen) && !['code_wrong', 'test_wrong'].includes(t?.kind)) {
    const names = leftoverText(lg);
    const owners = [...new Set(lg.map(l => l.owner).filter(Boolean))];
    ev.push({ source: 'processus', text: `restés ouverts après les tests, fermés par l’orchestrateur : ${names}` });
    return withRepeat(out('lingering_process', `Les tests ne se terminaient pas : ${lg.some(l => l.browser) ? 'un navigateur headless lancé par les tests n’a jamais été fermé' : 'un processus lancé par les tests n’a jamais été fermé'} (${names})${input.test.timedOut ? `, et la suite a été arrêtée à son délai${input.test.ms ? ` après ${Math.round(input.test.ms / 60_000)} min` : ''}` : ', et il gardait la sortie des tests ouverte'}. Aucun test n’est en échec. L’orchestrateur a fermé ces processus ; ${owners.length ? `c’est ${owners.length > 1 ? 'les tests' : 'le test'} ${owners.map(o => `\`${o}\``).join(', ')} qui doi${owners.length > 1 ? 'vent' : 't'} les fermer` : 'le test qui les lance doit les fermer'} à sa fin. Relancer la suite telle quelle finirait de la même façon.`,
      { failure: null, timedOut: !!input.test.timedOut, leftovers: lg.slice(0, 10), owners }), input);
  }
  if (t) {
    if (t.line) ev.push({ source: 'sortie des tests', text: t.line });
    if (t.kind === 'env_disk') return out('env_disk', `Les tests échouent parce que le disque est plein (${t.line}).`);
    if (t.kind === 'env_port') return out('env_port', `Les tests échouent parce que le port ${t.port || '(voir la sortie)'} est déjà occupé par un autre processus (${t.line}).`, { port: t.port });
    if (t.kind === 'network') return out('network', `Les tests échouent à cause du réseau ou d’un service distant injoignable (${t.line}), pas d’un test cassé.`);
    if (t.kind === 'env_dependency') return out('env_dependency', `Les tests échouent parce que la dépendance « ${t.package} » n’est pas installée (${t.line}).`, { package: t.package, ecosystem: t.ecosystem });
    if (t.kind === 'missing_file') return withRepeat(out('missing_file', `Les tests échouent parce que le fichier \`${t.file}\` est introuvable (${t.line}).`, { file: t.file }), input);
    if (t.kind === 'test_wrong') return withRepeat(out('test_wrong', `Le test lui-même est en erreur (${t.line}, dans \`${t.file}${t.at ? `:${t.at}` : ''}\`), pas le code qu’il vérifie.`, { file: t.file }), input);
    if (t.kind === 'no_failure' && (input.limit === 'green' || /la suite échoue/i.test(motif))) {
      const ts = input.test || {};
      const timedOut = !!ts.timedOut || (ts.code === null && /code null/.test(motif)) || /arrêtée à son délai/.test(motif);
      ev.push({ source: 'sortie des tests', text: timedOut ? 'délai dépassé, aucun test en échec dans la sortie' : `aucun test en échec dans la sortie${t.reason ? ` (${t.reason})` : ''}` });
      // 0.185.2 (run p-20261118T133405-3870a4): a timeout without failure is its own cause — the
      // suite is too long or stuck; nothing to « fix », and never a blind change of approach.
      if (timedOut) return suiteTimeoutOut(input, out, motif);
      // 0.209.1: the raw end of the output is the only clue left — always quoted, never a bare « code 1 ».
      const tail = rawTail(t.tail);
      return withRepeat(out('no_failure', `La suite de tests s’est terminée en erreur (code ${ts.code ?? '?'}) sans nommer aucun test en échec (aucune ligne ✖, « not ok » ni FAIL dans sa sortie)${t.reason ? ` : ${clean(t.reason, 160)}` : ''}. Il n’y a donc pas d’échec précis à corriger ; il faut d’abord établir pourquoi la commande échoue.${tail ? ` Fin de la sortie : ${tail}` : ''}`,
      { failure: null, timedOut, ...(tail ? { outputTail: tail } : {}) }), input);
    }
    if (input.limit === 'green' || /la suite échoue encore/i.test(motif)) return withRepeat(out('code_wrong', `Le code ne fait pas encore passer le test${input.item?.text ? ` « ${clean(input.item.text, 80)} »` : ''} : ${t.line || 'la suite reste rouge'}.`, { failure: t.line }), input);
  }

  // 3. Diff of the last attempt.
  if (Array.isArray(input.changed)) ev.push({ source: 'diff', text: input.changed.length ? `${input.changed.length} fichier(s) modifié(s) : ${input.changed.slice(0, 5).join(', ')}` : 'aucun fichier modifié' });

  // 4. Provider error.
  const p = readProviderError(providerText(input));
  if (p) {
    ev.push({ source: 'fournisseur', text: p.line });
    const mdl = input.model ? `le model ${input.model}` : 'le model';
    const ofMdl = input.model ? `du model ${input.model}` : 'du model';
    if (p.kind === 'env_auth') return out('env_auth', `La connexion de Claude a expiré (OAuth) : ${p.line}. Plus aucun model Claude ne peut répondre tant qu’elle n’est pas renouvelée.`);
    if (p.kind === 'refusal') return out('refusal', `Le fournisseur ${ofMdl} refuse la demande (politique d’usage) : ${p.line}.`, { proof: { kind: 'refusal', text: p.line } });
    // A usage limit is not the model's fault: it comes back by itself (no proof, no « changer le model »).
    if (p.kind === 'limit') return out('limit', `${cap(mdl)} a atteint sa limite d’utilisation${p.until ? ` (jusqu’à ${p.until})` : ''} : ${p.line}.`, { until: p.until });
    if (p.kind === 'model_unknown') return out('model_unknown', `${cap(mdl)} n’existe pas ou n’est pas servi par son fournisseur : ${p.line}.`, { proof: { kind: 'unknown-model', text: p.line } });
    if (p.kind === 'provider_transient') {
      if (input.limit === 'launch') return out('launch', `${cap(mdl)} n’a rien produit ${input.extra?.failures || 'plusieurs'} fois de suite malgré des attentes de plus en plus longues : ${p.line}.`, proof ? { proof } : {});
      return out('provider_transient', `Le fournisseur ${ofMdl} a une panne passagère : ${p.line}.`);
    }
  }
  if (input.limit === 'launch') return out('launch', `${cap(input.model ? `le model ${input.model}` : 'le model')} n’a rien produit ${input.extra?.failures || 'plusieurs'} fois de suite : ${clean(motif || 'sortie sans résultat', 200)}.`, proof ? { proof } : {});
  if (input.limit === 'model_unavailable') return out('provider_transient', `Le model ${input.model || ''} est momentanément indisponible : ${clean(motif, 200)}.`);

  // 5. Limit reached.
  const left = input.itemsLeft || [];
  const max = input.itemsMax || 15;
  if (input.limit === 'items') return out('too_big', (input.itemsDone || 0) === 0
    ? `La liste prévoit ${left.length} tests alors qu’une exécution en fait au plus ${max} : la demande est trop grosse pour une seule exécution.`
    : `${input.itemsDone} tests sont faits (le maximum d’une exécution) et il en reste ${left.length} : la demande est trop grosse pour une seule exécution.`, { left: left.map(i => i.text), max });
  if (input.limit === 'duration') {
    if (left.length > 5) return out('too_big', `La durée maximale de travail est atteinte et il reste ${left.length} tests à faire : la demande est trop grosse pour une seule exécution.`, { left: left.map(i => i.text), max: input.itemsMax });
    return out('criterion_strict', `La durée maximale de travail d’une exécution (${input.extra?.duration || '90 min'}) est atteinte${left.length ? ` alors que la fin est proche (${left.length} test(s) restant(s))` : ' ; le travail n’est pas trop gros (aucune liste de tests en attente)'}.`, { criterion: 'duration' });
  }
  if (input.limit === 'review') {
    const ds = (input.defects || []).map(d => clean(d, 160));
    return out('review_defects', `La relecture relève encore ${ds.length || 'des'} défaut(s) précis après ${input.extra?.rounds || 'plusieurs'} tour(s) de corrections${ds.length ? ` : ${ds.slice(0, 3).join(' ; ')}` : ` : ${clean(motif.replace(/^la revue relève encore\s*:\s*/i, ''), 240)}`}.`, { defects: ds });
  }
  if (input.limit === 'item_commit') return out('git_commit', `git a refusé le commit de l’item : ${clean(motif.replace(/^.*a échoué\s*:\s*/, ''), 220)}.`);
  if (input.limit === 'undelivered') return out('undelivered_work', `L’exécution n’a plus d’item à livrer, mais la copie contient du travail non livré : ${clean(motif, 260)}.`, { files: input.extra?.files || [] });
  if (input.limit === 'precondition') {
    if (input.extra?.environment) return out('network', `Les tests du projet échouent avant toute modification pour une raison d’environnement (${clean(input.extra.environment, 160)}), pas d’un test cassé.`);
    return out('base_red', `Les tests du projet échouent déjà avant toute modification${input.extra?.failing ? ` (${clean(input.extra.failing, 200)})` : ''} : impossible de vérifier qu’un nouveau test échoue à cause de lui seul.`);
  }

  // 6. Missing file named by the reason.
  if ((m = ENOENT_RE.exec(why))) { const f = m[1] || m[2] || m[3]; return out('missing_file', `Le fichier \`${f}\` est introuvable.`, { file: f }); }

  // Plain words (2026-11-22): which step stopped, and the exact last message, quoted.
  return withRepeat(out('unknown', `Cause non établie automatiquement : l’étape « ${step} » s’est arrêtée sur un message que l’orchestrateur ne sait pas interpréter — « ${clean(motif || input.limit || 'aucun motif enregistré', 240)} ».`), input);
}
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * A test run stopped at its timeout with no failing test (0.185.2, run
 * p-20261118T133405-3870a4): its own cause — too long or stuck; nothing to « fix ».
 * `out` is diagnosePause's builder (it carries the evidence gathered so far).
 */
function suiteTimeoutOut(input, out, motif) {
  const ts = input.test || {};
  // The duration always said (0.197.0): from the run, else from the reason (« après N min »).
  const said = /après (\d+) min/.exec(motif);
  const mins = ts.ms ? ` (arrêtée après ${Math.max(1, Math.round(ts.ms / 60_000))} min)` : said ? ` (arrêtée après ${said[1]} min)` : '';
  const scope = ts.targeted ? 'les tests ciblés de l’étape' : 'la suite de tests';
  return withRepeat(out('suite_timeout', `Suite trop longue / délai dépassé — ${scope} n’${ts.targeted ? 'ont' : 'a'} pas fini dans le délai${mins} : arrêté${ts.targeted ? 's' : 'e'} sans qu’aucun test soit en échec dans la sortie. Il n’y a donc pas d’échec précis à corriger : ${ts.targeted ? 'un test qui ne se termine pas, ou un processus resté ouvert' : 'la suite est trop longue pour ce délai, ou un test ne se termine pas'} — c’est ce qu’il faut trouver, pas « faire passer » un test.`,
    { failure: null, timedOut: true, targeted: !!ts.targeted, timeoutFactor: ts.timeoutFactor || 1 }), input);
}

/** Same refusal on the last two attempts: noted (the menu offers another approach). */
function withRepeat(d, input) {
  if (isRepeated(input.attempts)) { d.repeated = true; d.cause += ' La même erreur s’est produite à chaque essai.'; }
  return d;
}

/** Proof that the MODEL is at fault, or null (« changer de model » requires one). */
export function modelProof(input = {}) {
  if (input.modelTest && input.modelTest.ok === false && (!input.model || input.modelTest.model === input.model)) return { kind: 'model-test', text: `le test du model ${input.modelTest.model || ''} a échoué : ${clean(input.modelTest.why, 160)}` };
  if (input.succeededElsewhere) return { kind: 'succeeded-elsewhere', text: clean(input.succeededElsewhere, 200) };
  const p = readProviderError(providerText(input));
  if (p?.kind === 'model_unknown') return { kind: 'unknown-model', text: p.line };
  if (p?.kind === 'refusal') return { kind: 'refusal', text: p.line };
  return null;
}

// ---------------------------------------------------------------------------
// The menu
// ---------------------------------------------------------------------------

/**
 * Every menu word, with what the engine does with it. `resume`: the run goes
 * on (the option's `effect` is applied first); `abandon`: closed; `test`,
 * `model`: answered, still paused; `accept`, `deleteDoubts`: resume variants.
 */
export const OPTION_KEYS = Object.freeze({
  'continuer': 'resume', 'corriger le test': 'resume', 'écrire le test': 'resume', 'changer d’approche': 'resume',
  'corriger le code': 'resume', 'corriger les références': 'resume', 'créer le fichier': 'resume', 'ajuster le critère': 'resume',
  'découper': 'resume', 'prolonger': 'resume', 'corriger les défauts': 'resume', 'réduire les tests': 'resume',
  'compléter le compte rendu': 'resume', 'respecter le périmètre': 'resume', 'corriger le format': 'resume',
  'réparer': 'resume', 'réparé': 'resume', 'confier au model': 'resume', 'reconnecté': 'resume', 'relancer après correction': 'resume', 'garder les doutes': 'resume',
  'reprendre les items': 'resume', 'écarter l’item': 'resume', 'relancer l’étape': 'resume', 'refaire le commit': 'resume',
  'autoriser': 'resume', 'relancer l’opération': 'resume', 'allonger le délai': 'resume', 'chercher le blocage': 'resume', 'corriger la fermeture': 'resume',
  'valider le plan': 'resume', 'corriger le plan': 'resume', 'valider le montage': 'resume', 'corriger le montage': 'resume',
  'valider la maquette': 'resume', 'corriger la maquette': 'resume', 'décider à ma place': 'resume',
  'tâche directe': 'resume', 'livrer ce qui est fait': 'resume',
  'accepter': 'accept', 'tout supprimer': 'deleteDoubts',
  'abandonner': 'abandon', 'simplifier': 'abandon', 'livrer sans eux': 'abandon', 'arrêter en conservant les commits provisoires': 'abandon',
  'tester le model': 'test', 'changer le model': 'model',
});
/** Closing words that never fold a commit (« livrer sans eux » is also the answer to older pauses). */
export const KEEP_COMMITS_KEY = 'arrêter en conservant les commits provisoires';
export const KEEPING_KEYS = Object.freeze(['livrer sans eux', KEEP_COMMITS_KEY]);
const provisionalList = (provisional) => (provisional || []).map(p => `${p.group === 0 ? 'travail d’avant la montée en complet' : `item ${p.group}`} (${String(p.commit).slice(0, 7)})`).join(' ; ');
/** What the rest of the work really is: never « les autres sont livrés » without a delivered item. */
const deliveryState = ({ delivered, provisional }) => (provisional?.length
  ? ` ; ${delivered ? `${delivered} item(s) livré(s)` : 'aucun item livré'}, commits provisoires non livrés : ${provisionalList(provisional)}`
  : delivered > 0 ? ', les autres sont livrés' : delivered === 0 ? ', aucun item n’est livré' : '');

// Every apostrophe a keyboard or an editor produces reads as the menu's own (« changer d'approche » = « changer d’approche »).
const APOSTROPHES_RE = /[’'‘`´ʼ′]/g;
const keyNorm = (s) => STRIP(s).replace(APOSTROPHES_RE, '\'').replace(/\s+/g, ' ').trim();

/** The menu word a reply starts with (longest first), or null. Explicit menu words only. */
export function matchOptionKey(reply, keys = Object.keys(OPTION_KEYS)) {
  const r = keyNorm(String(reply || '').replace(/^\s*\[CHEF_ANSWER\]\s*/i, '').replace(/^[«"\s]+/, ''));
  for (const k of [...keys].sort((a, b) => b.length - a.length)) {
    const n = keyNorm(k);
    if (r === n || r.startsWith(`${n} `) || r.startsWith(`${n}.`) || r.startsWith(`${n},`) || r.startsWith(`${n}!`) || r.startsWith(`${n}»`) || r.startsWith(`${n} »`)) return k;
  }
  return null;
}

/**
 * The menu word a reply consists of — run ids, quotes and punctuation aside —
 * or null. « changer d'approche p-… » is that answer; « changer d’approche du
 * cache de X » is a request (more than the menu word).
 */
export function bareMenuAnswer(reply) {
  const bare = String(reply || '').replace(/^\s*\[CHEF_ANSWER\]\s*/i, '').replace(/\bp-\d{8}T\d{6}-[a-z0-9]{4,8}\b/g, ' ')
    .replace(/[\s.!…:,;«»"“”„]+/g, ' ').trim();
  const key = bare ? matchOptionKey(bare) : null;
  return key && keyNorm(key).length >= keyNorm(bare).length - 1 ? key : null;
}

/**
 * Options derived from the diagnosis. ctx: { project, step: {id,label}, slot,
 * model, delivered: n, canAccept, itemsMax, greenAttempts, criteriaAttempts,
 * reviewRounds, durationText, cwdKind: 'node'|'python'|null, restoreQueue }.
 * → { options: [{key, does, effect?}], recommend: {key, why} }
 */
export function smartMenu(d, ctx = {}) {
  const O = [];
  const add = (key, does, effect = null) => { if (!O.some(o => o.key === key)) O.push({ key, does, ...(effect ? { effect } : {}) }); };
  let rec = null;
  const step = ctx.step?.label || 'l’étape';
  const delivered = ctx.delivered > 0;
  const abandonText = d.provisional?.length
    ? `j’arrête et je retire de la branche les commits provisoires non relus (${provisionalList(d.provisional)}) ; leurs modifications restent dans le projet, non commitées${delivered ? ' ; les items déjà livrés restent dans leurs commits' : ''}.`
    : delivered
    ? 'j’arrête : les items déjà livrés restent dans leurs commits, le reste n’est pas livré (ses modifications restent dans le projet).'
    : 'j’arrête et je ne livre rien ; les modifications déjà faites restent dans le projet, non enregistrées dans git.';
  const approach = (text) => add('changer d’approche', `je relance « ${step} » avec une autre méthode : ${text}`, { message: `CHANGER D’APPROCHE (décision prise à la pause, cause : ${d.cause}) — ne refais pas la même tentative. ${text}` });

  switch (d.kind) {
    case 'test_passes':
      // A step that reuses the Red criterion outside the Development (Incident)
      // has no DEJA_COUVERT: the test must reproduce the defect.
      if (ctx.coveredAllowed === false) {
        add('corriger le test', `je relance « ${step} » avec la consigne : réécrire le test pour qu’il reproduise précisément le défaut signalé et échoue tant qu’il est présent.`,
          { message: `CORRIGER LE TEST : ${d.cause} Réécris le test pour qu’il reproduise exactement le défaut signalé et ÉCHOUE sur le code actuel. Pas d’exception « déjà couvert » à cette étape.` });
        if (d.repeated) approach('chercher d’abord dans le code et les journaux (Grep) les conditions exactes du défaut, puis écrire un test qui les reproduit.');
        rec = d.repeated ? ['changer d’approche', 'le même test passant a été refusé à chaque essai : il faut d’abord établir les conditions exactes du défaut.']
          : ['corriger le test', 'c’est le test qui ne reproduit pas le défaut : le corriger agit directement sur la cause.'];
        break;
      }
      add('corriger le test', `je relance « ${step} » avec la consigne : réécrire le test pour qu’il vérifie précisément le comportement qui manque et échoue tant qu’il n’est pas codé ; si ce comportement existe déjà, le déclarer DEJA_COUVERT avec la preuve (fichier:ligne ou commit).`,
        { message: `CORRIGER LE TEST : ${d.cause} Réécris le test pour qu’il vérifie exactement le comportement demandé et ÉCHOUE sur le code actuel. Si le comportement existe déjà dans le code, écris DEJA_COUVERT en tête de l’artefact avec la preuve (fichier:ligne du code de production, ou commit).` });
      if (d.repeated) approach('chercher d’abord dans le code (Grep) où ce comportement est implémenté ; s’il existe, déclarer DEJA_COUVERT avec cette preuve ; sinon écrire un test qui cible l’écart précis trouvé.');
      rec = d.repeated ? ['changer d’approche', 'le même test passant a été refusé à chaque essai : réécrire le test de la même façon échouerait encore ; il faut d’abord établir si le comportement existe déjà.']
        : ['corriger le test', 'c’est le test qui ne vérifie pas ce qui manque : le corriger agit directement sur la cause.'];
      break;
    case 'no_test':
      add('écrire le test', `je relance « ${step} » avec la consigne : nommer d’abord le fichier de test et le cas exact, puis l’écrire réellement (un test qui échoue).`,
        { message: `ÉCRIRE LE TEST : ${d.cause} Commence par écrire dans l’artefact le chemin du fichier de test et le nom du cas, puis crée ou modifie réellement ce fichier.` });
      if (d.repeated) approach('écrire le test dans un NOUVEAU fichier de test dédié à cet item, à côté des tests existants du projet.');
      rec = [d.repeated ? 'changer d’approche' : 'écrire le test', d.repeated ? 'deux essais ont fini sans test : la consigne seule ne suffit pas, un fichier dédié lève l’ambiguïté.' : 'aucun test n’a été écrit : c’est exactement ce qui manque.'];
      break;
    case 'test_wrong':
      add('corriger le test', `je relance « ${step} » avec la consigne : corriger l’erreur du test lui-même (${d.evidence.at(-1)?.text || 'voir la sortie'}${d.file ? `, dans \`${d.file}\`` : ''}) sans toucher au code de production.`,
        { message: `CORRIGER LE TEST : ${d.cause} Corrige d’abord cette erreur dans le fichier de test, puis vérifie que le test échoue ou passe pour la bonne raison.` });
      rec = ['corriger le test', 'l’erreur est dans le test : tant qu’il ne s’exécute pas, aucun code ne peut le faire passer.'];
      break;
    case 'code_wrong':
      add('corriger le code', `je relance « ${step} » en lui donnant l’échec exact à résoudre (${clean(d.failure || '', 120)}).`,
        { message: `CORRIGER LE CODE : ${d.cause} Pars de cet échec exact, lis la fonction en cause, et fais la plus petite modification qui le fait passer.` });
      if (d.repeated) approach('repartir de l’écart exact (valeur attendue contre valeur obtenue), écrire dans l’artefact l’hypothèse de cause AVANT de modifier, et ne modifier que la fonction en cause.');
      rec = d.repeated ? ['changer d’approche', 'la même correction a échoué à chaque essai : la refaire échouerait encore.'] : ['corriger le code', 'l’échec est précis : le donner tel quel à l’étape agit sur la cause.'];
      break;
    case 'suite_timeout': {
      // Nothing failed: the suite is too long or stuck. Never a blind « changer d’approche »;
      // the options act on the timeout itself, or look for what does not finish.
      const f = Number.isInteger(d.timeoutFactor) && d.timeoutFactor >= 1 ? d.timeoutFactor : 1;
      if (f < 4) add('allonger le délai', `je relance « ${step} » avec le délai des tests ${f > 1 ? `porté de ×${f} à ×${Math.min(4, f * 2)}` : 'doublé'} pour cette exécution seulement : utile si les tests sont seulement plus longs que le délai, sans rien bloquer.`, { slowTests: true });
      add('chercher le blocage', `je relance « ${step} » avec la consigne de trouver d’abord ce qui ne se termine pas (test par test, chacun avec un délai), de l’écrire dans l’artefact, puis de corriger cette cause seulement.`,
        { message: `TESTS ARRÊTÉS À LEUR DÉLAI, SANS ÉCHEC (décision prise à la pause, cause : ${d.cause}) — aucun test n’est en échec : ne modifie pas le code pour « faire passer » un test. Lance les tests concernés un par un, chacun avec un délai court, pour trouver celui qui ne se termine pas (ou le processus, le serveur, le minuteur resté ouvert) ; écris-le dans l’artefact AVANT de modifier, puis corrige cette cause seulement.` });
      add('relancer l’étape', `je relance « ${step} » telle quelle : utile seulement si la machine était chargée pendant le passage des tests.`);
      rec = d.targeted || f >= 4
        ? ['chercher le blocage', d.targeted ? 'même les tests ciblés de l’étape n’ont pas fini : un test ou un processus ne se termine pas, allonger le délai n’y changerait rien.' : 'le délai a déjà été allongé au maximum : il faut trouver ce qui ne se termine pas.']
        : ['allonger le délai', 'aucun test n’est en échec et la suite entière a été lancée : elle est trop longue pour ce délai ; l’allonger pour cette exécution débloque l’étape sans rien changer au code (la suite complète reste vérifiée a posteriori).'];
      break;
    }
    case 'lingering_process': {
      // A process the tests left open: never « relancer l’étape » nor « allonger le délai »
      // (the same suite would end the same way); the fix is the test that opens it.
      const who = (d.owners || []).length ? (d.owners || []).join(', ') : 'le test qui les lance';
      add('corriger la fermeture', `je relance « ${step} » avec une seule consigne : faire fermer par ${who} ce qu’il lance (${clean(leftoverText(d.leftovers || []), 160)}), à la fin de chaque test, même en échec ; vérifier en lançant ce test seul qu’il se termine.`,
        { message: `PROCESSUS RESTÉS OUVERTS (décision prise à la pause, cause : ${d.cause}) — aucun test n’est en échec : ne modifie pas le code testé. Trouve où ${who} lance ${clean(leftoverText(d.leftovers || []), 200)} et ajoute sa fermeture à la fin de chaque test, même en échec (after/afterEach, finally, close(), kill de l’arbre du processus). Vérifie en lançant ce test seul, avec un délai, qu’il se termine sans rien laisser ouvert ; écris la cause et la correction dans l’artefact.` });
      rec = ['corriger la fermeture', 'le processus resté ouvert est la seule cause : tant que le test ne le ferme pas, chaque passage de la suite finit pareil.'];
      break;
    }
    case 'no_failure':
      // No failing test to hand over: the step is told so, never given a passing line as its target.
      add('changer d’approche', `je relance « ${step} » en lui disant qu’aucun test n’est en échec dans la sortie${d.timedOut ? ' (la suite a été arrêtée à son délai)' : ''} : elle lance d’abord elle-même la suite, ${d.timedOut ? 'repère le test qui ne se termine pas (ou ce qui reste ouvert)' : 'établit pourquoi la commande échoue'}, l’écrit dans l’artefact, puis corrige cette cause.`,
        { message: `AUCUN ÉCHEC PRÉCIS (décision prise à la pause, cause : ${d.cause}) — ne cherche pas à « faire passer » un test nommé : aucun ne l’est. Lance la suite toi-même${d.timedOut ? ' (fichier par fichier si besoin, avec un délai) pour trouver le test qui ne se termine pas ou le processus resté ouvert' : ' et lis sa sortie complète pour trouver pourquoi la commande échoue'}, écris cette cause dans l’artefact AVANT de modifier, puis corrige-la.` });
      if (d.timedOut) add('relancer l’étape', `je relance « ${step} » telle quelle : utile seulement si la machine était chargée pendant le passage des tests.`);
      rec = ['changer d’approche', 'la sortie ne nomme aucun test en échec : une correction « à l’aveugle » tournerait en boucle ; il faut d’abord trouver ce qui fait échouer ou bloquer la suite.'];
      break;
    case 'no_change':
      add('changer d’approche', `je relance « ${step} » avec une autre méthode : désigner d’abord dans l’artefact le fichier et la fonction à modifier, d’après l’erreur du test, puis les modifier réellement.`,
        { message: `CHANGER D’APPROCHE : ${d.cause} Écris d’abord dans l’artefact quel fichier et quelle fonction tu vas modifier et pourquoi, puis modifie-les réellement.` });
      rec = ['changer d’approche', 'l’étape n’a rien modifié : lui faire nommer la cible avant d’agir lève le blocage.'];
      break;
    case 'cited_paths':
    case 'criterion_strict': {
      if (d.criterion === 'citedPaths') {
        const els = (d.paths || []).filter(p => p.verdict === 'elsewhere');
        const abs = (d.paths || []).filter(p => p.verdict === 'absent');
        if (els.length || abs.length) {
          add('corriger les références', `je relance « ${step} » avec ${els.length ? `les chemins exacts (${els.map(p => `${p.path} → ${p.where[0]}`).join(', ')})` : 'la consigne'}${abs.length ? `${els.length ? ' et ' : ' : '}de ne plus citer ${abs.map(p => p.path).join(', ')} comme existant (le dire « à créer » s’il doit l’être)` : ''}.`,
            { message: `CORRIGER LES RÉFÉRENCES : ${d.cause} ${els.length ? `Chemins exacts : ${els.map(p => `${p.path} → ${p.where[0]}`).join(' ; ')}. ` : ''}${abs.length ? `Ne cite pas ${abs.map(p => p.path).join(', ')} comme un fichier existant : écris « à créer » s’il doit être créé.` : ''}` });
        }
        if (d.falsePositives || (!abs.length)) {
          add('ajuster le critère', 'pour cette exécution seulement, les chemins de l’orchestrateur, abrégés, d’un autre dossier ou présents ailleurs dans le projet sont SIGNALÉS au lieu d’être refusés (trace dans le journal) ; un chemin inventé du projet reste refusé ; je relance l’étape.',
            { relax: { criterion: 'citedPaths' } });
        }
        rec = !abs.length ? ['ajuster le critère', `aucun des chemins n’est inventé (${d.paths.map(p => p.why).join(' ; ')}) : c’est le critère qui se trompe ici.`]
          : ['corriger les références', `${abs.map(p => p.path).join(', ')} n’existe(nt) pas dans le projet : l’étape doit corriger sa référence.`];
      } else if (d.criterion === 'itemTests') {
        const over = (Number(d.written) || 0) - (Number(d.declared) || 0);
        add('ajuster le critère', `j’accepte les ${d.written} tests pour cet item seulement (noté dans le journal et dans le résultat), je le coche et je passe au suivant.`, { relax: { criterion: 'itemTests' } });
        add('réduire les tests', `je relance l’écriture du test de cet item avec la consigne : garder au plus ${d.declared} test(s) (fusionner ou retirer les autres), puis je recompte.`,
          { message: `RÉDUIRE LES TESTS : ${d.cause} Garde au plus ${d.declared} cas de test pour cet item : fusionne ou retire les autres.` });
        rec = over <= 2 ? ['ajuster le critère', `l’écart est faible (${over} test(s) de plus) : les tests en plus protègent le comportement, les retirer n’apporterait rien.`]
          : ['réduire les tests', `l’écart est grand (${over} tests de plus) : l’item est trop large, il faut le resserrer.`];
      } else if (d.criterion === 'duration') {
        add('prolonger', `${ctx.durationText || '90 min'} de travail de plus pour cette exécution seulement, à partir de là où je me suis arrêté.`, { extend: true });
        rec = ['prolonger', 'rien n’indique un travail trop gros : la limite de durée est ici plus stricte que nécessaire.'];
      }
      break;
    }
    case 'missing_file':
      add('créer le fichier', `je relance « ${step} » avec la consigne explicite de créer \`${d.file}\`${/\.md$/.test(d.file || '') ? ' (le compte rendu exigé, avec ses sections)' : ''}, ou de corriger la référence s’il ne doit pas exister.`,
        { message: `CRÉER LE FICHIER : ${d.cause} Crée \`${d.file}\` (au chemin exact attendu), ou corrige la référence qui le désigne s’il ne doit pas exister.` });
      if (d.repeated) approach(`écrire \`${d.file}\` EN PREMIER, avant tout autre travail de l’étape, puis le compléter.`);
      rec = [d.repeated ? 'changer d’approche' : 'créer le fichier', d.repeated ? 'le fichier manquait déjà au premier essai : il faut l’écrire en premier.' : 'c’est exactement le fichier qui manque.'];
      break;
    case 'missing_sections':
      add('compléter le compte rendu', `je relance « ${step} » avec la consigne : écrire les sections manquantes (${d.sections}) dans ${d.file ? `\`${d.file}\`` : 'le compte rendu'}, sous ces titres exacts.`,
        { message: `COMPLÉTER LE COMPTE RENDU : ${d.cause} Ajoute ces sections, sous ces titres exacts, avec leur contenu.` });
      if (d.repeated) approach(`écrire d’abord le squelette du compte rendu avec TOUS les titres exigés (${d.sections}), puis remplir chaque section.`);
      rec = [d.repeated ? 'changer d’approche' : 'compléter le compte rendu', d.repeated ? 'les sections manquaient déjà : partir du squelette des titres évite de les oublier.' : 'il ne manque que ces sections : les nommer suffit.'];
      break;
    case 'scope_violation':
      add('respecter le périmètre', `je relance « ${step} » (ses modifications refusées ont été annulées) avec la consigne : ne modifier que ce que l’étape a le droit de toucher ; ce qu’il faudrait changer ailleurs (${d.files}) est seulement noté dans le compte rendu.`,
        { message: `RESPECTER LE PÉRIMÈTRE : ${d.cause} Ne modifie pas ces fichiers dans cette étape ; si un changement y est nécessaire, écris-le dans l’artefact pour l’étape suivante.` });
      rec = ['respecter le périmètre', 'le travail était refusé pour ce débordement seul : rester dans le périmètre suffit.'];
      break;
    case 'bad_format':
      add('corriger le format', `je relance « ${step} » avec le motif exact du refus de format, pour qu’elle écrive un compte rendu conforme.`,
        { message: `CORRIGER LE FORMAT : ${d.cause} Écris l’artefact exactement au format demandé (JSON valide seul, sans texte autour, si un JSON est attendu).` });
      rec = ['corriger le format', 'le fond n’est pas en cause : seul le format est refusé.'];
      break;
    case 'no_commit':
      add('refaire le commit', 'je relance la livraison avec la consigne : faire réellement le commit (git add des fichiers du travail, puis git commit) et vérifier qu’il existe.',
        { message: `REFAIRE LE COMMIT : ${d.cause} Fais réellement le commit (git add puis git commit), puis vérifie avec git log qu’il existe.` });
      rec = ['refaire le commit', 'le travail est fait, seul le commit manque.'];
      break;
    case 'delivery_gate':
      add('confier au model', 'je relance Livrer, confiée au model : il lance d’abord la commande de test du projet (celle qui écrit le rapport lu par le hook) sur l’arbre de la release, puis fait le commit unique de livraison.',
        { modelDeliver: true, message: `LIVRAISON REFUSÉE PAR LE HOOK : ${d.cause} Lance la commande de test du projet (testCommand) pour produire le rapport vert sur l’arbre exact de la release, puis fais le commit unique de livraison ; ne contourne jamais le hook (pas de --no-verify).` });
      rec = ['confier au model', 'le travail est fait ; seule la vérification exigée par le hook manque, et refaire la même livraison échouerait à l’identique.'];
      break;
    case 'version_stale':
    case 'code_delivery': {
      const files = (d.stale || []).map(x => `${x.file}${x.line ? `:${x.line}` : ''}`).join(', ');
      add('confier au model', `je relance Livrer en la confiant au model pour cette exécution : il écrit lui-même la version${files ? `, met à jour ${files}` : ''}, le CHANGELOG, l’exigence et le commit, en partant de l’échec exact ; la même vérification (suite verte) s’applique.`,
        { modelDeliver: true, message: `LIVRAISON CONFIÉE AU MODEL : ${d.cause} ${files ? `Mets la nouvelle version dans ${files}, en plus des fichiers de version. ` : 'Lis l’échec exact de la suite et complète ce que la livraison doit mettre à jour (une mention de version, un test qui lit la version…), sans changer le comportement livré. '}Puis fais le commit unique de livraison.` });
      rec = ['confier au model', d.kind === 'version_stale'
        ? `le programme ne sait pas écrire ${files || 'cette mention'} : un model peut le faire, sous la même vérification (pour que le programme le fasse seul ensuite : déclarer l’emplacement dans .orchestrateur/pipeline.json → versionMentions).`
        : 'refaire la même livraison par le programme échouerait à l’identique : un model peut lire l’échec et compléter la livraison, sous la même vérification.'];
      // Red after a delivery: a second, different way of handing the fix to a
      // model, offered when « confier au model » was already tried (anti-loop).
      if (d.kind === 'code_delivery') {
        add('changer d’approche', 'je relance Livrer, confiée au model, avec une autre méthode : lire d’abord le test en échec et le fichier qu’il vérifie (README, CHANGELOG, mention de version, registre), écrire l’écart exact dans le compte rendu, puis corriger ce fichier dans le commit de livraison ; la même vérification (suite verte) s’applique.',
          { modelDeliver: true, message: `CHANGER D’APPROCHE (décision prise à la pause, cause : ${d.cause}) — ne refais pas la même livraison. Lis d’abord le test en échec et le fichier qu’il vérifie, écris dans le compte rendu l’écart exact (valeur attendue contre valeur obtenue), puis corrige ce fichier dans le commit de livraison, sans changer le comportement livré.` });
        if (ctx.modelDelivered) rec = ['changer d’approche', 'la livraison était déjà confiée au model et la suite reste rouge : la refaire de la même façon échouerait encore ; il faut partir du test en échec.'];
      }
      break;
    }
    case 'too_big': {
      const keep = Math.max(0, ctx.keep ?? 0);
      const rest = (d.left || []).slice(keep);
      const names = rest.slice(0, 6).map(t => `« ${clean(String(t).replace(/\(\s*tests?\s*:\s*\d+\s*\)\s*/i, ''), 70)} »`).join(', ');
      add('découper', `${keep ? `je fais les ${keep} premiers tests dans cette exécution, puis je livre` : 'je livre ce qui est déjà fait'} ; les ${rest.length} restants deviennent des demandes séparées, nommées : ${names}${rest.length > 6 ? `, … (+${rest.length - 6})` : ''} (listées dans le résultat, à envoyer ensuite).`,
        { split: { keep } });
      const over = (d.left || []).length - keep;
      if (over <= 3) add('prolonger', `j’accepte les ${(d.left || []).length} tests dans cette exécution seulement (limite agrandie, notée dans le journal).`, { extend: true });
      rec = over <= 3 ? ['prolonger', `la liste ne dépasse que de ${over} test(s) : la découper coûterait plus qu’elle n’apporte.`]
        : ['découper', `il reste ${rest.length} tests : une exécution plus courte par sous-tâche reste vérifiable et livrable.`];
      break;
    }
    case 'review_defects':
      add('corriger les défauts', `un tour de correction ciblé sur ces défauts précis (${(d.defects || []).length || 'les'} défaut(s) cités), puis une nouvelle relecture.`, { extend: true,
        message: `CORRIGER LES DÉFAUTS : ${d.cause}` });
      if (ctx.canAccept) add('accepter', 'vous acceptez ces défauts tels quels : je livre quand même et ils sont notés comme problèmes connus dans le CHANGELOG.');
      rec = ['corriger les défauts', 'les défauts sont nommés et localisés : un tour ciblé les corrige en général.'];
      break;
    case 'env_dependency': {
      const cmd = d.ecosystem === 'python' ? ['pip', 'install', d.package] : ctx.hasLock ? ['npm', 'ci'] : ['npm', 'install'];
      add('réparer', `je lance \`${cmd.join(' ')}\` dans le dossier du projet, puis je reprends l’étape.`, { repair: cmd });
      add('réparé', 'vous avez installé la dépendance vous-même : je reprends l’étape.');
      rec = ['réparer', `la dépendance « ${d.package} » manque : l’installer est la réparation exacte.`];
      break;
    }
    case 'env_port':
      add('réparé', `vous avez libéré le port ${d.port || ''} (arrêt du processus qui l’occupe — je n’arrête jamais un processus moi-même) : je relance les tests et je reprends.`);
      rec = ['réparé', `il faut libérer le port ${d.port || ''} ; l’orchestrateur ne tue jamais un processus qui ne lui appartient pas.`];
      break;
    case 'env_disk':
      add('réparé', 'vous avez libéré de la place sur le disque : je reprends l’étape.');
      rec = ['réparé', 'sans place sur le disque, aucun essai ne peut réussir.'];
      break;
    case 'env_auth':
      add('reconnecté', 'vous avez reconnecté Claude (commande « claude », puis /login) : je relance l’étape aussitôt ; sans réponse, la relance se fait seule dès que la connexion est renouvelée.');
      rec = ['reconnecté', 'seule une nouvelle connexion répare cette cause ; changer de model ou réessayer ne servirait à rien.'];
      break;
    case 'network':
    case 'provider_transient':
    case 'interrupted':
      add('continuer', d.kind === 'interrupted' ? 'je reprends l’exécution à l’étape où elle s’est arrêtée.' : 'je réessaie la même étape, avec le même model, une fois le service revenu.');
      rec = ['continuer', d.kind === 'interrupted' ? 'l’arrêt ne vient pas du travail : la reprise repart là où il s’est arrêté.' : 'la cause est passagère : un nouvel essai suffit en général.'];
      break;
    case 'limit':
      add('continuer', `je reprends quand la limite est levée${d.until ? ` (${d.until})` : ''} — une relance automatique est prévue.`);
      rec = ['continuer', 'la limite est passagère : rien n’est perdu en attendant.'];
      break;
    case 'launch':
      add('continuer', 'je recommence avec le même model, avec les mêmes attentes progressives (la cause peut être passagère).');
      add('tester le model', 'je lance un court test du model et je vous donne son journal complet ; s’il échoue, c’est la preuve que le model est en cause, et vous pourrez alors en changer.');
      rec = ['tester le model', 'le test dira si le model est en cause (alors en changer) ou si la panne est passagère (alors continuer).'];
      break;
    case 'model_unknown':
      rec = ['changer le model', 'le model choisi n’est pas servi : aucun nouvel essai ne le fera exister.'];
      break;
    case 'refusal':
      add('relancer l’étape', 'je relance l’étape dans une session neuve, avec la même consigne (un refus tient parfois à l’historique de la session).', { message: 'NOUVELLE SESSION : la précédente a été refusée par le fournisseur ; reformule sobrement, sans reprendre le contenu refusé.' });
      rec = ['changer le model', 'ce fournisseur refuse ce contenu : un autre model a plus de chances de l’accepter.'];
      break;
    case 'orchestrator':
      add('relancer après correction', 'à répondre une fois l’orchestrateur corrigé (le chef peut le demander à orchestrateur) : je relance l’étape telle quelle ; sans correction, le même refus se reproduirait.');
      rec = ['relancer après correction', 'le défaut est dans l’orchestrateur, pas dans le travail ni le model : seule sa correction débloque l’étape.'];
      break;
    case 'base_red':
      add('réparé', 'vous avez réparé les tests du projet : je les relance et, s’ils passent, je commence le travail.');
      rec = ['abandonner', 'il faut d’abord une base de tests qui passe : envoyez une demande qui répare les tests en échec, puis relancez celle-ci.'];
      break;
    case 'classifier':
      if (d.repair === 'case') add('réparé', 'vous avez affecté un model à la case « routage.classifier » de la page Models : je redemande le choix.');
      else add('relancer l’étape', 'je redemande ce choix au model de la case « routage.classifier » (utile si sa réponse était seulement invalide).');
      rec = [d.repair === 'case' ? 'réparé' : 'relancer l’étape', d.repair === 'case' ? 'sans model affecté, aucun choix ne peut être fait.' : 'une réponse invalide ne se répète pas toujours.'];
      break;
    case 'missing_info':
      add('garder les doutes', 'je supprime seulement les fichiers sûrs, je GARDE les fichiers en doute, puis je range, je vérifie et je livre.');
      add('tout supprimer', 'je supprime aussi les fichiers en doute (une copie de chaque fichier supprimé est gardée), puis je range, je vérifie et je livre.');
      rec = ['garder les doutes', 'rien n’est perdu : un fichier gardé pourra toujours être supprimé plus tard.'];
      break;
    case 'items_blocked':
      add('reprendre les items', 'je reprends les items mis de côté, un à un, avec une allocation de plus chacun, en tenant compte de la raison de chacun ; ceux qui aboutissent sont livrés.', { extend: true });
      if (ctx.canAccept) add('accepter', 'vous acceptez les défauts relevés par la relecture tels quels : je livre quand même, notés comme problèmes connus.');
      add(d.provisional?.length ? KEEP_COMMITS_KEY : 'livrer sans eux', d.provisional?.length
        ? `j’arrête sans toucher à git : les commits provisoires ${provisionalList(d.provisional)} restent dans git, non livrés ; les items mis de côté restent dans leurs correctifs (à redemander séparément).`
        : 'j’arrête ici : les items livrés restent dans leurs commits, les items mis de côté restent dans leurs correctifs (à redemander séparément).');
      rec = (d.aside || []).some(a => a.limit === 'item_tests') ? [d.provisional?.length ? KEEP_COMMITS_KEY : 'livrer sans eux', 'un item qui demande plus de tests que prévu est trop large : mieux vaut le redemander séparément.']
        : ['reprendre les items', 'chaque item mis de côté a une raison précise, donnée à la reprise.'];
      break;
    case 'aside_conflict':
      // Grouped pause (lever asideGroup, 0.139.0): one answer for every stale patch.
      if (ctx.conflicts > 1) add('écarter l’item', `j’écarte ces ${ctx.conflicts} items (leurs modifications restent gardées dans leurs correctifs) puis je passe à la suite (les autres items mis de côté s’il en reste, sinon la fin de l’exécution).`);
      else add('écarter l’item', `j’écarte cet item (ses modifications restent gardées dans son correctif) et je continue avec ${ctx.restoreQueue ? `les ${ctx.restoreQueue} autre(s) item(s) mis de côté` : 'la fin de l’exécution'}.`);
      rec = ['écarter l’item', 'ses modifications ont été dépassées par les items livrés depuis : les réappliquer échouerait toujours.'];
      break;
    case 'authorization':
      add('autoriser', `j’exécute ${(d.operations || []).join(' ; ') || 'ces opérations'}, puis je relis leur effet (postcondition) ; rien d’autre.`, { authorize: true });
      rec = ['autoriser', 'c’est l’action demandée ; seule votre réponse explicite peut l’autoriser (jamais une réponse automatique).'];
      break;
    case 'operation_failed':
      add('relancer l’opération', d.stage === 'precondition'
        ? 'une fois la condition remplie (par vous), je revérifie les conditions et je lance les opérations ; rien n’a été lancé jusqu’ici.'
        : 'une fois la cause corrigée (par vous), je reprends à l’opération en échec ; celles déjà vérifiées ne sont pas relancées.');
      rec = ['relancer l’opération', 'la cause est nommée et rien n’a été fait à l’aveugle : la corriger puis relancer reprend exactement là.'];
      break;
    case 'user_decision':
      // Only a known stopping point has its words; any other: ask again, or stop.
      if (d.point === 'maquette') {
        for (const x of interfaceGateOptions({ rounds: d.rounds, max: d.max ?? undefined, atLimit: d.atLimit })) add(x.key, x.does, x.effect);
        rec = [O[0].key, 'si cette maquette vous convient, les écrans sont réalisés en la suivant ; sinon, « corriger la maquette » suivi de vos remarques. Sans réponse dans le délai de la règle de réponse automatique, le model décide à votre place et le dit.'];
        break;
      }
      if (!['plan', 'relecture'].includes(d.point)) { add('relancer l’étape', `je repose la question de « ${step} ».`); rec = ['relancer l’étape', 'la décision vous revient.']; break; }
      for (const x of gateOptions(d.point, { rounds: d.rounds, max: d.max ?? undefined, atLimit: d.atLimit })) add(x.key, x.does, x.effect);
      rec = [O[0].key, d.point === 'plan'
        ? 'si ce plan vous convient, le montage le suit à la lettre ; sinon, « corriger le plan » suivi de vos remarques.'
        : 'si cette vidéo vous convient, elle est livrée ; sinon, « corriger le montage » suivi de vos remarques.'];
      break;
    case 'structural':
      add('tâche directe', `je ferme cette exécution et je relance la même demande en tâche directe (un tour ordinaire, hors pipeline, en file derrière ce tour), qui a le droit de toucher ${(d.files || []).length ? (d.files || []).slice(0, 4).join(', ') : 'les fichiers nécessaires'} ; le travail déjà fait reste dans le projet, non commité.`, { direct: true });
      rec = ['tâche directe', 'aucun nouvel essai de cette étape ne peut réussir : seul un tour qui a le droit de toucher ces fichiers peut faire ce travail.'];
      break;
    case 'tooling':
      add('changer d’approche', `je relance « ${step} » avec la consigne : placer et nommer le test là où la commande de tests ciblée l’exécute réellement (convention des suites du projet).`,
        { message: `CHANGER D’APPROCHE : ${d.cause} Le test doit être exécuté par la commande de tests ciblée du projet : vérifie son emplacement, son nom et sa déclaration dans la configuration des tests.` });
      add('réparé', 'l’outillage de tests a été réparé (sélection ou lanceur) : je relance l’étape, qui doit alors exécuter les tests attendus.');
      rec = ['réparé', 'la cause est dans la sélection ou le lanceur des tests : tant qu’ils n’exécutent pas ces fichiers, aucun résultat n’est probant.'];
      break;
    case 'git_commit':
      add('refaire le commit', 'vous avez corrigé ce que git refuse (crochet, identité, verrou) : je refais le commit de l’item.');
      rec = ['refaire le commit', 'le travail est relu et prêt : seul le commit a échoué.'];
      break;
    case 'undelivered_work':
      add('livrer ce qui est fait', 'je commite ce travail dans son propre commit, puis je fais la version (même vérification : suite verte, hook de livraison).', { deliverLeftover: true });
      rec = ['livrer ce qui est fait', 'laissé hors de git, ce travail bloquerait la copie principale ; sa livraison repasse par la même vérification qu’une autre.'];
      break;
    default:
      add('relancer l’étape', `je relance « ${step} » en lui donnant le motif exact du refus, pour qu’elle agisse dessus.`, { message: `MOTIF À CORRIGER : ${d.cause}` });
      if (d.repeated) approach('écrire d’abord dans l’artefact ce qui a empêché les essais précédents, puis procéder autrement.');
      rec = [d.repeated ? 'changer d’approche' : 'relancer l’étape', d.repeated ? 'le même refus s’est répété : refaire pareil échouerait encore.' : 'le motif précis est transmis à l’étape.'];
  }
  // « changer le model »: only with a proof that the model is at fault.
  const proof = d.proof || null;
  if (proof) add('changer le model', `choisissez un autre model pour « ${step} » dans la page Models${ctx.slot ? ` (case « ${ctx.slot} »${ctx.model ? `, actuellement ${ctx.model}` : ''})` : ''}, puis répondez « continuer » : je reprends là où je me suis arrêté (preuve : ${clean(proof.text, 140)}).`);
  add('abandonner', abandonText);
  if (!rec || !O.some(o => o.key === rec[0])) rec = [O[0].key, rec?.[1] || 'c’est l’option qui agit sur la cause établie.'];
  return { options: O, recommend: { key: rec[0], why: rec[1] } };
}

/** Rules of the user's request; [] when the menu is valid. */
export function checkMenu(d, menu) {
  const pb = [];
  const keys = (menu?.options || []).map(o => o.key);
  if (!d || !String(d.cause || '').trim()) pb.push('aucune cause énoncée');
  if (keys.includes('continuer') && !d?.transient) pb.push(`« continuer » proposé pour une cause non passagère (${d?.kind})`);
  if (keys.includes('changer le model') && !d?.proof) pb.push('« changer le model » proposé sans preuve que le model est en cause');
  if (!keys.includes('abandonner')) pb.push('« abandonner » absent');
  if (!menu?.recommend?.key || !keys.includes(menu.recommend.key)) pb.push('aucune option recommandée parmi les choix');
  if (!String(menu?.recommend?.why || '').trim()) pb.push('recommandation sans justification');
  for (const o of menu?.options || []) if (!String(o.does || '').trim()) pb.push(`option « ${o.key} » sans description de ce qu’elle fera`);
  for (const k of keys) if (!OPTION_KEYS[k]) pb.push(`mot de menu inconnu : « ${k} »`);
  return pb;
}

/**
 * The menu made valid whatever happens: an option breaking a rule is removed
 * (« continuer » for a lasting cause, « changer le model » without proof),
 * « abandonner » added, the recommendation kept among the options.
 */
export function fixMenu(d, menu) {
  const options = (menu?.options || []).filter(o => OPTION_KEYS[o.key] && String(o.does || '').trim()
    && !(o.key === 'continuer' && !d?.transient) && !(o.key === 'changer le model' && !d?.proof));
  if (!options.some(o => o.key === 'abandonner')) options.push({ key: 'abandonner', does: 'j’arrête ; les modifications déjà faites restent dans le projet, non enregistrées dans git.' });
  let recommend = menu?.recommend;
  if (!recommend?.key || !options.some(o => o.key === recommend.key)) recommend = { key: options[0].key, why: recommend?.why || 'c’est l’option qui agit sur la cause établie.' };
  if (!String(recommend.why || '').trim()) recommend = { ...recommend, why: 'c’est l’option qui agit sur la cause établie.' };
  return { options, recommend };
}

/**
 * Anti-loop (0.140.0): the options already answered on the SAME error of the
 * same step are not offered again (« abandonner » always stays). `fallback`:
 * an option to offer instead when it was not tried yet. → menu + `excluded`.
 */
export function excludeAnswered(menu, answered = [], { fallback = null } = {}) {
  const gone = [...new Set(answered)].filter(k => k && k !== 'abandonner');
  if (!gone.length) return menu;
  const options = (menu?.options || []).filter(o => !gone.includes(o.key));
  if (fallback && !gone.includes(fallback.key) && !options.some(o => o.key === fallback.key)) options.unshift(fallback);
  let recommend = options.some(o => o.key === menu?.recommend?.key) ? menu.recommend : null;
  if (!recommend) {
    const first = options.find(o => o.key !== 'abandonner') || options[0] || { key: 'abandonner' };
    recommend = { key: first.key, why: `${gone.map(k => `« ${k} »`).join(', ')} a déjà été choisi sur cette même erreur sans la résoudre : le reproposer referait la même chose.` };
  }
  return { options, recommend, excluded: gone };
}

/**
 * The question line: answers and recommendation FIRST, then the real cause, then
 * what EACH answer does and why the recommended one (2026-11-22, user: « tu ne me
 * donnes pas les infos suivantes pour te répondre »). The line is read on its own
 * (card, registry, phone): it must be enough to decide.
 */
export function menuQuestion(project, d, menu) {
  const ks = menu.options.map(o => `« ${o.key} »`);
  const list = ks.length > 1 ? `${ks.slice(0, -1).join(', ')} ou ${ks.at(-1)}` : ks[0];
  const effects = menu.options.map(o => `« ${o.key} » : ${clean(o.does, 240).replace(/[.;\s]+$/, '')}`).join(' ; ');
  const why = clean(menu.recommend.why, 240).replace(/[.\s]+$/, '');
  return `${project} en pause — répondez ${list} (je recommande « ${menu.recommend.key} ») : ${clean(d.cause, 400)} Effet de chaque réponse — ${effects}.${why ? ` Pourquoi « ${menu.recommend.key} » : ${why}.` : ''}`;
}

/** Markdown block of the pause message (cause, choices, recommendation). */
export function menuBlock(d, menu) {
  const src = d.source === 'model' ? ` _(cause établie par le model ${d.model || ''} de la case « routage.classifier », le code n’ayant rien trouvé)_` : '';
  return {
    cause: `**Cause** : ${d.cause}${src}`,
    choices: ['**Vos choix** (répondez simplement par le mot entre guillemets) :', ...menu.options.map(o => `- « **${o.key}** » : ${o.does}`)].join('\n'),
    recommend: `**Je recommande « ${menu.recommend.key} »** : ${menu.recommend.why}`,
  };
}

/**
 * The model, only when the code found nothing (kind 'unknown'): ONE short
 * choice among the cause kinds, by the model of the case routage.classifier.
 * `choose` = chooseOption of pipeline-classify.mjs (injected for tests).
 */
export async function diagnoseWithModel(d, input, { choose, root, logsDir, project }) {
  if (d.kind !== 'unknown' || typeof choose !== 'function') return d;
  const kinds = Object.entries(CAUSE_KINDS).filter(([k]) => !['unknown', 'repeated', 'user_decision', 'structural'].includes(k));
  const facts = [
    `Pause « ${input.limit || '?'} » à l’étape « ${input.step?.label || input.step?.id || '?'} ».`,
    `Motif enregistré : ${clean(input.why, 1500)}`,
    input.testOutput ? `Fin de la sortie des tests :\n${String(input.testOutput).slice(-1500)}` : '',
    Array.isArray(input.changed) ? `Fichiers modifiés au dernier essai : ${input.changed.slice(0, 20).join(', ') || 'aucun'}` : '',
  ].filter(Boolean).join('\n');
  let r;
  try {
    r = await choose({ root, logsDir, project, request: facts, question: 'Quelle est la cause la plus probable de cette pause d’un pipeline ? Une seule cause.',
      options: kinds.map(([id, what]) => ({ id, what })), timeoutMs: 60_000 });
  } catch (e) { r = { ok: false, why: e.message }; }
  if (!r?.ok) return { ...d, modelTried: { ok: false, why: clean(r?.why, 200) } };
  const k = r.id;
  return { ...d, kind: k, transient: TRANSIENT_KINDS.includes(k), source: 'model', model: r.model || null,
    cause: `${cap(CAUSE_KINDS[k])}${r.raison ? ` : ${clean(r.raison, 240)}` : ''}.`, evidence: [...d.evidence, { source: 'model', text: clean(r.raison, 240) }] };
}
