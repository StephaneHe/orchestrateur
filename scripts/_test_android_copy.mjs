#!/usr/bin/env node
// User request (2026-11-07): « il faudrait que je puisse faire des copies collers
// depuis l'application Orchestrateur » (a chef message to forward could not be
// copied in the Android app). Android only, app 1.5.0: every message text is
// selectable by long press (Android's own copy menu), every message has a
// « ⧉ copier » button that copies it as readable text, and the composer accepts
// a paste. Static check, no Gradle: the pure conversion lives in
// android/.../ui/fleet/CopyText.kt and is covered by the JVM test CopyTextTest.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const ok = (c, l) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}`); };
const read = (p) => { try { return fs.readFileSync(path.join(ROOT, p), 'utf8'); } catch { return ''; } };

const A = 'android/app/src/main/java/com/orchestrateur/ui/fleet/';
const copy = read(A + 'CopyText.kt');
const md = read(A + 'Markdown.kt');
const pane = read(A + 'MainPane.kt');
const jvm = read('android/app/src/test/java/com/orchestrateur/ui/fleet/CopyTextTest.kt');

// Selection
ok(/SelectionContainer \{ MarkdownBlocks\(/.test(md), 'every Markdown text (chef, musician, question, panels) is selectable');
ok(/SelectionContainer \{\s*Text\(msg\.text/.test(pane), 'a user message is selectable');
// Since app 1.8.0 the body is rendered by Markdown(), whose blocks sit in a SelectionContainer (checked above).
ok((/SelectionContainer \{ Text\(body/.test(pane) || /\bMarkdown\(body\b/.test(pane)) && /SelectionContainer \{ MarkdownBlocks\(/.test(md),
  'a result card body is selectable');
ok(!/onLongClick = \{ showMenu = true \}/.test(pane), 'no long-press menu on a bubble steals the selection gesture');
ok(/ClickableText\(/.test(md), 'links and identifiers stay tappable inside the selection');

// Copy button
ok(/internal fun CopyButton\(src: String, html: Boolean = true/.test(copy) && /clipboard\.setText\(AnnotatedString\(CopyText\.of\(src, html\)\)\)/.test(copy),
  'CopyButton puts CopyText.of(message) on the clipboard');
ok(/"✓ copié"/.test(copy), 'the button confirms the copy on every Android version');
ok(/CopyButton\(msg\.text\)\s*\n\s*TtsButton/.test(pane), 'chef replies have « copier »');
ok(/CopyButton\(msg\.text, html = !isUser\)/.test(pane), 'user and musician messages have « copier », user text never read as HTML');
ok((pane.match(/CopyButton\(msg\.text\)/g) || []).length >= 3, 'musician questions (open and answered) have « copier »');
ok(/CopyButton\(b\.text\.trim\(\)\)/.test(pane), 'musician panel text has « copier »');
ok(/FooterAction\("↩ répondre"\)/.test(pane) && /FooterAction\("✎ éditer et renvoyer"\)/.test(pane), 'reply and edit moved from the long-press menu to the footer');

// Conversion, tested on the JVM
ok(/IdLinks\.strip\(src\)/.test(copy) && /is MdBlock\.Table -> table\(b\)/.test(copy) && /is MdBlock\.Code -> b\.text/.test(copy),
  'CopyText strips [[…]] marks, keeps tables and code verbatim');
for (const t of ['chefReplyBecomesReadableText', 'noMarkdownMarksAndNoIdentifierBrackets', 'identifierWithUnderscoresIsNotReadAsEmphasis', 'codeBlockIsVerbatim', 'userPromptIsNotReadAsHtml']) {
  ok(new RegExp(`fun ${t}\\(`).test(jvm), `JVM test CopyTextTest#${t}`);
}

// Paste in the composer: a plain OutlinedTextField/TextField (Android's paste menu), never readOnly.
const fleet = read(A + 'FleetScreen.kt');
ok(/(OutlinedTextField|BasicTextField|TextField)\(/.test(fleet) && !/readOnly = true/.test(fleet), 'the composer is an editable text field (long press → « Coller »)');

const gradle = read('android/app/build.gradle.kts');
const vc = Number((gradle.match(/versionCode = (\d+)/) || [])[1]);
const vn = (gradle.match(/versionName = "([^"]+)"/) || [])[1] || '';
ok(vc >= 33 && /^1\.(\d+)\./.test(vn) && Number(vn.split('.')[1]) >= 5, `app version at least 1.5.0 / versionCode 33 (${vn} / ${vc})`);

const row = read('docs/USER_REQUIREMENTS.md').split('\n').find(l => l.startsWith('| 2026-11-07') && l.includes("il faudrait que je puisse faire des copies collers depuis l'application Orchestrateur"));
ok(!!row && row.includes('suite:_test_android_copy.mjs'), 'USER_REQUIREMENTS.md traces the request verbatim with suite:_test_android_copy.mjs');

console.log(`\n${pass} ok, ${fail} ko`);
process.exit(fail ? 1 : 0);
