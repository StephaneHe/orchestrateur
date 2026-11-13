// User requirement 2026-11-13: « application et web orchestrator : pouvoir
// filtrer les messages par musicien ». Rules of public/chat-filter.js (web) and
// their Android mirror data/ChatFilterRule.kt (same cases, JVM test
// ChatFilterRuleTest).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
await import(pathToFileURL(path.join(ROOT, 'public', 'chat-filter.js')).href);
const CF = globalThis.ChatFilter;

let pass = 0, fail = 0;
const ok = (cond, label) => { if (cond) { pass++; console.log('  ok  ' + label); } else { fail++; console.log('  KO  ' + label); } };

console.log('1. rules of the filter');
const chat = Object.freeze([
  { role: 'user', text: 'Bonjour chef', ts: 1 },
  { role: 'reflection', events: [], ts: 2 },
  { role: 'missions', items: [{ name: 'alpha' }, { name: 'beta' }], ts: 3 },
  { role: 'conductor', text: 'Je lance alpha et beta', ts: 4 },
  { role: 'results', items: [{ source: 'alpha', outcome: 'done' }, { source: 'beta', outcome: 'failed' }], ts: 5 },
  { role: 'conductor', text: 'Point', taking: [{ source: 'beta', outcome: 'failed' }], ts: 6 },
  { role: 'question', source: 'alpha', text: 'Laquelle ?', ts: 7 },
  { role: 'callback', source: 'beta', text: 'info', ts: 8 },
  { role: 'user', text: '[NEEDS_CHEF_INPUT_FROM:alpha] faut-il ?', ts: 9 },
  { role: 'user', text: '@beta relance les tests', ts: 10 },
  { role: 'user', text: '@betamax autre', ts: 11 },
  { role: 'user', text: 'msg', source: 'shortcut→alpha', ts: 12 },
]);

const all = CF.apply(chat, '');
ok(all.length === chat.length && all.every((r, i) => r.idx === i && r.entry === chat[i]), 'no filter: whole thread, same entries');

const a = CF.apply(chat, 'alpha');
ok(JSON.stringify(a.map(r => r.idx)) === JSON.stringify([2, 4, 6, 8, 11]), 'alpha: missions, basket, question, relay, shortcut (indices of the full thread)');
ok(a[0].entry.items.length === 1 && a[0].entry.items[0].name === 'alpha', 'alpha: missions block keeps only its line');
ok(a[1].entry.items.length === 1 && a[1].entry.items[0].source === 'alpha', 'alpha: basket keeps only its card');
ok(chat[2].items.length === 2 && chat[4].items.length === 2, 'entries never mutated (copies)');

const b = CF.apply(chat, 'BETA');
ok(JSON.stringify(b.map(r => r.idx)) === JSON.stringify([2, 4, 5, 7, 9]), 'beta (any case): missions, basket, chef reply taking it, callback, @beta — not @betamax');

ok(CF.apply(chat, 'gamma').length === 0, 'unknown musician: nothing');
ok(CF.entryFor({ role: 'reflection' }, 'alpha') === null, 'chef activity hidden while filtering');
ok(CF.entryFor({ role: 'user', text: 'je parle de alpha' }, 'alpha') === null, 'free text never attributes (no guess)');
ok(CF.entryFor({ role: 'user', text: '[NEEDS_CHEF_INPUT_FROM:a.b] x' }, 'a.b') !== null
  && CF.entryFor({ role: 'user', text: '[NEEDS_CHEF_INPUT_FROM:axb] x' }, 'a.b') === null, 'name with a dot is matched literally');

const ch = CF.choices(['chef', 'zeta', 'Alpha', 'beta', 'zeta'], 'chef');
ok(JSON.stringify(ch) === JSON.stringify(['Alpha', 'beta', 'zeta']), 'selector: chef excluded, unique, sorted');

console.log('2. wiring of the dashboard');
const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
ok(/id="cv-filter"/.test(html) && /id="cv-filter-select"/.test(html) && /id="cv-filter-clear"/.test(html), 'bar, selector and « Tout afficher » in index.html');
ok(html.indexOf('chat-filter.js') > 0 && html.indexOf('chat-filter.js') < html.indexOf('./app.js'), 'chat-filter.js loaded before app.js');
const app = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
ok(/ChatFilter\.apply\(this\.chat, filter\)/.test(app), 'renderMainPane applies the filter');
ok(/localStorage\.setItem\("chat\.filter"/.test(app), 'choice remembered per browser');

console.log('3. Android mirror');
const kt = path.join(ROOT, 'android', 'app', 'src', 'main', 'java', 'com', 'orchestrateur', 'ui', 'fleet', 'ChatFilterRule.kt');
ok(fs.existsSync(kt), 'ui/fleet/ChatFilterRule.kt exists');
const ktTest = path.join(ROOT, 'android', 'app', 'src', 'test', 'java', 'com', 'orchestrateur', 'ui', 'fleet', 'ChatFilterRuleTest.kt');
ok(fs.existsSync(ktTest), 'JVM test ChatFilterRuleTest exists');

console.log(`\n${pass} ok, ${fail} KO`);
process.exit(fail ? 1 : 0);
