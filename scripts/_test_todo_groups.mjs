#!/usr/bin/env node
// TODO panel groups (user request 2026-11-24: « je voudrais que les todo
// lists soient classées par musicien »). Loads the real client module
// public/todo-groups.js: each musician is a group (name + open count in the
// header, then « Non faits » and « Faits » sections with counters), and every
// item is rendered exactly once, under its own musician. Same markup on
// desktop and mobile (layout is CSS only).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function loadGroups() {
  const ctx = vm.createContext({ console });
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'public/todo-groups.js'), 'utf8'), ctx, { filename: 'public/todo-groups.js' });
  return vm.runInContext('TodoGroups', ctx);
}

const mk = (project, id, status) => Object.freeze({ project, id, status, title: id });
const frozen = (list) => Object.freeze(list);
const fakeItem = (i) => `<li class="todo-item" data-key="${i.project}/${i.id}"></li>`;
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');

test('each group renders a header (name + open count) then its Non faits and Faits sections with counters', () => {
  const G = loadGroups();
  const items = frozen([mk('a', 't-a1', 'todo'), mk('a', 't-a2', 'todo'), mk('a', 't-a3', 'done'), mk('b<', 't-b1', 'done')]);
  const groups = G.groupByMusician(items, frozen(['a', 'b<']));
  const html = G.groupsHtml(groups, { itemHtml: fakeItem, esc });
  const parts = html.split('<section class="todo-group"').slice(1);
  assert.equal(parts.length, 2);
  assert.match(parts[0], /data-project="a"/);
  assert.match(parts[0], /<h2 class="todo-group-h">a <span class="todo-n">2<\/span><\/h2>/);
  assert.match(parts[0], /data-sec="open"><h3 class="todo-sec-h">Non faits <span class="todo-n">2<\/span><\/h3>/);
  assert.match(parts[0], /data-sec="done"><h3 class="todo-sec-h">Faits <span class="todo-n">1<\/span><\/h3>/);
  assert.ok(parts[0].indexOf('Non faits') < parts[0].indexOf('Faits <'));
  assert.match(parts[1], /<h2 class="todo-group-h">b&lt; <span class="todo-n">0<\/span><\/h2>/);
});

test('every item appears once, under its own musician; the panel renders through groupsHtml', () => {
  const G = loadGroups();
  const items = frozen([mk('a', 't-1', 'todo'), mk('b', 't-1', 'todo'), mk('b', 't-2', 'done'), mk('a', 't-3', 'done')]);
  assert.equal(G.groupsHtml([], { itemHtml: fakeItem, esc }), '');
  const html = G.groupsHtml(G.groupByMusician(items, frozen(['a', 'b'])), { itemHtml: fakeItem, esc });
  for (const i of items) assert.equal(html.split(`data-key="${i.project}/${i.id}"`).length - 1, 1, `${i.project}/${i.id}`);
  const groupOf = (project) => html.split('<section class="todo-group"').slice(1).find(p => p.startsWith(` data-project="${project}"`));
  assert.ok(groupOf('a').includes('a/t-1') && groupOf('a').includes('a/t-3') && !groupOf('a').includes('b/'));
  assert.ok(groupOf('b').includes('b/t-1') && groupOf('b').includes('b/t-2') && !groupOf('b').includes('a/'));
  const panel = fs.readFileSync(path.join(ROOT, 'public/todo-panel.js'), 'utf8');
  assert.match(panel, /TodoGroups\.groupsHtml\(/);
});

test('selecting a musician keeps only its group; a musician without item gets the « Aucun item pour <musicien> » message', () => {
  const G = loadGroups();
  const items = frozen([mk('a', 't-1', 'todo'), mk('b', 't-2', 'done')]);
  const names = frozen(['a', 'b', 'c']);
  const groups = G.groupByMusician(items, names);
  const only = G.visibleGroups(groups, 'b');
  assert.equal(JSON.stringify(only.groups.map(grp => grp.project)), '["b"]');
  assert.equal(only.empty, false);
  assert.equal(G.visibleGroups(groups, '').groups.length, 2);
  const none = G.visibleGroups(groups, 'c');
  assert.equal(none.groups.length, 0);
  assert.equal(none.empty, true);
  // The panel shows that message for a selected musician without any item.
  const panel = fs.readFileSync(path.join(ROOT, 'public/todo-panel.js'), 'utf8');
  assert.ok(panel.includes('Aucun item${project ? ` pour ${esc(project)}` : ""}.'));
  assert.ok(panel.includes('TodoGroups.visibleGroups(') && panel.includes(', project);') && panel.includes('view.groups'));
});

// ---- Moving an item inside the grouped panel (item 6). Loads the REAL
// public/todo-panel.js in a vm with a tiny fake DOM (rendered markup is parsed
// back into elements).
const VOID = new Set(['input', 'br', 'img']);

class FakeEl {
  constructor(tag, attrs = {}) {
    this.tagName = tag; this.attrs = attrs; this.parentElement = null; this.children = []; this.listeners = {};
    this.className = attrs.class || '';
    this.dataset = {};
    for (const [k, v] of Object.entries(attrs)) if (k.startsWith('data-')) this.dataset[k.slice(5).replace(/-(\w)/g, (_, c) => c.toUpperCase())] = v;
    const self = this;
    this.classList = {
      contains: (c) => self.className.split(/\s+/).includes(c),
      add: (c) => { if (!self.classList.contains(c)) self.className = (self.className + ' ' + c).trim(); },
      remove: (c) => { self.className = self.className.split(/\s+/).filter(x => x && x !== c).join(' '); },
    };
  }
  get previousElementSibling() { const s = this.parentElement.children; return s[s.indexOf(this) - 1] || null; }
  get nextElementSibling() { const s = this.parentElement.children; return s[s.indexOf(this) + 1] || null; }
  get lastElementChild() { return this.children[this.children.length - 1] || null; }
  get offsetParent() { return {}; }
  set innerHTML(html) { this.children = []; parseHtml(html, this); this._html = html; }
  get innerHTML() { return this._html || ''; }
  addEventListener(t, f) { (this.listeners[t] ||= []).push(f); }
  removeEventListener(t, f) { this.listeners[t] = (this.listeners[t] || []).filter(x => x !== f); }
  contains(n) { for (let x = n; x; x = x.parentElement) if (x === this) return true; return false; }
  closest(sel) { for (let x = this; x; x = x.parentElement) if (x.matches(sel)) return x; return null; }
  matches(sel) {
    const m = /^\.([\w-]+)(?:\[data-key="(.*)"\])?$/.exec(sel);
    return !!m && this.classList.contains(m[1]) && (m[2] === undefined || this.dataset.key === m[2]);
  }
  all() { return this.children.flatMap(c => [c, ...c.all()]); }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  querySelectorAll(sel) {
    if (sel === ':scope > .todo-item') return this.children.filter(c => c.matches('.todo-item'));
    return this.all().filter(e => e.matches(sel));
  }
  insertBefore(n, ref) {
    if (n.parentElement) n.parentElement.children.splice(n.parentElement.children.indexOf(n), 1);
    const i = ref ? this.children.indexOf(ref) : this.children.length;
    this.children.splice(i, 0, n); n.parentElement = this;
  }
  appendChild(n) { this.insertBefore(n, null); }
  focus() { this.ownerDoc.activeElement = this; }
  getBoundingClientRect() {
    // 10 px per row inside its list; a list spans its rows.
    if (this.matches('.todo-item')) { const top = this.parentElement.children.indexOf(this) * 10; return { top, height: 10, bottom: top + 10 }; }
    return { top: 0, height: this.children.length * 10, bottom: this.children.length * 10 };
  }
}

function parseHtml(html, root) {
  const re = /<(\/?)([a-zA-Z][\w-]*)((?:\s+[\w-]+(?:="[^"]*")?)*)\s*\/?>/g;
  let cur = root, m;
  while ((m = re.exec(html))) {
    const [, close, tag, rawAttrs] = m;
    if (close) { if (cur !== root && cur.tagName === tag) cur = cur.parentElement; continue; }
    const attrs = {};
    for (const a of rawAttrs.matchAll(/([\w-]+)(?:="([^"]*)")?/g)) attrs[a[1]] = a[2] ?? '';
    const el = new FakeEl(tag, attrs);
    el.ownerDoc = root.ownerDoc; el.parentElement = cur; cur.children.push(el);
    if (!VOID.has(tag)) cur = el;
  }
}

const mkItem = (project, id, status) => ({ project, id, status, title: id, addedAt: '2026-11-24T10:00', type: 'correction' });
// Global order interleaves the two musicians: the saved order must keep the
// other musician's items in their own slots.
const MOVE_ITEMS = [mkItem('a', 'a1', 'todo'), mkItem('b', 'b1', 'todo'), mkItem('a', 'a2', 'todo'), mkItem('b', 'b2', 'todo'), mkItem('a', 'a3', 'done'), mkItem('b', 'b3', 'done')];

// `server` (optional): { items() → what GET /api/todo returns, save(keys) → what
// POST /api/order/todo does }. Default: a stateless double of both.
async function setupPanel(server = { items: () => JSON.parse(JSON.stringify(MOVE_ITEMS)), save: () => {} }) {
  const posts = [];
  const doc = { activeElement: null, listeners: {}, addEventListener(t, f) { (this.listeners[t] ||= []).push(f); }, removeEventListener(t, f) { this.listeners[t] = (this.listeners[t] || []).filter(x => x !== f); } };
  const pane = new FakeEl('div'); pane.ownerDoc = doc;
  let mount, onOpen;
  const SidePanel = { register(d) { mount = d.mount; onOpen = d.onOpen; }, setBadge() {}, isOpen: () => true, enabled: () => true, explainFailure: async (s) => `HTTP ${s}` };
  const fetchMock = async (url, opts) => {
    const json = (o) => ({ ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => o });
    if (opts && opts.method === 'POST') { const { keys } = JSON.parse(opts.body); posts.push(keys); server.save(keys); return json({ ok: true }); }
    return json({ lists: [{ project: 'a' }, { project: 'b' }], items: server.items(), counts: { open: 4 } });
  };
  const ctx = vm.createContext({ console, document: doc, SidePanel, fetch: fetchMock, localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    CSS: { escape: (s) => s }, setInterval: () => 0, clearInterval() {}, setTimeout: () => 0, clearTimeout() {}, Date, Math });
  ctx.globalThis = ctx;
  for (const f of ['todo-groups.js', 'todo-panel.js']) vm.runInContext(fs.readFileSync(path.join(ROOT, 'public', f), 'utf8'), ctx, { filename: f });
  const tick = () => new Promise(r => setImmediate(r));
  await tick();
  mount(pane); onOpen(); await tick(); await tick();
  const body = pane.querySelector('.todo-body');
  const li = (key) => body.querySelector(`.todo-item[data-key="${key}"]`);
  const section = (project, sec) => body.querySelectorAll('.todo-group').find(g => g.dataset.project === project).children.find(c => c.dataset.sec === sec);
  const keysOf = (project, sec) => section(project, sec).children[1].querySelectorAll(':scope > .todo-item').map(x => x.dataset.key);
  const key = (el, e) => body.listeners.keydown.forEach(f => f({ altKey: true, preventDefault() {}, target: el, ...e }));
  return { posts, doc, body, li, keysOf, key, tick };
}

test('Alt+Up/Down moves an item inside its own part and group, never into another part or musician; saved order reflects the move', async () => {
  const { posts, li, keysOf, key, tick } = await setupPanel();
  assert.deepEqual(keysOf('b', 'open'), ['b/b1', 'b/b2']);
  key(li('b/b1'), { key: 'ArrowDown' });
  await tick(); await tick();
  assert.deepEqual(posts, [['a/a1', 'b/b2', 'a/a2', 'b/b1', 'a/a3', 'b/b3']]);
  assert.deepEqual(keysOf('b', 'open'), ['b/b2', 'b/b1']);
  // Edges: no move out of the part (to the done section) nor out of the group.
  key(li('b/b1'), { key: 'ArrowDown' });
  key(li('b/b2'), { key: 'ArrowUp' });
  key(li('a/a2'), { key: 'ArrowDown' });
  key(li('a/a1'), { key: 'ArrowUp' });
  key(li('a/a3'), { key: 'ArrowUp' });
  await tick(); await tick();
  assert.equal(posts.length, 1, 'no save for a move that does not happen');
  assert.deepEqual(keysOf('a', 'open'), ['a/a1', 'a/a2']);
  assert.deepEqual(keysOf('a', 'done'), ['a/a3']);
  assert.deepEqual(keysOf('b', 'done'), ['b/b3']);
});

test('dragging with the mouse past the edges of a group keeps the item in its own part; the order saved is the dropped one', async () => {
  const { posts, doc, body, li, keysOf, tick } = await setupPanel();
  const fire = (t, e) => (t === 'pointerdown' ? body.listeners.pointerdown : doc.listeners[t]).forEach(f => f({ pointerId: 1, button: 0, pointerType: 'mouse', preventDefault() {}, ...e }));
  const drag = async (el, ys) => {
    fire('pointerdown', { target: el, clientX: 0, clientY: 5 });
    for (const y of ys) fire('pointermove', { clientX: 0, clientY: y });
    fire('pointerup', {});
    await tick(); await tick();
  };
  // Far above everything (the first musician's group is above): stays in b open.
  await drag(li('b/b2'), [-500, -400]);
  assert.deepEqual(keysOf('b', 'open'), ['b/b2', 'b/b1']);
  assert.deepEqual(keysOf('a', 'open'), ['a/a1', 'a/a2']);
  assert.deepEqual(posts.at(-1), ['a/a1', 'b/b2', 'a/a2', 'b/b1', 'a/a3', 'b/b3']);
  // Far below (the done section and other groups lie there): stays in b open, at the end.
  await drag(li('b/b2'), [20, 24, 400]);
  assert.deepEqual(keysOf('b', 'open'), ['b/b1', 'b/b2']);
  assert.deepEqual(keysOf('b', 'done'), ['b/b3']);
  assert.equal(posts.length, 2);
  assert.deepEqual(posts.at(-1), ['a/a1', 'b/b1', 'a/a2', 'b/b2', 'a/a3', 'b/b3']);
});

// A page reload = a brand new panel. The server double returns the items in
// the order of the last keys posted; that the real server keeps and serves
// that order is proven by _test_todo_order.mjs.
test('the order moved by keyboard and by mouse is the one shown after a page reload, each item still in its part and musician', async () => {
  const items = Object.freeze([...MOVE_ITEMS, mkItem('a', 'a4', 'done')]);
  const keyOf = (i) => `${i.project}/${i.id}`;
  let saved = items.map(keyOf); // the stored order: genuinely mutable server state
  const server = {
    items: () => saved.map(k => ({ ...items.find(i => keyOf(i) === k) })),
    save: (keys) => { saved = [...keys]; },
  };
  const first = await setupPanel(server);
  first.key(first.li('b/b1'), { key: 'ArrowDown' });
  await first.tick(); await first.tick();
  const fire = (type, e) => (type === 'pointerdown' ? first.body.listeners.pointerdown : first.doc.listeners[type]).forEach(f => f({ pointerId: 1, button: 0, pointerType: 'mouse', preventDefault() {}, ...e }));
  fire('pointerdown', { target: first.li('a/a2'), clientX: 0, clientY: 15 });
  fire('pointermove', { clientX: 0, clientY: -400 });
  fire('pointerup', {});
  await first.tick(); await first.tick();

  const reloaded = await setupPanel(server);
  assert.deepEqual(reloaded.keysOf('a', 'open'), ['a/a2', 'a/a1']);
  assert.deepEqual(reloaded.keysOf('b', 'open'), ['b/b2', 'b/b1']);
  assert.deepEqual(reloaded.keysOf('a', 'done'), ['a/a3', 'a/a4']);
  assert.deepEqual(reloaded.keysOf('b', 'done'), ['b/b3']);
});
