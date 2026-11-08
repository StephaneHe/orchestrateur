#!/usr/bin/env node
// User request (2026-11-08): « Je veux pouvoir associer un prompt specific a
// chaque modele, meme s'il y en a plus d'un sur une etape, chacun doit pouvoir
// avoir un prompt separe. S'il y a deux, dont un utilse deux fois, il faut donc
// qu'il y ai 3 prompts distincts. Il faut que graphiquement l'ui soit claire et
// facile d'acces et de comprehension pour l'edition des prompts au niveau de
// chaque modele / etape » — Android part (app 1.6.0; the web and the engine are
// covered by _test_slot_prompts.mjs). Static check, no Gradle: the pure rules
// live in android/.../ui/models/SlotPrompts.kt and are covered by the JVM test
// SlotPromptsTest; the timeline trace by JournalTurnsTest.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const ok = (c, l) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}`); };
const read = (p) => { try { return fs.readFileSync(path.join(ROOT, p), 'utf8'); } catch { return ''; } };

const M = 'android/app/src/main/java/com/orchestrateur/';
const rules = read(M + 'ui/models/SlotPrompts.kt');
const views = read(M + 'ui/models/SlotPromptViews.kt');
const state = read(M + 'ui/models/ModelsState.kt');
const steps = read(M + 'ui/models/StepsTab.kt');
const data = read(M + 'ui/models/ModelsData.kt');
const journal = read(M + 'data/JournalTurns.kt');
const frise = read(M + 'ui/fleet/DetailExtras.kt');
const jvm = read('android/app/src/test/java/com/orchestrateur/ui/models/SlotPromptsTest.kt');
const jvmJournal = read('android/app/src/test/java/com/orchestrateur/data/JournalTurnsTest.kt');

// Same API as the web, no server change.
ok(/slotPrompts = parseSlotPrompts\(j\.o\("slotPrompts"\)\)/.test(data), 'GET /api/model-routing → slotPrompts is read');
ok(/putJson\("\/api\/model-routing\/\$\{enc\(e\.slot\)\}\/prompt", promptBody\(e\.pos, e\.text\)\)/.test(state), 'saved by PUT /api/model-routing/:task/prompt {position, text}');
ok(/val POSITIONS = listOf\("principal", "second", "relecture"\)/.test(rules) && /if \(r\.assignments\[slot\]\?\.second != null\) POSITIONS else POSITIONS\.take\(1\)/.test(rules),
  'placements keyed by position: principal, plus second and relecture with a second model');

// Under each step and variant: one button per placement.
ok(/SlotPromptButtons\(st, slotId\)/.test(steps) && /SlotEditor\(st, vid, /.test(steps), 'buttons under every step and every variant (SlotEditor)');
ok(/"＋ ajouter un prompt"/.test(rules) && /📝 prompt défini « \$\{promptPreview\(p\.text\)\} »/.test(rules), 'button: preview, or « ＋ ajouter un prompt »');
ok(/⚠ écrit pour \$it/.test(rules), 'button: « ⚠ écrit pour X » when the model changed');

// Full-screen editor, nothing lost without confirmation, Android back included.
ok(/usePlatformDefaultWidth = false/.test(views) && /Modifier\.fillMaxSize\(\)/.test(views), 'full-screen editor');
ok(/editorWhere\(r, e\.slot, e\.pos\)/.test(views) && /"Pipeline" to/.test(rules) && /"Emplacement" to/.test(rules) && /"Model" to/.test(rules), 'editor header: pipeline, step, placement, model');
ok(/PillButton\("Annuler"/.test(views) && /"Enregistrer"/.test(views), 'Enregistrer and Annuler');
ok(/Dialog\(onDismissRequest = close/.test(views) && /val close = \{ st\.edit = st\.edit\?\.let\(::requestClose\) \}/.test(views),
  'back, ✕ and Annuler all go through requestClose (asks when text would be lost)');
ok(/"Abandonner les modifications"/.test(views) && /"Continuer l’édition"/.test(views), 'discard asked, editing can go on');
ok(/Votre texte est gardé ici/.test(state), 'a failed save keeps the typed text');

// Removing the second names the prompts that go with it.
ok(/val lost = promptsLost\(r, slot, value\)/.test(state) && /st\.pick\(env\.api, slotId, v, second = true\)/.test(steps), 'menu choices go through pick(), which asks first');
ok(/supprimera aussi \$what : \$\{lost\.joinToString/.test(rules), 'confirmation names the prompts removed');

// Timeline: the prompt used.
ok(/StepPromptUse\.parse\(s\)/.test(journal) && /if \(r\.prompts\.isNotEmpty\(\)\) StepPrompts\(r\.prompts\)/.test(frise), 'the run timeline shows the placement prompts used');

for (const t of ['threePlacementsHaveThreeDistinctPromptsEvenWithTheSameModelTwice', 'buttonsShowModelPreviewOrAddAndChangedModel',
  'removingTheSecondOrThePrincipalNamesThePromptsItTakes', 'editorNeverLosesTextWithoutAsking', 'unchangedPromptIsSavedOnlyToConfirmANewModel',
  'editorHeaderAndBodyLikeTheWeb']) ok(new RegExp(`fun ${t}\\(`).test(jvm), `JVM test SlotPromptsTest#${t}`);
ok(/fun timelineStepShowsThePlacementPromptsUsed\(/.test(jvmJournal), 'JVM test JournalTurnsTest#timelineStepShowsThePlacementPromptsUsed');

const gradle = read('android/app/build.gradle.kts');
const vc = Number((gradle.match(/versionCode = (\d+)/) || [])[1]);
const vn = (gradle.match(/versionName = "([^"]+)"/) || [])[1] || '';
ok(vc >= 34 && /^1\.(\d+)\./.test(vn) && Number(vn.split('.')[1]) >= 6, `app version at least 1.6.0 / versionCode 34 (${vn} / ${vc})`);

const row = read('docs/USER_REQUIREMENTS.md').split('\n').find(l => l.startsWith('| 2026-11-08') && l.includes('chacun doit pouvoir avoir un prompt separe'));
ok(!!row && row.includes('suite:_test_android_slot_prompts.mjs'), 'USER_REQUIREMENTS.md traces the request with suite:_test_android_slot_prompts.mjs');

console.log(`\n${pass} ok, ${fail} ko`);
process.exit(fail ? 1 : 0);
