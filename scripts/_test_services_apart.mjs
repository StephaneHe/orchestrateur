#!/usr/bin/env node
// ============================================================================
// scripts/_test_services_apart.mjs — the server's SERVICES and the musicians'
// WORK are two notions, never mixed on the dashboard
// ============================================================================
// User request (2026-12-01, verbatim): « Il faut faire la différence entre les
// services lancés sur le serveur (bookhaven, soundhive, vubox, ...) et les
// musiciens qui tournent. Il faut une distinction beaucoup plus nette ».
// (0.241.0 listed the services in a section of the « Activité en cours » panel
// and with a ⚙ chip on the musician's card: not clear enough.)
//
// Protected (permanent requirement test):
//   1. /api/activity: `total` (the musicians' counter) counts work only; the
//      services have their own `serviceCounts` {running, stopped}; a declared
//      service carries its health link (check.url, else versionUrl; http(s) only);
//   2. the header: the activity counter (#activity-count) and a DISTINCT
//      services counter (#services-count: ⚙ running, ⊘ stopped), each with its
//      own panel; opening one closes the other;
//   3. the services panel is a table: service, project, state, port, since when,
//      health link (a loopback address becomes the dashboard's host), visible
//      window; the musician's page shows its own services under their own title;
//   4. the activity panel and the musicians' cards never show a service (no
//      section, no ⚙ chip);
//   5. in a real browser (desktop and 390 px phone): both counters fit the bar,
//      the services panel shows the table, the activity panel names no service,
//      both panels stay on screen.
//
//   node scripts/_test_services_apart.mjs [--shots <dir>]
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import './no-window.cjs'; // no console window for child processes
import { collectActivity, declaredServicesOf, serviceRow } from './live-activity.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const shotsArg = process.argv.indexOf('--shots');
const SHOTS = shotsArg > 0 ? path.resolve(process.argv[shotsArg + 1]) : null;
let failed = 0, passed = 0;
const ok = (cond, label, detail) => {
  if (cond) { passed++; console.log(`  ✓ ${label}`); }
  else { failed++; console.log(`  ✗ ${label}${detail !== undefined ? `\n      ${String(JSON.stringify(detail)).slice(0, 600)}` : ''}`); }
};
const section = async (title, fn) => {
  console.log(`\n── ${title}`);
  try { await fn(); } catch (e) { ok(false, `${title} : ${e.stack || e.message}`); }
};
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'services-apart-'));
const now = Date.parse('2026-12-01T12:00:00.000Z');
const H = 3600_000;
const ago = (ms) => new Date(now - ms).toISOString();

// A fleet as seen on 2026-12-01: four services (one stopped, one in a visible window) and one
// musician really working (an unregistered long process).
const decl = declaredServicesOf({ operations: { services: {
  'bookhaven-server': { process: 'server.js', check: { url: 'http://127.0.0.1:3400/health' } },
  'soundhive-server': { process: 'server\\dist\\index.js', port: 4200, versionUrl: 'http://localhost:4200/api/version' },
  'vubox-watchdog': { process: 'scripts/vubox-watchdog.mjs', check: { url: 'javascript:alert(1)' } },
} } });
const svc = (project, name, extra = {}) => ({ project, pid: extra.pid ?? 100, created: ago(extra.ageMs ?? 5 * H), sinceMs: extra.ageMs ?? 5 * H, cmd: `node ${name}.mjs`, window: !!extra.window, title: extra.title,
  service: { name, declared: true, health: decl.find(d => d.name === name)?.health || null, port: extra.port ?? null, state: extra.state, tooling: !!extra.tooling, why: 'service déclaré' } });
const unregistered = [
  svc('BookHaven', 'bookhaven-server', { pid: 101, port: 3400 }),
  svc('soundhive', 'soundhive-server', { pid: 102, port: 4200, ageMs: 26 * H }),
  { project: 'vuBox', pid: null, name: 'vubox-watchdog', service: { name: 'vubox-watchdog', declared: true, state: 'stopped', why: 'aucun processus ne correspond' } },
  svc('Ayor', 'serve-review', { pid: 104, port: 8741, tooling: true, window: true, title: 'C:\\WINDOWS\\system32\\cmd.exe' }),
  { project: 'Worker', pid: 7000, created: ago(2 * H), sinceMs: 2 * H, cmd: 'python train.py', name: 'python.exe' },
];
const projects = ['BookHaven', 'soundhive', 'vuBox', 'Ayor', 'Worker'].map(n => ({ name: n, path: path.join(TMP, n) }));
fs.mkdirSync(path.join(TMP, 'root', 'logs'), { recursive: true });
const activity = collectActivity(path.join(TMP, 'root'), { config: { projects }, unregistered, now, alive: () => false });
const SERVICE_NAMES = /bookhaven-server|soundhive-server|vubox-watchdog|serve-review/;

const loadPublic = () => {
  const ctx = vm.createContext({ URL });
  ctx.globalThis = ctx;
  for (const f of ['public/activity-core.js', 'public/activity-board.js', 'public/services-board.js']) vm.runInContext(read(f), ctx);
  return ctx;
};

try {
  await section('1. /api/activity : le travail compté seul, les services comptés à part, lien de santé', () => {
    ok(activity.total === 1 && activity.items.length === 1 && activity.items[0].project === 'Worker', 'compteur des musiciens (total) : 1, le seul vrai travail', { total: activity.total, items: activity.items });
    ok(activity.serviceCounts?.running === 3 && activity.serviceCounts.stopped === 1, 'services comptés à part : 3 en marche, 1 arrêté', activity.serviceCounts);
    for (const p of ['BookHaven', 'soundhive', 'vuBox', 'Ayor']) ok(activity.byProject[p].state === 'rest' && activity.byProject[p].items.length === 0, `${p} : son service ne le rend pas actif`, activity.byProject[p]);
    ok(decl.find(d => d.name === 'bookhaven-server').health === 'http://127.0.0.1:3400/health', 'lien de santé : check.url');
    ok(decl.find(d => d.name === 'soundhive-server').health === 'http://localhost:4200/api/version', 'lien de santé : versionUrl à défaut');
    ok(decl.find(d => d.name === 'vubox-watchdog').health === null, 'lien de santé : jamais autre chose que http(s)');
    ok(activity.services.find(s => s.name === 'bookhaven-server')?.health === 'http://127.0.0.1:3400/health' && serviceRow({ project: 'x', pid: null, service: { name: 's', state: 'stopped' } }).health === null, 'la ligne d’un service porte son lien de santé');
  });

  await section('2-3. Compteur et tableau des services (règles pures)', () => {
    const { ActivityCore: C, ServicesBoard: SB } = loadPublic();
    ok(C.servicesCounterText(activity.services) === '3 services en marche · 1 arrêté' && C.servicesCounterText([]) === 'aucun service connu sur le serveur', 'phrase du compteur des services', C.servicesCounterText(activity.services));
    ok(C.counterText(activity.total) === '1 activité en cours', 'phrase du compteur des musiciens : le travail seul');
    ok(SB.healthHref('http://127.0.0.1:3400/health', '100.113.178.120') === 'http://100.113.178.120:3400/health', 'lien de santé ouvert depuis le téléphone : 127.0.0.1 devient l’adresse du tableau de bord');
    ok(SB.healthHref('http://127.0.0.1:3400/health', '127.0.0.1') === 'http://127.0.0.1:3400/health' && SB.healthHref('javascript:alert(1)', 'x') === null && SB.healthHref('', 'x') === null, 'lien local inchangé sur le PC ; jamais un lien actif autre que http(s)');
    const table = SB.tableHtml(activity.services, activity.windows, { pageHost: '100.64.0.9' });
    for (const h of ['Service', 'Projet', 'État', 'Port', 'Depuis', 'Santé', 'Fenêtre']) ok(table.includes(`<th>${h}</th>`), `tableau : colonne « ${h} »`);
    ok((table.match(/<tr class="svc-row"/g) || []).length === 4, 'tableau : une ligne par service (4)', table.slice(0, 300));
    ok(/data-service="vubox-watchdog"[^>]*data-svc-state="stopped"/.test(table) && /⊘ arrêté/.test(table), 'service arrêté : marqué « ⊘ arrêté »');
    ok(/href="http:\/\/100\.64\.0\.9:3400\/health"/.test(table) && /rel="noopener noreferrer"/.test(table), 'lien de santé cliquable, adresse du tableau de bord');
    ok(/data-service="serve-review"[\s\S]*?🪟 visible/.test(table) && /outillage/.test(table), 'fenêtre visible et service d’outillage signalés');
    ok(/data-service="soundhive-server"[\s\S]*?26 h 00/.test(table), 'colonne « Depuis » : 26 h 00 pour soundhive');
    const one = SB.tableHtml(activity.services, activity.windows, { project: 'soundhive' });
    ok((one.match(/<tr class="svc-row"/g) || []).length === 1 && !one.includes('<th>Projet</th>'), 'page du musicien : ses seuls services, sans colonne Projet');
    ok(SB.boardHtml(activity).includes('ce n’est pas le travail des musiciens'), 'le volet des services dit ce qu’il est');
  });

  await section('4. Le volet Activité et les cartes ne montrent aucun service', () => {
    const { ActivityBoard: AB } = loadPublic();
    ok(!SERVICE_NAMES.test(AB.rowsHtml(activity) + AB.occupancyBoardHtml(activity)), 'volet « Activité en cours » : aucun service');
    ok(!('servicesHtml' in AB) && !('servicesBoardHtml' in AB), 'le volet Activité n’a plus de section des services');
    const salle = read('public/salle.js');
    const card = salle.slice(salle.indexOf('function cardHtml('), salle.indexOf('function cardsHtml('));
    ok(card.length > 200 && !/\.services\b|rc-chip-svc|serviceText|ServicesBoard/.test(card), 'carte d’un musicien : aucun service, aucune puce ⚙', card.length);
    const html = read('public/index.html');
    ok(/id="activity-count"/.test(html) && /id="services-count"/.test(html) && /id="services-board"/.test(html) && /services-board\.js/.test(html), 'en-tête : deux compteurs distincts, deux volets');
  });

  await section('5. Navigateur : deux compteurs, deux volets, bureau et téléphone', async () => {
    let chromium = null;
    try { ({ chromium } = await import('playwright-core')); } catch (e) { ok(false, `playwright-core absent : ${e.message}`); return; }
    const { launchHeadless } = await import('./headless-browser.mjs');
    const handle = await launchHeadless(chromium, { channel: 'msedge' });
    try {
      const PUB = path.join(ROOT, 'public');
      const HTML = `<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="/styles.css"><link rel="stylesheet" href="/activity-board.css"></head>
<body data-theme="cinematic" style="background:#0a0908;min-height:100vh"><header class="topbar" style="display:flex;justify-content:flex-end;padding:12px">
<div class="topbar-actions">
<button id="activity-count" class="pill activity-count" type="button" data-act="calm"><span class="ac-dot"></span><span class="ac-text"></span></button>
<button id="services-count" class="pill services-count" type="button" data-svc="ok" hidden aria-expanded="false"><span class="sc-gear">⚙</span><span class="sc-run"></span><span class="sc-stop"></span></button>
<button id="btn-menu" class="pill-icon">⋮</button></div></header>
<section id="activity-board" class="activity-board" hidden><div class="ab-head">Activité en cours — travail des musiciens</div><div class="ab-body"></div></section>
<section id="services-board" class="services-board" hidden><div class="svb-head">⚙ Services du serveur</div><div class="svb-body"></div></section>
<script src="/activity-core.js"></script><script src="/activity-board.js"></script><script src="/services-board.js"></script></body></html>`;
      const errors = [];
      const open = async (viewport) => {
        const ctx = await handle.browser.newContext({ viewport, locale: 'fr-FR' });
        const page = await ctx.newPage();
        page.on('pageerror', e => errors.push(e.message));
        await page.route('http://services.test/**', async (route) => {
          const u = new URL(route.request().url());
          if (u.pathname === '/api/activity') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(activity) });
          if (u.pathname === '/' || u.pathname === '/page') return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: HTML });
          const f = path.join(PUB, path.normalize(u.pathname).replace(/^[\\/]+/, ''));
          if (f.startsWith(PUB) && fs.existsSync(f)) return route.fulfill({ status: 200, path: f });
          return route.fulfill({ status: 404, body: '' });
        });
        await page.goto('http://services.test/page');
        await page.waitForFunction(() => !document.getElementById('services-count').hidden, null, { timeout: 8000 });
        return { ctx, page };
      };
      if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });

      const { ctx, page } = await open({ width: 1400, height: 800 });
      try {
        ok((await page.textContent('#activity-count .ac-text')) === '1', 'compteur des musiciens : 1 (le travail seul)', await page.textContent('#activity-count'));
        ok((await page.textContent('#services-count .sc-run')) === '3' && (await page.textContent('#services-count .sc-stop')) === '⊘1', 'compteur des services, distinct : ⚙ 3 · ⊘ 1', await page.textContent('#services-count'));
        const colours = await page.evaluate(() => [getComputedStyle(document.getElementById('activity-count')).borderColor, getComputedStyle(document.getElementById('services-count')).borderStyle]);
        ok(colours[1] === 'dashed', 'le compteur des services a son propre style (bordure pointillée, violet)', colours);
        await page.click('#activity-count');
        ok(await page.locator('#activity-board').isVisible() && !SERVICE_NAMES.test(await page.textContent('#activity-board')), 'volet Activité : ouvert, aucun service');
        if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'activite-apres.png') });
        await page.click('#services-count');
        ok(await page.locator('#services-board').isVisible() && await page.locator('#activity-board').isHidden(), 'ouvrir les services ferme le volet Activité (un volet à la fois)');
        ok(await page.locator('#services-board tr.svc-row').count() === 4 && await page.locator('#services-board th').count() === 7, 'volet des services : tableau à 7 colonnes, 4 services');
        const href = await page.getAttribute('#services-board tr[data-service="bookhaven-server"] a.svc-health', 'href');
        ok(href === 'http://services.test:3400/health', 'lien de santé à l’adresse du tableau de bord', href);
        if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'services-apres.png') });
        await page.keyboard.press('Escape');
        ok(await page.locator('#services-board').isHidden(), 'Échap ferme le volet des services');
      } finally { await ctx.close(); }

      const mob = await open({ width: 390, height: 844 });
      try {
        const m = mob.page;
        const boxes = await m.evaluate(() => ['activity-count', 'services-count'].map(id => { const r = document.getElementById(id).getBoundingClientRect(); return { w: r.width, h: r.height, right: r.right }; }));
        ok(boxes.every(b => b.w >= 44 && b.h >= 44 && b.right <= 390.5), 'téléphone : deux compteurs ≥ 44 px dans l’écran', boxes);
        await m.click('#services-count');
        const box = await m.locator('#services-board').boundingBox();
        const over = await m.evaluate(() => document.getElementById('services-board').scrollWidth - document.getElementById('services-board').clientWidth);
        ok(box && box.x >= 0 && box.x + box.width <= 390.5 && box.y + box.height <= 844.5 && over <= 0, 'téléphone : volet des services dans l’écran, sans défilement horizontal', { box, over });
        if (SHOTS) await m.screenshot({ path: path.join(SHOTS, 'services-apres-mobile.png') });
      } finally { await mob.ctx.close(); }
      ok(errors.length === 0, 'aucune erreur JavaScript', errors);
    } finally { await handle.close(); }
  });
} finally {
  fs.rmSync(TMP, { recursive: true, force: true });
}

console.log(`\n${passed} ok, ${failed} KO`);
process.exit(failed ? 1 : 0);
