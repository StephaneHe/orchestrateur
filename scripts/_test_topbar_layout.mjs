#!/usr/bin/env node
// ============================================================================
// scripts/_test_topbar_layout.mjs — web client header: nothing hidden behind a button
// ============================================================================
// User request (2026-12-06, verbatim): « Il y a des chiffres cachés derrière les boutons,
// arranges ça » then « Ce n'est pas l'application, c'est le client web ».
//
// Protected (permanent requirement test): the REAL header markup of public/index.html and the
// shipped stylesheets, with worst-case content (long sync text, counters, every optional
// button shown), at widths 900 → 320 px: no chef text drawn under a button, no button over
// another, nothing outside the screen, no text cut without an ellipsis, no horizontal overflow.
//
//   node scripts/_test_topbar_layout.mjs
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

// The page is the shipped index.html without its scripts: only markup + CSS decide the layout.
const HTML = fs.readFileSync(path.join(PUB, 'index.html'), 'utf8').replace(/<script\b[\s\S]*?<\/script>/g, '');

let handle = null;
try {
  const { chromium } = await import('playwright-core');
  const { launchHeadless } = await import('./headless-browser.mjs');
  handle = await launchHeadless(chromium, { channel: 'msedge' });
  const ctx = await handle.browser.newContext({ viewport: { width: 690, height: 900 }, locale: 'fr-FR' });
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
    // Default state on a desktop window (what the existing journeys assume): one line, under 90 px.
    await page.setViewportSize({ width: 1600, height: 900 });
    const h0 = await page.evaluate(() => document.querySelector(".topbar").getBoundingClientRect().height);
    ok(h0 < 90, `1600 px, état par défaut : l’en-tête reste sur une seule ligne (${Math.round(h0)} px)`, h0);
    await page.evaluate(() => {
      document.querySelector('.cs-sync').textContent = 'synchronisé il y a 12 min 30 s';
      document.querySelector('.cs-label').textContent = 'en train de répondre à une longue demande';
      const sc = document.getElementById('services-count');
      sc.querySelector('.sc-run').textContent = '28'; sc.querySelector('.sc-stop').textContent = '0';
      document.getElementById('activity-count').querySelector('.ac-text').textContent = '12';
      document.querySelectorAll('.topbar [hidden]').forEach((e) => { if (e.id !== 'usage-meter-pop') e.hidden = false; });
    });
    const measure = () => page.evaluate(() => {
      const vw = window.innerWidth;
      const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden'; };
      const boxes = [...document.querySelectorAll('.topbar-actions > *')].filter(vis);
      const texts = [...document.querySelectorAll('.chef-status > *, .brand')].filter(vis);
      const hit = (a, b) => { const x = a.getBoundingClientRect(), y = b.getBoundingClientRect(); return x.left < y.right - 0.5 && y.left < x.right - 0.5 && x.top < y.bottom - 0.5 && y.top < x.bottom - 0.5; };
      const name = (e) => e.id || e.className;
      const overlaps = [];
      for (const t of texts) for (const b of boxes) if (hit(t, b)) overlaps.push(`${name(t)}×${name(b)}`);
      for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) if (hit(boxes[i], boxes[j])) overlaps.push(`${name(boxes[i])}×${name(boxes[j])}`);
      const clipped = [...boxes, ...texts].filter((e) => { const r = e.getBoundingClientRect(); return r.right > vw + 0.5 || r.left < -0.5; }).map(name);
      const cut = texts.filter((e) => e.children.length === 0 && e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).textOverflow !== 'ellipsis').map(name);
      const bar = document.querySelector('.topbar');
      return { h: bar.getBoundingClientRect().height, overlaps, clipped, cut, barScroll: bar.scrollWidth - bar.clientWidth, doc: document.documentElement.scrollWidth - vw };
    });
    for (const w of [1600, 1280, 900, 767, 690, 560, 480, 390, 320]) {
      await page.setViewportSize({ width: w, height: 900 });
      await page.waitForTimeout(200);
      const r = await measure();
      ok(!r.overlaps.length, `${w} px : aucun texte ni bouton superposé`, r.overlaps);
      ok(!r.clipped.length, `${w} px : rien de coupé hors écran`, r.clipped);
      ok(!r.cut.length, `${w} px : aucun texte coupé sans ellipse`, r.cut);
      ok(r.barScroll <= 0 && r.doc <= 0, `${w} px : aucun débordement horizontal`, r);
    }
  } finally { await ctx.close(); }
} catch (e) {
  ok(false, `navigateur : ${e.stack || e.message}`);
} finally {
  if (handle) await handle.close();
}

console.log(`\n${failed ? 'ÉCHEC' : 'OK'} — ${passed} ok, ${failed} ko`);
process.exit(failed ? 1 : 0);
