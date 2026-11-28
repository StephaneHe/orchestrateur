// ============================================================================
// scripts/_test_usage_meter.mjs — the topbar usage gauges (Claude and OpenAI,
// 5-hour window and week)
// ============================================================================
//
// Protects the user request of 2026-11-28: « je voudrais avoir un petit
// indicateur de l'état de la consommation des tokens openai et anthropic pour
// surveiller la fin des 5 heures et de la semaine. Visible en petit sur le
// dashboard », then « Essaies un indicateur visuel qui prendrait moins de
// place ». Checks:
//   1. usage-budget.mjs records the weekly window next to the five-hour one
//      (the CLI's rate_limit_event), and keeps it when a reading lacks it;
//   2. usage-meter.mjs: thresholds green / orange / red, « unknown » without a
//      reading or after a reset, codex read from its rollout files (real shape,
//      newest file, resets_in_seconds of older versions, no folder);
//   3. public/usage-meter.js (pure part): bars and rings, unknown = dashed,
//      figures only in the detail;
//   4. browser (one browser for the suite): the gauge shows in the topbar
//      without text, colours at the thresholds, « inconnu » in the detail on
//      hover/touch, both variants (screenshots with --shots <dir>).
//
//   node scripts/_test_usage_meter.mjs [--shots <dir>]
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import * as UB from './usage-budget.mjs';
import * as UM from './usage-meter.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const ok = (c, l, d) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}${!c && d ? `\n      ${String(d).slice(0, 900)}` : ''}`); };
const section = (n) => console.log(`\n── ${n}`);
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-usage-meter-'));
const NOW = Date.parse('2026-11-28T12:00:00Z');
const sec = (ms) => Math.floor(ms / 1000);
const shotsArg = process.argv.indexOf('--shots');
const SHOTS = shotsArg > 0 ? path.resolve(process.argv[shotsArg + 1]) : null;

const rollout = (dir, name, lines) => {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), lines.map(l => JSON.stringify(l)).join('\n') + '\n');
};
const tokenCount = (ts, primary, secondary) => ({ timestamp: ts, type: 'event_msg', payload: { type: 'token_count', info: null,
  rate_limits: { limit_id: 'codex', limit_name: null, primary, secondary, credits: { has_credits: false, unlimited: false, balance: '0' } } } });

try {
  // -------------------------------------------------------------------------
  section('1. usage-budget.mjs : fenêtre de la semaine relevée avec celle de 5 h');
  {
    const L = path.join(T, 'logs1'); fs.mkdirSync(L);
    const r5 = sec(NOW + 2 * 3600_000), r7 = sec(NOW + 3 * 86400_000);
    UB.recordUsage(L, { status: 'allowed', rateLimitType: 'five_hour', unifiedWindows: { five_hour: { utilization: 0.62, resetsAt: r5 }, seven_day: { utilization: 0.58, resetsAt: r7 } } }, NOW);
    const j = JSON.parse(fs.readFileSync(path.join(L, UB.USAGE_FILE), 'utf8'));
    ok(j.utilization === 0.62 && j.sevenDay?.utilization === 0.58 && Date.parse(j.sevenDay.resetsAt) === r7 * 1000, 'semaine enregistrée à côté de la fenêtre de 5 h (forme réelle du CLI)', JSON.stringify(j));
    UB.recordUsage(L, { status: 'allowed', unifiedWindows: { five_hour: { utilization: 0.7, resetsAt: r5 } } }, NOW + 120_000);
    const j2 = JSON.parse(fs.readFileSync(path.join(L, UB.USAGE_FILE), 'utf8'));
    ok(j2.utilization === 0.7 && j2.sevenDay?.utilization === 0.58, 'un relevé sans la semaine garde la dernière semaine connue', JSON.stringify(j2));
    UB.recordUsage(L, { status: 'rejected', rateLimitType: 'seven_day', resetsAt: r7 }, NOW + 240_000);
    const j3 = JSON.parse(fs.readFileSync(path.join(L, UB.USAGE_FILE), 'utf8'));
    ok(j3.utilization === 0.7 && j3.sevenDay?.utilization === 1, 'limite hebdomadaire atteinte (rejected seven_day) : semaine à 100 %, 5 h inchangée', JSON.stringify(j3));
    ok(UB.readUsage(L, NOW + 240_000)?.utilization === 0.7, 'le levier d’étalement lit toujours la fenêtre de 5 h');
  }

  // -------------------------------------------------------------------------
  section('2. usage-meter.mjs : seuils, inconnu, codex');
  {
    ok(UM.levelOf(69) === 'ok' && UM.levelOf(70) === 'warn' && UM.levelOf(89) === 'warn' && UM.levelOf(90) === 'crit' && UM.levelOf(NaN) === 'unknown', 'seuils : vert < 70 %, orange < 90 %, rouge ≥ 90 %');
    const v = UM.windowView({ pct: 62.4, resetsAt: NOW + 3600_000, windowMs: UM.FIVE_HOUR_MS, at: NOW }, NOW);
    ok(v.known && v.pct === 62 && v.level === 'ok' && Math.abs(v.elapsed - 0.8) < 1e-9, 'fenêtre connue : %, niveau, part du temps écoulé', JSON.stringify(v));
    const gone = UM.windowView({ pct: 95, resetsAt: NOW - 1000, windowMs: UM.FIVE_HOUR_MS, at: NOW - 3600_000 }, NOW);
    ok(!gone.known && gone.pct === null && gone.level === 'unknown', 'fenêtre réinitialisée depuis le relevé : inconnu, pas l’ancien chiffre', JSON.stringify(gone));
    ok(!UM.windowView({ pct: NaN, windowMs: UM.WEEK_MS }, NOW).known, 'sans relevé : inconnu');

    const L = path.join(T, 'logs2'); fs.mkdirSync(L);
    UB.recordUsage(L, { status: 'allowed', unifiedWindows: { five_hour: { utilization: 0.91, resetsAt: sec(NOW + 3600_000) }, seven_day: { utilization: 0.75, resetsAt: sec(NOW + 86400_000) } } }, NOW);
    const c = UM.claudeMeter(L, NOW);
    ok(c.fiveHour.level === 'crit' && c.fiveHour.pct === 91 && c.week.level === 'warn' && c.week.pct === 75, 'Claude : 5 h rouge, semaine orange', JSON.stringify(c));
    const c0 = UM.claudeMeter(path.join(T, 'absent'), NOW);
    ok(!c0.fiveHour.known && !c0.week.known, 'Claude sans fichier de relevé : inconnu');

    const H = path.join(T, 'codex');
    rollout(path.join(H, 'sessions', '2026', '11', '27'), 'rollout-2026-11-27T10-00-00-old.jsonl', [
      tokenCount('2026-11-27T10:00:00Z', { used_percent: 10, window_minutes: 300, resets_at: sec(NOW + 3600_000) }, { used_percent: 11, window_minutes: 10080, resets_at: sec(NOW + 86400_000) })]);
    rollout(path.join(H, 'sessions', '2026', '11', '28'), 'rollout-2026-11-28T11-00-00-new.jsonl', [
      { timestamp: '2026-11-28T11:00:00Z', type: 'session_meta', payload: { id: 'x' } },
      tokenCount('2026-11-28T11:00:00Z', { used_percent: 23, window_minutes: 300, resets_at: sec(NOW + 3600_000) }, { used_percent: 60, window_minutes: 10080, resets_at: sec(NOW + 2 * 86400_000) }),
      tokenCount('2026-11-28T11:30:00Z', { used_percent: 75.0, window_minutes: 300, resets_at: sec(NOW + 1800_000) }, { used_percent: 92.0, window_minutes: 10080, resets_at: sec(NOW + 2 * 86400_000) }),
      { timestamp: '2026-11-28T11:31:00Z', type: 'event_msg', payload: { type: 'agent_message', message: 'fini' } },
    ]);
    const o = UM.codexMeter(H, NOW);
    ok(o.fiveHour.pct === 75 && o.fiveHour.level === 'warn' && o.week.pct === 92 && o.week.level === 'crit', 'codex : dernier relevé du fichier le plus récent (5 h orange, semaine rouge)', JSON.stringify(o));
    ok(Date.parse(o.fiveHour.resetsAt) === sec(NOW + 1800_000) * 1000, 'codex : heure de réinitialisation exacte (resets_at)');
    const old = UM.codexWindows({ primary: { used_percent: 40, window_minutes: 300, resets_in_seconds: 600 } }, NOW);
    ok(old.fiveHour?.pct === 40 && old.fiveHour.resetsAt === NOW + 600_000 && !old.week, 'codex ancien format (resets_in_seconds) compris');
    const none = UM.codexMeter(path.join(T, 'no-codex'), NOW);
    ok(!none.fiveHour.known && !none.week.known && none.week.why === 'aucun relevé', 'codex sans journaux : inconnu, jamais inventé');
    const later = UM.codexMeter(H, NOW + 3600_000);
    ok(!later.fiveHour.known && later.week.known, 'codex : 5 h passée sa réinitialisation → inconnue, semaine toujours connue');
    const all = UM.usageMeter({ logsDir: L, codexHome: H, now: NOW });
    ok(all.providers.map(p => p.provider).join() === 'claude,codex' && all.levels.warn === 70 && all.levels.crit === 90, 'charge utile de /api/usage-meter');
    const srv = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
    ok(/app\.get\('\/api\/usage-meter'/.test(srv) && /usageMeter\(\{ logsDir: LOGS_DIR \}\)/.test(srv), 'route GET /api/usage-meter servie par server.js (fichiers seulement)');
    ok(/if \(ev\.type === 'rate_limit_event'\) recordUsage\(LOGS, ev\.rate_limit_info\)/.test(fs.readFileSync(path.join(ROOT, 'scripts', 'dispatch.mjs'), 'utf8')), 'dispatch relève chaque rate_limit_event (source des chiffres Claude)');
  }

  // -------------------------------------------------------------------------
  section('3. public/usage-meter.js : dessin (pur)');
  const CLIENT = fs.readFileSync(path.join(ROOT, 'public', 'usage-meter.js'), 'utf8');
  const sandbox = { globalThis: null };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(CLIENT, sandbox);
  const C = sandbox.UsageMeter;
  const w = (pct, extra = {}) => ({ known: true, pct, level: UM.levelOf(pct), resetsAt: new Date(NOW + 3600_000).toISOString(), elapsed: 0.5, ...extra });
  const U = { known: false, pct: null, level: 'unknown', why: 'aucun relevé' };
  const DATA = { levels: UM.LEVELS, providers: [
    { provider: 'claude', label: 'Claude', fiveHour: w(62), week: w(95) },
    { provider: 'codex', label: 'OpenAI (codex)', fiveHour: w(75), week: U },
  ] };
  {
    const bars = C.render(DATA, 'barres');
    ok((bars.match(/class="um-p um-bars"/g) || []).length === 2 && /um-w um-ok/.test(bars) && /um-w um-crit/.test(bars) && /um-w um-warn/.test(bars) && /um-w um-unknown/.test(bars), 'barres : deux micro-jauges par fournisseur, vert / orange / rouge / inconnu', bars);
    ok((bars.match(/class="um-tick"/g) || []).length === 3, 'barres : trait du temps écoulé sur chaque fenêtre connue');
    ok(!/\d+\s*%|inconnu/.test(bars.replace(/data-pct="\d*"/g, '')), 'aucun texte dans la jauge (chiffres seulement dans le détail)');
    const rings = C.render(DATA, 'anneaux');
    ok((rings.match(/class="um-p um-rings"/g) || []).length === 2 && /stroke-dasharray/.test(rings), 'anneaux : double anneau par fournisseur');
    const lines = C.detailLines(DATA, NOW);
    ok(lines.length === 4 && /Claude — 5 h : 62 % · reset \d\d:\d\d/.test(lines[0]) && /Claude — semaine : 95 %/.test(lines[1]), 'détail : une ligne par fenêtre, %, heure de réinitialisation', lines.join(' / '));
    ok(/OpenAI \(codex\) — semaine : inconnu \(aucun relevé\)/.test(lines[3]), 'détail : « inconnu » quand la donnée manque', lines[3]);
    ok(C.worst(DATA) === 'crit' && C.worst({ providers: [{ fiveHour: U, week: U }] }) === 'unknown', 'niveau le plus grave retenu pour le cadre');
    const css = fs.readFileSync(path.join(ROOT, 'public', 'usage-meter.css'), 'utf8');
    ok(!/font-size:\s*[\d.]+px/.test(css), 'CSS : tailles de texte en rem');
    const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
    ok(/id="usage-meter"/.test(html) && /usage-meter\.js\?v=/.test(html) && /usage-meter\.css\?v=/.test(html), 'index.html : jauge dans la barre du haut, script et style chargés');
  }

  // -------------------------------------------------------------------------
  section('4. navigateur : la jauge dans une page, couleurs, inconnu, variantes');
  let chromium = null;
  try { ({ chromium } = await import('playwright-core')); } catch (e) { ok(false, `playwright-core absent : ${e.message}`); }
  if (chromium) {
    let handle = null;
    try {
      // launchHeadless connects to ORCH_BROWSER_CDP when the orchestrator shares one.
      const { launchHeadless } = await import('./headless-browser.mjs');
      handle = await launchHeadless(chromium, { channel: 'msedge' });
      const browser = handle.browser;
      const ctx = await browser.newContext({ viewport: { width: 900, height: 420 }, locale: 'fr-FR', deviceScaleFactor: 3 });
      try {
        const page = await ctx.newPage();
        const errors = [];
        page.on('pageerror', e => errors.push(e.message));
        let payload = DATA;
        const PUB = path.join(ROOT, 'public');
        const HTML = `<!doctype html><html lang="fr"><head><meta charset="utf-8">
<link rel="stylesheet" href="/styles.css"><link rel="stylesheet" href="/usage-meter.css"></head>
<body data-theme="cinematic" style="background:#0a0908"><header class="topbar" style="display:flex;justify-content:flex-end;padding:12px">
<div class="topbar-actions"><span class="um-wrap"><span id="usage-meter" class="usage-meter" role="button" tabindex="0" aria-haspopup="true" aria-expanded="false" hidden aria-label="Consommation des modèles"><span class="um-gauges"></span></span>
<div id="usage-meter-pop" class="usage-meter-pop" role="dialog" hidden></div></span>
<span class="pill conn-ok" id="conn-status"><span class="conn-dot"></span><span class="conn-text">synchronisé</span></span></div></header>
<script src="/usage-meter.js"></script></body></html>`;
        await page.route('http://usage-meter.test/**', async (route) => {
          const u = new URL(route.request().url());
          if (u.pathname === '/api/usage-meter') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(payload) });
          if (u.pathname === '/' || u.pathname === '/page') return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: HTML });
          const f = path.join(PUB, path.normalize(u.pathname).replace(/^[\\/]+/, ''));
          if (f.startsWith(PUB) && fs.existsSync(f)) return route.fulfill({ status: 200, path: f });
          return route.fulfill({ status: 404, body: '' });
        });
        const colorOf = (sel) => page.evaluate((s) => { const e = document.querySelector(s); return e ? getComputedStyle(e).fill : null; }, sel);
        await page.goto('http://usage-meter.test/page');
        await page.waitForSelector('#usage-meter .um-bars', { timeout: 8000 });
        const box = await page.locator('#usage-meter').boundingBox();
        ok(await page.locator('#usage-meter').isVisible() && box && box.width < 40 && box.height < 30, `jauge visible et minuscule dans la barre du haut (${box && Math.round(box.width)}×${box && Math.round(box.height)} px)`);
        ok(((await page.locator('#usage-meter').innerText()) || '').trim() === '', 'aucun texte affiché en permanence');
        const green = await colorOf('[data-provider="claude"] .um-ok .um-fill');
        const red = await colorOf('[data-provider="claude"] .um-crit .um-fill');
        const orange = await colorOf('[data-provider="codex"] .um-warn .um-fill');
        ok(green === 'rgb(45, 255, 122)' && orange === 'rgb(255, 159, 28)' && red === 'rgb(255, 59, 59)', `couleurs aux seuils : vert ${green}, orange ${orange}, rouge ${red}`);
        const dash = await page.evaluate(() => getComputedStyle(document.querySelector('[data-provider="codex"] .um-unknown .um-bg')).strokeDasharray);
        ok(dash && dash !== 'none' && !(await page.locator('[data-provider="codex"] .um-unknown .um-fill').count()), `inconnu : contour pointillé, aucun remplissage (${dash})`);
        const title = await page.getAttribute('#usage-meter', 'title');
        ok(/Claude — 5 h : 62 %/.test(title) && /semaine : inconnu/.test(title), 'survol : le détail chiffré (title)', title);
        if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.locator('.topbar-actions').screenshot({ path: path.join(SHOTS, 'usage-meter-barres.png') }); }
        await page.click('#usage-meter');
        ok(await page.locator('#usage-meter-pop').isVisible() && /inconnu \(aucun relevé\)/.test(await page.innerText('#usage-meter-pop')), 'toucher / clic : le détail s’ouvre, « inconnu » écrit');
        if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'usage-meter-detail.png') });
        await page.click('#usage-meter-pop .ump-v');
        await page.waitForSelector('#usage-meter .um-rings', { timeout: 4000 });
        ok(await page.getAttribute('#usage-meter', 'data-variant') === 'anneaux', 'variante « anneaux » choisie et mémorisée');
        await page.mouse.click(5, 400);
        ok(await page.locator('#usage-meter-pop').isHidden(), 'clic ailleurs : le détail se referme');
        if (SHOTS) await page.locator('.topbar-actions').screenshot({ path: path.join(SHOTS, 'usage-meter-anneaux.png') });
        await page.evaluate(() => localStorage.removeItem('usageMeter.variant'));
        payload = { levels: UM.LEVELS, providers: [
          { provider: 'claude', label: 'Claude', fiveHour: U, week: U },
          { provider: 'codex', label: 'OpenAI (codex)', fiveHour: U, week: U } ] };
        await page.reload();
        await page.waitForSelector('#usage-meter .um-bars', { timeout: 8000 });
        ok(await page.locator('#usage-meter .um-unknown').count() === 4 && await page.locator('#usage-meter .um-fill').count() === 0 && await page.getAttribute('#usage-meter', 'data-level') === 'unknown', 'aucune donnée : quatre jauges « inconnu », rien d’inventé');
        ok(errors.length === 0, 'aucune erreur JavaScript', errors.join(' | '));
      } finally { await ctx.close().catch(() => {}); }
    } catch (e) { ok(false, `navigateur : ${e.message}`); }
    finally { if (handle) await handle.close().catch(() => {}); }
  }
} finally {
  fs.rmSync(T, { recursive: true, force: true });
}

console.log(`\n${fail ? '✗' : '✓'} ${pass} OK, ${fail} KO`);
process.exit(fail ? 1 : 0);
