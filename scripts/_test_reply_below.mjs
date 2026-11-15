#!/usr/bin/env node
// « ↩ répondre » sits UNDER each message, on the web dashboard and in the
// Android app (0.180.4).
// User request (2026-11-15): « Orchestrateur : répondre doit être en-dessous
// des messages ».
//
// Reads the shipped client code: the chef bubble template of public/app.js,
// the reply rules of public/styles.css, and the chat bubble of the Android app
// (ui/fleet/MainPane.kt). The browser check `reply-below` measures the real
// rendering (desktop and phone).

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

let pass = 0, fail = 0;
const ok = (c, l) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}`); };

console.log('1. Tableau de bord web : bulle du chef');
{
  const app = read('public/app.js');
  const start = app.indexOf('<div class="cv-bubble is-conductor${qCls}');
  ok(start > 0, 'gabarit de la bulle du chef trouvé');
  const end = app.indexOf('</div>`;', start);
  const tpl = app.slice(start, end);
  const byline = tpl.slice(tpl.indexOf('<div class="cv-byline">'), tpl.indexOf('</div>', tpl.indexOf('<div class="cv-byline">')));
  ok(!/cv-reply-btn/.test(byline), '« répondre » n’est plus dans l’en-tête de la bulle');
  const body = tpl.indexOf('<div class="cv-body md">');
  const reply = tpl.indexOf('class="cv-reply-btn"');
  ok(body > 0 && reply > body, '« répondre » vient après le texte du message');
  ok(reply > tpl.indexOf('${langOrig}'), '« répondre » vient aussi après l’original d’une réponse reformulée');
  ok(/<div class="cv-actions">\s*<button class="cv-reply-btn" data-reply-idx="\$\{idx\}"/.test(tpl), '« répondre » dans le pied de bulle `.cv-actions`, index de la bulle gardé');
  ok((app.match(/class="cv-reply-btn"/g) || []).length === 1, 'un seul bouton « répondre » par bulle du chef');
}

console.log('2. Tableau de bord web : visible au clavier, au toucher, sur téléphone');
{
  const css = read('public/styles.css');
  const rules = [...css.matchAll(/([^{}]*\.cv-reply-btn[^{}]*)\{([^}]*)\}/g)];
  ok(rules.length > 0 && rules.every(r => !/opacity:\s*0\s*;/.test(r[2])), 'aucune règle ne masque « répondre » hors survol');
  ok(rules.every(r => !/\.cv-byline/.test(r[1])), 'plus aucune règle de « répondre » dans l’en-tête');
  ok(/@media \(pointer: coarse\) \{\s*\.cv-actions \.cv-reply-btn \{ min-height: 44px;/.test(css), 'cible de 44 px sur écran tactile');
  ok(/\.cv-actions \.cv-reply-btn:focus-visible/.test(css), 'focus clavier visible');
}

console.log('3. App Android : sous la bulle (parité)');
{
  const kt = read('android/app/src/main/java/com/orchestrateur/ui/fleet/MainPane.kt');
  const s = kt.indexOf('private fun ChatBubble(');
  const e = kt.indexOf('\n}\n', s);
  const bubble = kt.slice(s, e);
  const markdown = bubble.indexOf('Markdown(msg.text)');
  const chefFooter = bubble.indexOf('ChefBubbleFooter(msg, onReply)');
  const otherFooter = bubble.indexOf('FooterAction("↩ répondre")');
  ok(markdown > 0 && chefFooter > markdown && otherFooter > markdown, 'pied de bulle (« répondre ») placé après le contenu de la bulle');
  const label = bubble.indexOf('Text(\n                label,');
  ok(label > 0 && !/répondre/.test(bubble.slice(label, markdown).replace(/\/\/[^\n]*/g, '')), 'aucun « répondre » au-dessus de la bulle');
  const fs2 = kt.indexOf('private fun ChefBubbleFooter(');
  const footer = kt.slice(fs2, kt.indexOf('\n}\n', fs2));
  ok(/FooterAction\("↩ répondre"\) \{ onReply\(msg\) \}/.test(footer), 'pied de la bulle du chef : « ↩ répondre »');
  ok(/heightIn\(min = 36\.dp\)\.clickable\(onClick = onClick\)/.test(kt), 'action du pied de bulle : cible tactile ≥ 36 dp');
  const parity = read('docs/ANDROID-PARITY.md');
  ok(/sous chaque message/.test(parity) && /suite:_test_reply_below\.mjs/.test(parity), 'ligne de parité Android à jour');
}

console.log(`\n${pass} OK, ${fail} KO`);
process.exit(fail ? 1 : 0);
