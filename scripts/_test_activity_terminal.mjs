#!/usr/bin/env node
// ============================================================================
// scripts/_test_activity_terminal.mjs — what descends from the user's Windows
// Terminal stays shown
// ============================================================================
// User request (2026-12-16, verbatim): « Quelle correction ? Je veux voir tout
// ce qui tourne ». The activity list hides nothing; only filing and labels change.
//
// Protected (permanent requirement test): every process listed by 0.252.2 stays
// listed, even when it descends from the user's own terminal:
//   1. a long program started from a shell of that terminal, in a project folder,
//      is listed with its command line and duration, besides the shell;
//   2. an undeclared server listening on a port, started the same way, stays in
//      that project's services with port and duration;
//   3. what a musician's turn left behind stays « processus non inscrit » under
//      that musician, even when the turn descends from the terminal;
//   4. a visible window opened by a musician's turn stays that musician's.
//   5. a shell of the terminal that got the pid of an old turn is not that turn:
//      what it runs stays listed, never under the musician;
//   6. a shell listed as the user's hides neither a long program nor a turn's
//      leftover running under it;
//   7. a shell never becomes a service for a port of what runs under it: the
//      server is listed once in its project, with or without a turn; a server
//      the terminal runs directly and that listens itself stays a service;
//   8. what runs under a declared service is that service, listed once;
//   9. a service declared by its port only stays declared when started there;
//  10. a declared service started by another declared service is listed too;
//  11. what only cites a service's script, under a shell of the terminal, is listed:
//      the user's, or the musician's when a turn running there left it;
//  12. a program listed as the user's stays listed once its tab is closed, and
//      after a restart of the server;
//  13. a port-only declared service behind a launcher is listed once; a launcher
//      listening on its own port is listed too, with that port;
//  14. another project's server under a declared service stays listed.
//
//   node scripts/_test_activity_terminal.mjs
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import './no-window.cjs'; // no console window for child processes
import { collectActivity, createProcessWatch } from './live-activity.mjs';

let failed = 0, passed = 0;
const ok = (cond, label, detail) => {
  if (cond) { passed++; console.log(`  ✓ ${label}`); }
  else { failed++; console.log(`  ✗ ${label}${detail !== undefined ? `\n      ${String(JSON.stringify(detail)).slice(0, 600)}` : ''}`); }
};

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'activity-terminal-'));
const dirOf = (n) => path.join(TMP, 'dev', n);
const projects = ['chef', 'psyAI', 'vuBox'].map(n => ({ name: n, path: dirOf(n) }));
const root = path.join(TMP, 'root');
fs.mkdirSync(path.join(root, 'logs'), { recursive: true });

const H = 3600_000;
const now = Date.parse('2026-12-16T14:00:00.000Z');
const ago = (ms) => new Date(now - ms).toISOString();
const proc = (pid, ppid, ageMs, name, cmd) => ({ pid, ppid, created: ago(ageMs), name, cmd });

// The user's terminal and one shell in it, common to every scenario.
const terminal = [
  proc(100, 4, 200 * H, 'explorer.exe', 'C:\\WINDOWS\\Explorer.EXE'),
  proc(200, 100, 80 * H, 'WindowsTerminal.exe', 'WindowsTerminal.exe'),
  proc(300, 200, 79 * H, 'powershell.exe', 'powershell.exe'),
];
const show = (found) => collectActivity(root, { config: { projects }, unregistered: found, now, alive: () => false });
const turnOf = (project, pid, ageMs, endedAgo = null) => ({ project, pid, startedAt: ago(ageMs), endedAt: endedAgo == null ? null : ago(endedAgo) });

try {
  console.log('\n── 1 et 2. Lancé depuis une invite du terminal, dans le dossier d’un projet');
  {
    const jobCmd = `node ${path.join(dirOf('psyAI'), 'long-job.mjs')}`;
    const srvCmd = `node ${path.join(dirOf('vuBox'), 'preview-server.mjs')}`;
    // Both were started during a turn of their project: 0.252.2 listed them.
    const turns = [turnOf('psyAI', 9001, 12 * H, 9 * H), turnOf('vuBox', 9002, 8 * H, 6 * H)];
    const processes = [...terminal,
      proc(310, 300, 10 * H, 'node.exe', jobCmd),
      proc(320, 300, 7 * H, 'node.exe', srvCmd)];
    const w = createProcessWatch({ projects });
    const a = show(w.observe({ processes, turns, listening: new Map([[320, [4321]]]), now }));
    const job = a.items.find(i => i.pid === 310);
    ok(!!job && job.label.includes('long-job.mjs') && job.sinceMs === 10 * H, '1. le programme long est affiché avec sa commande et sa durée', a.items);
    ok(a.items.some(i => i.pid === 300 && i.kind === 'user-terminal'), '1. l’invite de commandes reste affichée comme terminal de l’utilisateur', a.items);
    const svc = a.services.find(s => s.pid === 320);
    ok(svc?.project === 'vuBox' && svc.port === 4321 && svc.sinceMs === 7 * H && svc.state === 'running',
      '2. le serveur non déclaré est dans les services de vuBox, avec port et durée', { services: a.services, items: a.items });
  }

  console.log('\n── 3. Resté après un tour qui descend du terminal');
  {
    const turnProc = proc(400, 300, 5 * H, 'node.exe', 'node dispatch.mjs chef');
    // Names no project folder: only its parent tells whose it is.
    const left = proc(401, 400, 4 * H, 'python.exe', 'python watch.py');
    const w = createProcessWatch({ projects });
    w.observe({ processes: [...terminal, turnProc, left], turns: [turnOf('chef', 400, 5 * H)], now: now - 3 * H });
    const a = show(w.observe({ processes: [...terminal, left], turns: [turnOf('chef', 400, 5 * H, 3 * H)], now }));
    const it = a.items.find(i => i.pid === 401);
    ok(it?.kind === 'unregistered' && it.project === 'chef' && /processus non inscrit/.test(it.label) && it.sinceMs === 4 * H,
      '3. le reste du tour est un processus non inscrit sous chef', a.items);
  }

  console.log('\n── 4. Fenêtre visible ouverte par un tour qui descend du terminal');
  {
    const turnProc = proc(500, 300, 2 * H, 'node.exe', 'node dispatch.mjs chef');
    const win = proc(501, 500, 1 * H, 'cmd.exe', 'cmd.exe /k run-chain.cmd');
    const w = createProcessWatch({ projects });
    const a = show(w.observe({ processes: [...terminal, turnProc, win], turns: [turnOf('chef', 500, 2 * H)], windows: [{ pid: 501, title: 'chain' }], now }));
    const it = a.items.find(i => i.pid === 501);
    ok(it?.kind === 'window' && it.project === 'chef', '4. la fenêtre reste celle de chef', a.items);
    ok(a.windows.some(x => x.pid === 501 && x.project === 'chef'), '4. la liste des fenêtres la range sous chef', a.windows);
  }
  console.log('\n── 5. Invite du terminal portant le numéro d’un ancien tour');
  {
    const child = proc(310, 300, 60 * H, 'python.exe', 'python watch.py');
    const old = [turnOf('chef', 300, 100 * H)];
    const w = createProcessWatch({ projects });
    w.observe({ processes: [...terminal, child], turns: old, now: now - H });
    const a = show(w.observe({ processes: [...terminal, child], turns: old, now }));
    ok(a.items.some(i => i.pid === 310 && i.kind === 'user-terminal') && !a.items.some(i => i.project === 'chef'),
      '5. le programme reste affiché, chez l’utilisateur et jamais sous chef', a.items);
    const w2 = createProcessWatch({ projects });
    const b = show(w2.observe({ processes: [...terminal, child], turns: old, windows: [{ pid: 310, title: 'watch' }], now }));
    ok(b.items.some(i => i.pid === 310 && i.kind === 'user-terminal') && b.windows.every(x => !x.project), '5. sa fenêtre reste à l’utilisateur', b.items);
  }

  console.log('\n── 6. Une invite rangée chez l’utilisateur ne masque rien');
  {
    const shell = proc(330, 200, 11 * H, 'cmd.exe', `cmd /k cd /d ${dirOf('psyAI')}`);
    const job = proc(340, 330, 10 * H, 'node.exe', `node ${path.join(dirOf('psyAI'), 'job.mjs')}`);
    const turnProc = proc(400, 330, 5 * H, 'node.exe', 'node dispatch.mjs chef');
    const left = proc(401, 400, 4 * H, 'python.exe', 'python watch.py');
    const psy = turnOf('psyAI', 9001, 12 * H, 9 * H);
    const table = [...terminal, shell, job, turnProc, left];
    const w = createProcessWatch({ projects });
    w.observe({ processes: table, turns: [psy, turnOf('chef', 400, 5 * H)], now: now - 3 * H });
    const a = show(w.observe({ processes: table, turns: [psy, turnOf('chef', 400, 5 * H, 3 * H)], now }));
    ok(a.items.some(i => i.pid === 330 && i.kind === 'user-terminal'), '6. l’invite reste affichée', a.items);
    ok(a.items.some(i => i.pid === 340 && i.label.includes('job.mjs')), '6. le programme long sous l’invite est affiché', a.items);
    ok(a.items.some(i => (i.pid === 400 || i.pid === 401) && i.project === 'chef'), '6. le reste du tour de chef est affiché sous chef', a.items);
  }

  console.log('\n── 7. Un serveur sous une invite ouverte sur un projet');
  {
    const shell = proc(330, 200, 11 * H, 'cmd.exe', `cmd /k cd /d ${dirOf('psyAI')}`);
    for (const [label, cmd] of [['chemin complet', `node ${path.join(dirOf('psyAI'), 'preview.mjs')}`], ['chemin relatif', 'node preview.mjs']]) {
      for (const [when, turns] of [['pendant un tour', [turnOf('psyAI', 9001, 12 * H, 9 * H)]], ['sans tour', []]]) {
        const srv = proc(340, 330, 10 * H, 'node.exe', cmd);
        const w = createProcessWatch({ projects });
        const a = show(w.observe({ processes: [...terminal, shell, srv], turns, listening: new Map([[340, [4321]]]), now }));
        ok(a.items.some(i => i.pid === 330 && i.kind === 'user-terminal') && !a.services.some(s => s.pid === 330),
          `7. l’invite reste un terminal de l’utilisateur (${label}, ${when})`, { services: a.services, items: a.items });
        const mine = a.services.filter(s => s.port === 4321);
        ok(mine.length === 1 && mine[0].pid === 340 && mine[0].project === 'psyAI' && mine[0].sinceMs === 10 * H,
          `7. le serveur est listé une seule fois dans les services de psyAI (${label}, ${when})`, a.services);
      }
    }
    const direct = proc(350, 200, 10 * H, 'node.exe', `node ${path.join(dirOf('vuBox'), 'preview-server.mjs')}`);
    const w = createProcessWatch({ projects });
    const a = show(w.observe({ processes: [...terminal, direct], turns: [], listening: new Map([[350, [4400]]]), now }));
    ok(a.services.some(s => s.pid === 350 && s.project === 'vuBox' && s.port === 4400),
      '7. un serveur lancé directement par le terminal reste un service du projet', a.services);
  }

  console.log('\n── 8. Un service déclaré dont un processus enfant écoute le port');
  {
    const shell = proc(300, 200, 79 * H, 'powershell.exe', 'powershell.exe');
    const top = proc(340, 300, 60 * H, 'node.exe', `node ${path.join(dirOf('psyAI'), 'scripts', 'psyai-service.mjs')}`);
    const declared = { psyAI: [{ name: 'psyai', process: 'scripts/psyai-service.mjs', port: 4321 }] };
    const full = `node ${path.join(dirOf('psyAI'), 'server.js')}`;
    for (const [label, cmd, age, turns] of [['commande relative', 'node server.js', 60 * H, []], ['chemin complet', full, 60 * H, []],
      ['redémarré pendant un tour', full, 10 * H, [turnOf('psyAI', 9001, 12 * H, 9 * H)]]]) {
      const child = proc(341, 340, age, 'node.exe', cmd);
      const w = createProcessWatch({ projects });
      const a = show(w.observe({ processes: [...terminal.slice(0, 2), shell, top, child], turns, declared, listening: new Map([[341, [4321]]]), now }));
      ok(a.services.length === 1 && a.services[0].pid === 340 && a.services[0].name === 'psyai' && a.services[0].project === 'psyAI'
        && !a.items.some(i => i.pid === 341), `8. un seul service « psyai » (${label})`, { services: a.services, items: a.items });
    }
  }

  console.log('\n── 9. Un service déclaré par son seul port');
  {
    const declared = { psyAI: [{ name: 'psyai', process: null, port: 4321 }] };
    for (const [where, ppid] of [['sous une invite', 300], ['lancé par le terminal', 200]]) {
      for (const [when, turns] of [['sans tour', []], ['pendant un tour', [turnOf('psyAI', 9001, 12 * H, 9 * H)]]]) {
        const srv = proc(341, ppid, 10 * H, 'node.exe', `node ${path.join(dirOf('psyAI'), 'server.js')}`);
        const w = createProcessWatch({ projects });
        const a = show(w.observe({ processes: [...terminal, srv], turns, declared, listening: new Map([[341, [4321]]]), now }));
        ok(a.services.length === 1 && a.services[0].pid === 341 && a.services[0].name === 'psyai' && a.services[0].project === 'psyAI',
          `9. « psyai » reste déclaré (${where}, ${when})`, a.services);
      }
    }
  }

  console.log('\n── 10. Un service déclaré lancé par un autre service déclaré');
  {
    const declared = { psyAI: [{ name: 'psyai', process: 'scripts/psyai-service.mjs', port: 4321 }, { name: 'psyai-api', process: 'scripts/psyai-api.mjs', port: 4322 }] };
    const top = proc(340, 300, 60 * H, 'node.exe', `node ${path.join(dirOf('psyAI'), 'scripts', 'psyai-service.mjs')}`);
    const api = proc(341, 340, 60 * H, 'node.exe', `node ${path.join(dirOf('psyAI'), 'scripts', 'psyai-api.mjs')}`);
    const w = createProcessWatch({ projects });
    const a = show(w.observe({ processes: [...terminal, top, api], turns: [], declared, listening: new Map([[341, [4322]]]), now }));
    ok(a.services.map(s => `${s.name}:${s.pid}:${s.state}`).sort().join() === 'psyai-api:341:running,psyai:340:running', '10. les deux services sont listés, une fois chacun', a.services);
    // A worker running the same script in a visible window's tree is the same service, not a second one.
    const worker = proc(342, 340, 60 * H, 'node.exe', top.cmd);
    const w2 = createProcessWatch({ projects });
    const b = show(w2.observe({ processes: [...terminal, top, worker], turns: [], declared, windows: [{ pid: 340, title: 'psyai' }], listening: new Map([[342, [4321]]]), now }));
    ok(b.services.filter(s => s.name === 'psyai').length === 1, '10. un processus enfant du même service ne le double pas', b.services);
  }

  console.log('\n── 11. Citer le script d’un service, sous une invite du terminal');
  {
    const script = path.join(dirOf('vuBox'), 'vubox-web.js');
    const declared = { vuBox: [{ name: 'vubox-server', process: script, port: 3001 }] };
    const cite = `bash -c "tail -f ${script}"`;
    const mine = proc(360, 300, 10 * H, 'bash.exe', cite);
    const w = createProcessWatch({ projects });
    const a = show(w.observe({ processes: [...terminal, mine], turns: [], declared, now }));
    ok(a.items.some(i => i.pid === 360 && i.kind === 'user-terminal') && a.items.some(i => i.pid === 300) && a.services.every(s => s.state === 'stopped'),
      '11. le programme lancé par l’utilisateur est affiché, à côté de l’invite', { items: a.items, services: a.services });
    const turnProc = proc(400, 300, 5 * H, 'node.exe', 'node dispatch.mjs chef');
    const left = proc(401, 400, 4 * H, 'bash.exe', cite);
    const w2 = createProcessWatch({ projects });
    w2.observe({ processes: [...terminal, turnProc, left], turns: [turnOf('chef', 400, 5 * H)], declared, now: now - 3 * H });
    const b = show(w2.observe({ processes: [...terminal, left], turns: [turnOf('chef', 400, 5 * H, 3 * H)], declared, now }));
    ok(b.items.filter(i => i.pid === 401).map(i => `${i.kind}:${i.project}`).join() === 'unregistered:chef', '11. le reste d’un tour est affiché une fois, sous chef', b.items);
  }

  console.log('\n── 12. L’onglet du terminal est fermé, le programme tourne toujours');
  {
    const old = [turnOf('chef', 300, 100 * H)]; // the prompt got the pid of an old turn
    const shell = proc(300, 200, 20 * H, 'powershell.exe', 'powershell.exe');
    const job = proc(310, 300, 15 * H, 'python.exe', 'python watch.py');
    const w = createProcessWatch({ projects });
    w.observe({ processes: [...terminal.slice(0, 2), shell, job], turns: old, now: now - H });
    const saved = JSON.parse(JSON.stringify(w.state()));
    const closed = { processes: [...terminal.slice(0, 2), job], turns: [], now };
    const isUsers = (a) => a.items.some(i => i.pid === 310 && i.kind === 'user-terminal' && !i.project);
    const a = show(w.observe(closed));
    ok(isUsers(a), '12. le programme reste affiché, chez l’utilisateur', a.items);
    const again = createProcessWatch({ projects });
    again.restore(saved);
    const b = show(again.observe(closed));
    ok(isUsers(b), '12. il le reste après un redémarrage du serveur', b.items);
    // Under that program of the user, a chef turn left a process: both stay, each under its owner.
    const run = proc(310, 300, 15 * H, 'cmd.exe', 'cmd /c run.cmd');
    const turnProc = proc(320, 310, 5 * H, 'node.exe', 'node dispatch.mjs chef');
    const left = proc(330, 320, 4 * H, 'python.exe', 'python train.py');
    const w3 = createProcessWatch({ projects });
    w3.observe({ processes: [...terminal.slice(0, 2), shell, run, turnProc, left], turns: [...old, turnOf('chef', 320, 5 * H)], now: now - 3 * H });
    const d = show(w3.observe({ processes: [...terminal.slice(0, 2), run, turnProc, left], turns: [turnOf('chef', 320, 5 * H, 3 * H)], now }));
    ok(d.items.some(i => i.pid === 310 && i.kind === 'user-terminal') && d.items.some(i => i.pid === 330 && i.project === 'chef'),
      '12. le reste d’un tour sous ce programme reste affiché sous chef', d.items);
  }

  console.log('\n── 13. Un service déclaré par son seul port, derrière un lanceur');
  {
    const declared = { psyAI: [{ name: 'psyai', process: null, port: 4321 }] };
    const server = `node ${path.join(dirOf('psyAI'), 'server.js')}`;
    const launcher = proc(340, 300, 10 * H, 'cmd.exe', `cmd /c "${server}"`);
    const child = proc(341, 340, 10 * H, 'node.exe', server);
    for (const [when, turns] of [['sans tour', []], ['pendant un tour', [turnOf('psyAI', 9001, 12 * H, 9 * H)]]]) {
      const w = createProcessWatch({ projects });
      const a = show(w.observe({ processes: [...terminal, launcher, child], turns, declared, listening: new Map([[341, [4321]]]), now }));
      ok(a.services.length === 1 && a.services[0].name === 'psyai' && a.services[0].declared && a.services[0].state === 'running' && !a.items.some(i => [340, 341].includes(i.pid)),
        `13. un seul service « psyai » (${when})`, { services: a.services, items: a.items });
      const w2 = createProcessWatch({ projects });
      const b = show(w2.observe({ processes: [...terminal, launcher, child], turns, declared, listening: new Map([[340, [4399]], [341, [4321]]]), now }));
      ok(b.services.map(s => `${s.pid}:${s.port}:${s.declared}`).sort().join() === '340:4399:false,341:4321:true',
        `13. un lanceur qui écoute son propre port est affiché avec ce port (${when})`, b.services);
    }
    // A launcher of several servers is none of them.
    const all = proc(340, 300, 10 * H, 'node.exe', 'node dev-all.js');
    const web = proc(342, 340, 10 * H, 'node.exe', `node ${path.join(dirOf('vuBox'), 'web.mjs')}`);
    const w = createProcessWatch({ projects });
    const a = show(w.observe({ processes: [...terminal, all, child, web], turns: [turnOf('chef', 300, 100 * H)], declared, listening: new Map([[341, [4321]], [342, [5000]]]), now }));
    ok(a.services.map(s => `${s.project}:${s.pid}:${s.port}`).sort().join() === 'psyAI:341:4321,vuBox:342:5000', '13. un lanceur de plusieurs serveurs ne prend le nom d’aucun', a.services);
  }

  console.log('\n── 14. Le serveur d’un autre projet sous un service déclaré');
  {
    const declared = { psyAI: [{ name: 'psyai', process: 'scripts/psyai-service.mjs', port: 4321 }] };
    const top = proc(340, 300, 60 * H, 'node.exe', `node ${path.join(dirOf('psyAI'), 'scripts', 'psyai-service.mjs')}`);
    const other = proc(350, 340, 10 * H, 'node.exe', `node ${path.join(dirOf('vuBox'), 'web.mjs')}`);
    const w = createProcessWatch({ projects });
    const a = show(w.observe({ processes: [...terminal, top, other], turns: [turnOf('vuBox', 9002, 12 * H, 9 * H)], declared, listening: new Map([[340, [4321]], [350, [5000]]]), now }));
    ok(a.services.map(s => `${s.project}:${s.pid}:${s.port}`).sort().join() === 'psyAI:340:4321,vuBox:350:5000', '14. les deux serveurs sont listés, chacun chez son projet', a.services);
  }
} finally {
  fs.rmSync(TMP, { recursive: true, force: true });
}
console.log(`\n${passed} vérifications passées, ${failed} en échec`);
process.exit(failed ? 1 : 0);
