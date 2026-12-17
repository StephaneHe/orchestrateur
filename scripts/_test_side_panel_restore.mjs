// Protects: a side panel left open comes back after a reload already in place.
// While it slid back in, it was marked open but still off screen: a gesture made
// then judged it closed, clicked its pill and shut it (release of v0.252.4 refused
// on 2026-12-16, check navigateur:todo-item-notes).
// Loads the shipped public/side-panel.js and side-panel.css in one headless browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import './no-window.cjs';
import { launchHeadless } from './headless-browser.mjs';

const PUBLIC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const read = (f) => fs.readFileSync(path.join(PUBLIC, f), 'utf8');
const ORIGIN = 'http://side-panel.test/';
// The slide is stretched so the test never depends on the speed of the machine.
const PAGE = `<!doctype html><meta charset="utf-8"><style>${read('side-panel.css')}
.sp.is-open { transition-duration: 20s !important; }</style>
<header class="topbar"><button id="btn-todo" data-sp-open="todo">TODO</button></header>`;

test('side panel restored after a reload', async (t) => {
  const { chromium } = await import('playwright-core');
  const handle = await launchHeadless(chromium, { channel: 'msedge' });
  const ctx = await handle.browser.newContext({ viewport: { width: 1200, height: 800 } });
  try {
    const page = await ctx.newPage();
    await page.route(`${ORIGIN}**`, (route) => route.fulfill({ contentType: 'text/html', body: PAGE }));
    await page.goto(ORIGIN);
    await page.evaluate(() => { localStorage.setItem('ui.sidePanel.open', '1'); localStorage.setItem('ui.sidePanel.tab', 'todo'); });
    await page.reload();
    await page.addScriptTag({ content: read('side-panel.js') });
    const state = () => page.evaluate(() => {
      const sp = document.getElementById('side-panel');
      return { open: window.SidePanel.isOpen(), left: Math.round(sp.getBoundingClientRect().left), width: innerWidth };
    });

    await t.test('is in place as soon as it is open', async () => {
      const s = await page.evaluate(() => {
        window.SidePanel.register({ id: 'todo', label: 'TODO', mount: () => {} });
        const sp = document.getElementById('side-panel');
        return { open: window.SidePanel.isOpen(), right: Math.round(sp.getBoundingClientRect().right), width: innerWidth };
      });
      assert.equal(s.open, true);
      assert.equal(s.right, s.width, `restored panel still sliding in: right edge ${s.right}, window ${s.width}`);
    });

    await t.test('still slides when the user opens it again', async () => {
      await page.evaluate(() => window.SidePanel.close());
      await page.waitForFunction(() => getComputedStyle(document.getElementById('side-panel')).visibility === 'hidden');
      await page.click('#btn-todo');
      const s = await state();
      assert.equal(s.open, true);
      assert.ok(s.left > s.width - 100, `no slide on a user gesture: left ${s.left}, window ${s.width}`);
    });
  } finally {
    await ctx.close();
    await handle.close();
  }
});
