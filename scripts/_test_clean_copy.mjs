#!/usr/bin/env node
// Clean copy-paste of the dashboard's text (0.186.0).
// User request (2026-11-19): « orchestrateur : les copiers collers souvent
// gardent la couleur de la police et du fond (ce qui est un problème) mais ne
// gardent pas les numérotations de paragraphes ou les puces de paragraphes (ce
// qui est aussi un problème). Corriges ».
//
// Checks the real public/clean-copy.js: the HTML put in the clipboard has no
// colour, background, font, class or theme attribute and keeps headings, bold,
// numbered and bulleted lists (nested, with their start number), tables, links
// and code; the plain text has « 1. » numbers, « - » bullets, indented
// sub-lists, table rows and verbatim code. Also checks that mdToHtml keeps the
// number of a list resumed after a paragraph, and that index.html loads the module.

import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

let pass = 0, fail = 0;
const ok = (c, l, extra) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}${c || extra === undefined ? '' : ` — ${extra}`}`); };

const ctx = vm.createContext({ console });
vm.runInContext(read('public/clean-copy.js'), ctx, { filename: 'public/clean-copy.js' });
const C = ctx.CleanCopy;

// What a browser puts in a selection of a dark-theme bubble: inline styles,
// classes, buttons, data attributes.
const THEMED = '<div class="cv-bubble is-conductor" style="color: rgb(255, 176, 0); background-color: rgb(10, 10, 10);">'
  + '<div class="cv-head"><span class="cv-who">chef</span><button class="cv-tts-btn">🔊 écouter</button></div>'
  + '<div class="cv-body" style="font-family: &quot;Chakra Petch&quot;; font-size: 14px;">'
  + '<h2 style="color: rgb(255, 200, 80);">Bilan</h2>'
  + '<p style="color: rgb(255,176,0)">Texte <strong class="x" style="color:red">gras</strong> et <em>italique</em>, '
  + '<a class="idref" href="#" data-id="t-1">t-1</a>, <a href="https://example.org/doc" style="color:cyan" target="_blank" rel="noopener">la doc</a>.</p>'
  + '<ol style="color:#fff" class="lst"><li style="background:#000">Premier<ul><li>sous-puce A</li><li>sous-puce B</li></ul></li>'
  + '<li>Second</li><li>Troisième</li></ol>'
  + '<ul><li>puce 1</li><li>puce 2</li></ul>'
  + '<table class="t" style="border-color:#333"><thead><tr><th>Suite</th><th>État</th></tr></thead><tbody><tr><td bgcolor="#222">a</td><td><font color="red">ok</font></td></tr></tbody></table>'
  + '<pre class="lang-js" style="background:#111"><code class="lang-js">const x = 1;\n  if (x &lt; 2) go();\n\nend();</code></pre>'
  + '<div data-nocopy="">ne pas copier</div><span style="display:none" data-cc-hidden="">caché</span>'
  + '</div></div>';

console.log('1. HTML propre : aucune couleur, aucun style, aucune classe');
const h = C.cleanHtml(THEMED);
ok(!/style=|class=|color|background|bgcolor|font-|<font|data-|target=|rel=/i.test(h), 'aucun style, couleur, fond, police, classe ni attribut du thème', h);
ok(!/<button|écouter|ne pas copier|caché/.test(h), 'boutons, chrome marqué et éléments cachés retirés', h);
ok(/<h2>Bilan<\/h2>/.test(h) && /<strong>gras<\/strong>/.test(h) && /<em>italique<\/em>/.test(h), 'titre, gras, italique gardés', h);
ok(/<a href="https:\/\/example\.org\/doc">la doc<\/a>/.test(h) && !/href="#"/.test(h) && /t-1/.test(h), 'lien absolu gardé, lien interne réduit à son texte', h);

console.log('2. Listes numérotées et à puces, imbrication, en HTML');
ok(/<ol><li>Premier<ul><li>sous-puce A<\/li><li>sous-puce B<\/li><\/ul><\/li><li>Second<\/li><li>Troisième<\/li><\/ol>/.test(h), 'liste numérotée avec sous-liste à puces', h);
ok(/<ul><li>puce 1<\/li><li>puce 2<\/li><\/ul>/.test(h), 'liste à puces', h);
ok(/<ol start="4">/.test(C.cleanHtml('<ol start="4" style="x"><li>d</li></ol>')), 'numéro de départ gardé (start)');
ok(!/start/.test(C.cleanHtml('<ol start="1"><li>a</li></ol>')), 'start=1 inutile retiré');

console.log('3. Tableau et code en HTML');
ok(/<table><thead><tr><th>Suite<\/th><th>État<\/th><\/tr><\/thead><tbody><tr><td>a<\/td><td>ok<\/td><\/tr><\/tbody><\/table>/.test(h), 'tableau gardé, sans couleur', h);
ok(h.includes('<pre><code>const x = 1;\n  if (x &lt; 2) go();\n\nend();</code></pre>'), 'code intact (espaces, lignes vides, < échappé)', h);
ok(/colspan="2"/.test(C.cleanHtml('<table><tr><td colspan="2" style="x">a</td></tr></table>')), 'colspan gardé');

console.log('4. Texte brut : numéros, puces, indentation');
const t = C.toText(h);
const lines = t.split('\n');
const has = (l) => lines.includes(l);
ok(has('Bilan'), 'titre seul sur sa ligne', t);
ok(lines.some((l) => /^Texte gras et italique, t-1, la doc \(https:\/\/example\.org\/doc\)\.$/.test(l)), 'paragraphe avec l’adresse du lien', t);
ok(has('1. Premier') && has('   - sous-puce A') && has('   - sous-puce B') && has('2. Second') && has('3. Troisième'), 'numéros 1. 2. 3. et sous-puces indentées', t);
ok(has('- puce 1') && has('- puce 2'), 'puces « - »', t);
ok(has('Suite | État') && has('a | ok'), 'lignes du tableau', t);
ok(t.includes('const x = 1;\n  if (x < 2) go();\n\nend();'), 'code verbatim (indentation et ligne vide gardées)', t);
ok(!/écouter|ne pas copier|caché|<\/?[a-z]|&lt;|&amp;/.test(t), 'ni chrome, ni balise, ni entité', t);
ok(/- puce 2\n\nSuite \| État/.test(t), 'ligne vide avant le tableau', t);
ok(C.toText('<ol start="7"><li>sept</li><li>huit</li></ol>') === '7. sept\n8. huit', 'numérotation qui part de start');
ok(C.toText('<ol><li>a<ol><li>a1</li><li>a2</li></ol></li><li>b</li></ol>') === '1. a\n   1. a1\n   2. a2\n2. b', 'listes numérotées imbriquées', C.toText('<ol><li>a<ol><li>a1</li><li>a2</li></ol></li><li>b</li></ol>'));
ok(C.toText('<ul><li><p>para</p></li><li>x</li></ul>').split('\n').filter(Boolean).join('|') === '- para|- x', 'paragraphe dans un item');
ok(C.toText('<p>un</p><p>deux</p>') === 'un\n\ndeux', 'paragraphes séparés par une ligne vide');
ok(C.toText('a<br>b') === 'a\nb', 'saut de ligne');

console.log('5. Robustesse');
ok(C.cleanHtml('<p>a<script>alert(1)</script>b</p>') === '<p>ab</p>', 'script retiré avec son contenu');
ok(C.cleanHtml('<p>a <img src=x onerror=alert(1)> b</p>') === '<p>a  b</p>', 'image et attribut on* retirés');
ok(C.cleanHtml('<a href="javascript:alert(1)">x</a>') === 'x', 'lien javascript: réduit au texte');
ok(C.cleanHtml('<p>non fermé <strong>gras') === '<p>non fermé <strong>gras</strong></p>', 'balises refermées');

console.log('6. Côté page');
ok(/<script src="\.\/clean-copy\.js[^"]*"><\/script>/.test(read('public/index.html')), 'index.html charge clean-copy.js');
const src = read('public/clean-copy.js');
ok(/addEventListener\("copy", onCopy, true\)/.test(src) && /setData\("text\/html"/.test(src) && /setData\("text\/plain"/.test(src), 'copie interceptée : text/html et text/plain réécrits');
ok(/input, textarea/.test(src) && /\.xterm/.test(src), 'champs de saisie et terminal gardent la copie du navigateur');

console.log('7. mdToHtml garde la numérotation d’une liste reprise');
const app = read('public/app.js');
const i = app.indexOf('function mdToHtml(');
const fn = app.slice(i, app.indexOf('\n}\n', i) + 2);
const escLine = app.split('\n').find((l) => l.startsWith('const esc = '));
vm.runInContext(`${escLine}\n${fn}\nglobalThis.mdToHtml = mdToHtml;`, ctx);
const md = ctx.mdToHtml('1. un\n2. deux\n\nUn paragraphe.\n\n3. trois\n4. quatre', { html: false, idrefs: false });
ok(/<ol start="3">/.test(md) && C.toText(C.cleanHtml(md)).includes('3. trois\n4. quatre'), 'liste reprise après un paragraphe : 3. et 4.', md);

console.log(`\n${pass} OK, ${fail} KO`);
process.exit(fail ? 1 : 0);
