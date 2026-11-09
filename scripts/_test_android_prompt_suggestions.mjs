#!/usr/bin/env node
// User request (2026-11-09): « Rajoutes ces promptes comme suggestion que je
// peux valider ou non sur la page Models » — Android part (app 1.7.0, agreed
// with « oui » the same day; the web and the server are covered by
// _test_prompt_suggestions.mjs). Static check, no Gradle: the pure rules live in
// android/.../ui/models/SlotSuggestions.kt and are covered by the JVM test
// SlotSuggestionsTest. Same routes as the web, no server change.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const ok = (c, l) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}`); };
const read = (p) => { try { return fs.readFileSync(path.join(ROOT, p), 'utf8'); } catch { return ''; } };

const M = 'android/app/src/main/java/com/orchestrateur/ui/models/';
const rules = read(M + 'SlotSuggestions.kt');
const prompts = read(M + 'SlotPrompts.kt');
const views = read(M + 'SlotPromptViews.kt');
const state = read(M + 'ModelsState.kt');
const steps = read(M + 'StepsTab.kt');
const data = read(M + 'ModelsData.kt');
const jvm = read('android/app/src/test/java/com/orchestrateur/ui/models/SlotSuggestionsTest.kt');
const web = read('public/models.js');

// Same API as the web.
ok(/suggestions = parseSuggestionsMeta\(j\.o\("suggestions"\)\)/.test(data), 'GET /api/model-routing → suggestions is read');
ok(/getJson\("\/api\/model-routing\/\$\{enc\(e\.slot\)\}\/suggestions"\)/.test(state), 'detail by GET /api/model-routing/:task/suggestions');
ok(/postJson\("\/api\/model-routing\/\$\{enc\(e\.slot\)\}\/suggestion", suggestionBody\(/.test(state)
  && /postJson\("\/api\/model-routing\/\$\{enc\(u\.slot\)\}\/suggestion", suggestionBody\(u\.pos, "undo"\)\)/.test(state),
  'decisions and undo by POST /api/model-routing/:task/suggestion');

// Same rules as the web: pending + existing placement only.
ok(/suggOf\(r, slot, pos\)\?\.status == "pending" && pos in positionsOf\(r, slot\)/.test(rules)
  && /suggOf\(slot, pos\)\?\.status === "pending" && positionsOf\(slot\)\.includes\(pos\)/.test(web),
  'a second or relecture suggestion shows only with a second model (same rule as the web)');
ok(/Tag\("suggestion", Palette\.StUnread\)/.test(views) && /"écrit pour \$it"/.test(prompts), 'button: « suggestion » badge and « écrit pour X »');

// Editor: text (editable), why, sources, Valider / Refuser, replace confirmation, history.
ok(/Texte suggéré \(modifiable avant de valider\)/.test(views) && /s\.why/.test(views) && /Sources \(/.test(views), 'editor: editable text, justification, sources');
ok(/"Valider la suggestion"/.test(views) && /"Refuser"/.test(views), 'Valider la suggestion and Refuser');
ok(/"Remplacer mon prompt"/.test(views) && /"Garder mon prompt"/.test(views) && /validateNeedsReplace\(r, e\)/.test(state)
  && /needsReplaceFromServer\(res\.code, res\.json\)/.test(state), 'an existing different prompt is replaced only after « Remplacer mon prompt »');
ok(/Historique des décisions sur les suggestions/.test(views), 'decision history in the editor');
ok(/sugg != null && suggText != sugg\.text/.test(prompts), 'an edited suggestion counts as unsaved (asked before discarding)');

// Undo for 10 seconds.
ok(/const val UNDO_MS = 10_000L/.test(rules) && /const UNDO_MS = 10000;/.test(web), 'Annuler offered 10 s, like the web');
ok(/SuggUndoBar\(st, Modifier\.align\(Alignment\.BottomCenter\)\)/.test(steps) && /PillButton\("Annuler"\) \{ scope\.launch \{ st\.undoSuggestion/.test(views), 'undo bar on the steps tab');

// Filter, without any count.
ok(/Checkbox\(only/.test(steps) && /SUGG_FILTER/.test(steps) && !/\d/.test((rules.match(/const val SUGG_FILTER = "([^"]*)"/) || [])[1] ?? '0'),
  'filter « seulement les cases avec une suggestion en attente », no number');
ok(/nodeVisible\(r, p, it, only\)/.test(steps) && /tabMark\(r, it\.id, only\)/.test(steps) && /SUGG_EMPTY/.test(steps), 'filter hides cards, marks tabs with a dot, says when empty');

for (const t of ['badgeOnlyForPendingSuggestionOfAnExistingPlacement', 'secondAndRelectureSuggestionsNeedASecondModel',
  'writtenForOnlyWhenTheModelDiffers', 'detailHasTextWhySourcesAndOnlyThisPlacementsHistory',
  'editedSuggestionIsUnsavedTextAndExistingPromptAsksToReplace', 'requestBodiesForValidateRefuseAndUndo',
  'decisionTextsAndUndoDelayLikeTheWeb', 'filterKeepsOnlyCasesWithAPendingSuggestionWithoutACount'])
  ok(new RegExp(`fun ${t}\\(`).test(jvm), `JVM test SlotSuggestionsTest#${t}`);

const gradle = read('android/app/build.gradle.kts');
const vc = Number((gradle.match(/versionCode = (\d+)/) || [])[1]);
const vn = (gradle.match(/versionName = "([^"]+)"/) || [])[1] || '';
ok(vc >= 35 && /^1\.(\d+)\./.test(vn) && Number(vn.split('.')[1]) >= 7, `app version at least 1.7.0 / versionCode 35 (${vn} / ${vc})`);

const row = read('docs/USER_REQUIREMENTS.md').split('\n').find(l => l.startsWith('| 2026-11-09') && l.includes('Rajoutes ces promptes comme suggestion'));
ok(!!row && row.includes('suite:_test_android_prompt_suggestions.mjs'), 'USER_REQUIREMENTS.md traces the request with suite:_test_android_prompt_suggestions.mjs');

console.log(`\n${pass} ok, ${fail} ko`);
process.exit(fail ? 1 : 0);
