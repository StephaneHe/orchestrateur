#!/usr/bin/env node
// ============================================================================
// scripts/_test_topbar_one_line.mjs — web client header: one line on a wide screen
// ============================================================================
// Protects the one-line header on desktop widths, which the release of v0.249.4 lost: with
// every optional button shown, the actions wrapped onto a second line (114 px) at 1600 px and
// the release journeys navigateur:auto-answer and navigateur:activity-glance refused the tag.
// The companion requirement (nothing hidden behind a button) stays in _test_topbar_layout.mjs.
//
// Real markup of public/index.html (scripts removed) and shipped stylesheets, one browser.
//
//   node scripts/_test_topbar_one_line.mjs
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import './no-window.cjs'; // no console window for child processes

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUB = path.join(ROOT, 'public');
let failed = 0, passed = 0;
const ok = (cond, label, detail) => {
  if (cond) { passed++; console.log(`  ✓ ${label}`); }
  else { failed++; console.log(`  ✗ ${label}${detail !== undefined ? `\n      ${String(JSON.stringify(detail)).slice(0, 600)}` : ''}`); }
};

const HTML = fs.readFileSync(path.join(PUB, 'index.html'), 'utf8').replace(/<script\b[\s\S]*?<\/script>/g, '');

let handle = null;
try {
  const { chromium } = await import('playwright-core');
  const { launchHeadless } = await import('./headless-browser.mjs');
  handle = await launchHeadless(chromium, { channel: 'msedge' });
  const ctx = await handle.browser.newContext({ viewport: { width: 1600, height: 900 }, locale: 'fr-FR' });
  try {
    const page = await ctx.newPage();
    await page.route('http://topbar.test/**', async (route) => {
      const u = new URL(route.request().url());
      if (u.pathname === '/') return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: HTML });
      const f = path.join(PUB, path.normalize(decodeURIComponent(u.pathname)).replace(/^[\\/]+/, ''));
      if (f.startsWith(PUB) && fs.existsSync(f) && fs.statSync(f).isFile()) return route.fulfill({ status: 200, path: f });
      return route.fulfill({ status: 404, body: '' });
    });
    await page.goto('http://topbar.test/');
    await page.locator('.brand').waitFor();
    // Worst case: long chef texts, counters, two usage gauges, every optional button shown.
    await page.evaluate(() => {
      document.querySelector('.cs-sync').textContent = 'synchronisé il y a 12 min 30 s';
      document.querySelector('.cs-label').textContent = 'en train de répondre à une longue demande';
      const sc = document.getElementById('services-count');
      sc.querySelector('.sc-run').textContent = '28'; sc.querySelector('.sc-stop').textContent = '0';
      document.querySelector('#activity-count .ac-text').textContent = '12';
      document.querySelector('#usage-meter .um-gauges').innerHTML = '<svg class="um-p um-bars"></svg><svg class="um-p um-rings"></svg>';
      document.querySelectorAll('.topbar [hidden]').forEach((e) => { if (e.id !== 'usage-meter-pop') e.hidden = false; });
    });
    const measure = () => page.evaluate(() => {
      const vw = window.innerWidth;
      const bar = document.querySelector('.topbar');
      const t = bar.getBoundingClientRect();
      const boxes = [...document.querySelectorAll('.topbar-actions > *')].filter((e) => e.getBoundingClientRect().width > 0);
      const chef = document.querySelector('.chef-status');
      const all = [document.querySelector('.brand'), chef, ...boxes];
      const name = (e) => e.id || e.className;
      const hit = (a, b) => { const x = a.getBoundingClientRect(), y = b.getBoundingClientRect(); return x.left < y.right - 0.5 && y.left < x.right - 0.5 && x.top < y.bottom - 0.5 && y.top < x.bottom - 0.5; };
      const overlaps = [];
      for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) if (hit(all[i], all[j])) overlaps.push(`${name(all[i])}×${name(all[j])}`);
      const outside = all.filter((e) => { const r = e.getBoundingClientRect(); return r.left < -0.5 || r.right > vw + 0.5 || r.top < t.top - 0.5 || r.bottom > t.bottom + 0.5; }).map(name);
      return { h: t.height, chefW: chef.getBoundingClientRect().width, overlaps, outside, scroll: Math.max(bar.scrollWidth - bar.clientWidth, document.documentElement.scrollWidth - vw) };
    });
    for (const w of [1600, 1920]) {
      await page.setViewportSize({ width: w, height: 900 });
      await page.waitForTimeout(200);
      const r = await measure();
      ok(r.h < 90, `${w} px, tout affiché : l’en-tête tient sur une seule ligne (${Math.round(r.h)} px)`, r);
      ok(!r.overlaps.length && !r.outside.length && r.scroll <= 0, `${w} px : rien de superposé, de coupé ni de débordant`, r);
      ok(r.chefW >= 100, `${w} px : la pastille du chef reste lisible (${Math.round(r.chefW)} px)`, r);
    }
    // Enlarged text does not fit one line: it must wrap rather than overflow.
    await page.setViewportSize({ width: 1600, height: 900 });
    for (const s of ['1.25', '1.5']) {
      await page.evaluate((v) => { document.documentElement.style.setProperty('--text-scale', v); document.documentElement.dataset.textScale = v; }, s);
      await page.waitForTimeout(200);
      const r = await measure();
      ok(!r.overlaps.length && !r.outside.length && r.scroll <= 0, `1600 px, texte × ${s} : rien de superposé, de coupé ni de débordant`, r);
    }
  } finally { await ctx.close(); }
} catch (e) {
  ok(false, `navigateur : ${e.stack || e.message}`);
} finally {
  if (handle) await handle.close();
}

console.log(`\n${failed ? 'ÉCHEC' : 'OK'} — ${passed} ok, ${failed} ko`);
process.exit(failed ? 1 : 0);
