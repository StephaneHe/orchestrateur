#!/usr/bin/env node
// ============================================================================
// scripts/_test_pending_notices.mjs — an end notice for a busy musician goes to
// its next turn, never to a queued turn of its own (2026-11-27)
// ============================================================================
// Defect found by the chef (direct task of 2026-11-28, verbatim): « L'avis de fin
// destiné au musicien est mis EN FILE derrière ses tâches quand il est occupé (avis
// périmés trouvés en file) : il doit aller au tour en cours ou à la tâche qui l'a
// lancé, jamais en file s'il est déjà traité. »
//
// Protected (permanent requirement test):
//   1. scripts/pending-notices.mjs: one file per notice, idempotent, a take claims
//      each notice once (two takes never give the same notice twice);
//   2. the REAL dispatch.mjs (fake claude): the next ordinary turn of the main
//      session receives the waiting notice at the end of its prompt and takes it;
//      a wake `--pending-notices-only` with nothing left (already handled) runs no
//      turn; the same wake while a turn is in progress runs nothing and leaves the
//      notice for the next turn — never a queue entry, never a wait;
//   3. the wake argv (register of background processes, verify-job) never carries
//      --queue-if-busy: same session, lane 0, --pending-notices-only;
//   4. the server: the notice is recorded first, a wake is started only while the
//      main session is free, and the sweep wakes a musician that becomes free.
//
//   node scripts/_test_pending_notices.mjs
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath } from 'node:url';
import * as PN from './pending-notices.mjs';
import * as BG from './bg-processes.mjs';
import * as V from './verify-job.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
let passed = 0, failed = 0;
const ok = (c, m, d) => { if (c) { passed++; console.log(`  ✓ ${m}`); } else { failed++; console.log(`  ✗ ${m}${d ? `\n      ${String(d).slice(0, 900)}` : ''}`); } };
const section = (t) => console.log(`\n── ${t}`);

const D = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-pending-notices-'));
const LOGS = path.join(D, 'logs');
const children = [];
try {
  section('1. le module des avis en attente');
  fs.mkdirSync(LOGS, { recursive: true });
  ok(PN.addNotice(LOGS, 'M', { id: 'b-1', text: 'avis un', at: '2026-11-27T10:00:00Z' }) && PN.addNotice(LOGS, 'M', { id: 'b-1', text: 'doublon', at: '2026-11-27T10:00:01Z' }), 'avis inscrit ; le même identifiant une seconde fois ne fait pas de doublon');
  PN.addNotice(LOGS, 'M', { id: 'b-0', text: 'avis zéro', at: '2026-11-27T09:00:00Z' });
  ok(PN.listNotices(LOGS, 'M').map(n => n.id).join() === 'b-0,b-1' && PN.listNotices(LOGS, 'M')[1].text === 'avis un', 'les plus anciens d’abord, texte d’origine gardé');
  ok(!PN.addNotice(LOGS, '../x', { id: 'b-2', text: 't' }) && !PN.addNotice(LOGS, 'M', { id: '../b', text: 't' }), 'nom de projet ou identifiant invalide : refusé');
  ok(PN.projectsWithNotices(LOGS).join() === 'M', 'projets qui ont des avis en attente');
  const a = PN.takeNotices(LOGS, 'M'), b = PN.takeNotices(LOGS, 'M');
  ok(a.length === 2 && b.length === 0 && !PN.listNotices(LOGS, 'M').length, 'pris une seule fois : un second tour ne reçoit rien');
  ok(/AVIS DE FIN REÇUS/.test(PN.noticesBlock(a)) && /avis zéro/.test(PN.noticesBlock(a)) && PN.noticesBlock([]) === '', 'bloc ajouté au tour : les avis, rien sans avis');

  section('2. le vrai dispatch.mjs (faux claude)');
  const P = path.join(D, 'proj');
  fs.mkdirSync(P);
  fs.writeFileSync(path.join(D, 'config.json'), JSON.stringify({
    conductor: 'chef', defaults: { model: 'claude-opus-5-5', allowedTools: 'Read', provider: 'claude' },
    projects: [{ name: 'chef', path: P }, { name: 'M', path: P }],
  }));
  const STUB = path.join(D, 'claude-stub.mjs');
  fs.writeFileSync(STUB, `
import fs from 'node:fs';
fs.appendFileSync(process.env.STUB_ARGS, JSON.stringify(process.argv.slice(2)) + '\\n');
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
out({ type: 'system', subtype: 'init', session_id: 'sid-n', model: 'claude-opus-5-5' });
out({ type: 'assistant', message: { model: 'claude-opus-5-5', content: [{ type: 'text', text: 'C’est fait, j’ai bien lu l’avis reçu.' }] }, session_id: 'sid-n' });
out({ type: 'result', subtype: 'success', is_error: false, num_turns: 1, duration_api_ms: 5, result: 'C’est fait, j’ai bien lu l’avis reçu.', session_id: 'sid-n' });
`);
  const argsFile = path.join(D, 'args.ndjson');
  const spawned = () => { try { return fs.readFileSync(argsFile, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch { return []; } };
  const env = { ...process.env, DISPATCH_ROOT_FOR_TESTS: D, CLAUDE_BIN: STUB, STUB_ARGS: argsFile, ORCH_NOTIFY_URL: 'http://127.0.0.1:1/' };
  delete env.ANTHROPIC_API_KEY;
  for (const k of Object.keys(env)) if (/^(DISPATCH_|ORCH_TURN|ORCH_STEP|ORCH_OBS)/.test(k) && k !== 'DISPATCH_ROOT_FOR_TESTS') delete env[k];
  const dispatch = (...a) => spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'dispatch.mjs'), 'M', ...a], { env, encoding: 'utf8', timeout: 90_000 });
  const logOf = () => { try { return fs.readFileSync(path.join(LOGS, 'M.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return {}; } }); } catch { return []; } };

  // A notice arrived while M was busy: its next ordinary turn receives it.
  PN.addNotice(LOGS, 'M', { id: 'b-20261127T072114-ff6be5', text: '[FIN DE PROCESSUS b-20261127T072114-ff6be5] M — vérification détachée\nIssue : réussi.', source: 'verification' });
  const t1 = dispatch('Ajoute le mode sombre', '--no-queue-if-busy');
  const got1 = spawned().at(-1) || [];
  const prompt1 = got1.find(x => x.startsWith('Ajoute le mode sombre')) || '';
  ok(t1.status === 0 && /AVIS DE FIN REÇUS/.test(prompt1) && /FIN DE PROCESSUS b-20261127T072114-ff6be5/.test(prompt1), 'le tour suivant de la session principale reçoit l’avis à la fin de son texte', `${t1.stderr}`.slice(-600));
  ok(!PN.listNotices(LOGS, 'M').length, 'l’avis est pris par ce tour (plus en attente)');
  ok((logOf().find(e => e.type === 'user_prompt' && /Ajoute le mode sombre/.test(e.text || ''))?.text || '').includes('FIN DE PROCESSUS'), 'le fil montre l’avis reçu avec la demande');

  // The server's wake when nothing is left (another turn already handled it): no turn.
  const before = spawned().length;
  const w = BG.musicianWakeArgs({ id: 'b-x', project: 'M', wakeSource: 'verification', callback: null }, null, { dispatchPath: path.join(ROOT, 'scripts', 'dispatch.mjs') });
  const t2 = spawnSync(process.execPath, w, { env, encoding: 'utf8', timeout: 90_000 });
  ok(t2.status === 0 && spawned().length === before && /aucun avis de fin en attente/.test(t2.stdout), 'réveil sans avis restant (déjà traité) : aucun tour lancé', `${t2.stdout}${t2.stderr}`.slice(-600));

  // The same wake while a turn is in progress: nothing runs, nothing waits, the notice stays.
  const keeper = spawn(process.execPath, ['-e', 'setInterval(()=>{},1e6)'], { stdio: 'ignore', windowsHide: true });
  children.push(keeper);
  fs.writeFileSync(path.join(LOGS, 'M.turnlock'), JSON.stringify({ pid: keeper.pid, turn: 't-en-cours' }));
  PN.addNotice(LOGS, 'M', { id: 'b-busy', text: 'avis pendant un tour', source: 'verification' });
  const t0 = Date.now();
  const t3 = spawnSync(process.execPath, w, { env, encoding: 'utf8', timeout: 90_000 });
  ok(t3.status === 0 && Date.now() - t0 < 30_000 && spawned().length === before && /jamais en file/.test(t3.stdout), 'réveil pendant un tour en cours : aucun tour, aucune attente, aucune mise en file', `${t3.stdout}${t3.stderr}`.slice(-600));
  ok(PN.listNotices(LOGS, 'M').map(n => n.id).join() === 'b-busy', 'l’avis attend le prochain tour');
  keeper.kill(); fs.rmSync(path.join(LOGS, 'M.turnlock'), { force: true });
  const t4 = spawnSync(process.execPath, w, { env, encoding: 'utf8', timeout: 90_000 });
  const p4 = (spawned().at(-1) || []).find(x => x.startsWith(BG.NOTICE_WAKE_TEXT)) || '';
  ok(t4.status === 0 && /avis pendant un tour/.test(p4) && !PN.listNotices(LOGS, 'M').length, 'musicien libre : le réveil lance le tour, qui reçoit l’avis', `${t4.stdout}${t4.stderr}`.slice(-600));

  section('3. arguments du réveil : jamais en file');
  for (const [who, args] of [['registre des processus de fond', BG.musicianWakeArgs({ id: 'b-1', project: 'M', wakeSource: 'verification', callback: 'chef' }, null, { dispatchPath: 'd.mjs', enforced: true })],
    ['verify-job', V.wakeArgs({ id: 'v-1', project: 'M', callback: 'chef' }, { dispatchPath: 'd.mjs', enforced: true })]]) {
    ok(!args.includes('--queue-if-busy') && args.includes('--pending-notices-only') && args.includes('--resume-session') && args.join(' ').includes('--lane 0') && args.join(' ').includes('--callback chef') && args.includes('--hors-pipeline'), `${who} : même session, couloir 0, avis pris au départ, rappel gardé, jamais --queue-if-busy`);
  }

  section('4. le serveur');
  const srv = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  const fn = (name) => { const i = srv.indexOf(`function ${name}(`); return i === -1 ? '' : srv.slice(i, srv.indexOf('\nfunction ', i + 10)); };
  ok(/PendingNotices\.addNotice\(LOGS_DIR, e\.project/.test(fn('wakeMusicianForNotice')) && /startNoticeWake\(e\.project, e\)/.test(fn('wakeMusicianForNotice')), 'avis inscrit d’abord, réveil tenté ensuite');
  ok(/!mainSessionFree\(name\)/.test(fn('startNoticeWake')) && /room\.cap\.free\.includes\(0\)/.test(fn('mainSessionFree')), 'réveil seulement quand la session principale (couloir 0) est libre');
  ok(/v\?\.noticeProjects/.test(srv) && /noticeProjects: projectsWithNotices/.test(fs.readFileSync(path.join(HERE, 'sweep-worker.mjs'), 'utf8')), 'le balayage réveille un musicien redevenu libre (lecture dans le travailleur)');
  ok(!/--queue-if-busy/.test(fn('startNoticeWake')), 'le serveur ne met jamais un avis en file');
} finally {
  for (const c of children) { try { c.kill(); } catch { /* gone */ } }
  fs.rmSync(D, { recursive: true, force: true });
}

console.log(`\n${passed} OK, ${failed} KO`);
process.exit(failed ? 1 : 0);
