#!/usr/bin/env node
// ============================================================================
// scripts/_test_video_pipeline_name.mjs — the « video » pipeline is shown as
// « Montage vidéo » (2026-11-30)
// ============================================================================
//
// User request (2026-11-26), verbatim: « Alors il faut peut-être renommer le
// pipline video en quelque chose de plus explicite. » Protects:
//   1. the visible name: « Montage vidéo » in the catalogue (Models tab, run
//      timeline labels), the montage variant included, never « Vidéo » alone;
//   2. the compatibility of the old identifiers: the pipeline id stays
//      `video` (cases `video.<step>` of the Models page, past runs whose
//      run.json says `video`), the prefixes /video, /vidéo and /montage still
//      select it;
//   3. the same name on the other screens that carry their own label table:
//      the activity page of the dashboard and the Android app.
// Pure checks on the shipped modules and sources, no server, no browser.
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PIPELINES } from './model-pipelines.mjs';
import { pipelineLabel } from './pipeline-engine.mjs';
import { explicitChoice } from './pipeline-observe.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NAME = 'Montage vidéo';
let failed = 0;
const ok = (cond, label) => {
  console.log(`${cond ? 'OK ' : 'KO '} ${label}`);
  if (!cond) failed += 1;
};
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

// 1. Visible name.
const video = PIPELINES.find(p => p.id === 'video');
ok(video?.label === NAME, `catalogue : le pipeline video s'appelle « ${NAME} » (reçu « ${video?.label} »)`);
ok(!PIPELINES.some(p => p.label === 'Vidéo'), 'catalogue : plus aucun pipeline nommé « Vidéo » seul');
ok(pipelineLabel('video', 'complet') === NAME, `frise : libellé d'une exécution video = « ${NAME} »`);
ok(pipelineLabel('video', 'montage') === `${NAME} — d’après une référence`, `frise : variante = « ${NAME} — d’après une référence » (reçu « ${pipelineLabel('video', 'montage')} »)`);

// 2. Old identifiers kept.
ok(video?.id === 'video', 'identifiant inchangé : video');
const steps = (video?.flow || []).map(s => s.id);
ok(['acquerir', 'analyser', 'monter', 'verifier'].every(id => steps.includes(id)), `étapes (cases video.<étape> de la page Models) inchangées : ${steps.join(', ')}`);
ok(pipelineLabel('video', null) === NAME, 'une exécution passée (run.json pipeline « video », sans mode) reçoit le nouveau nom');
for (const t of ['/video coupe les silences', '/vidéo coupe les silences', '/Video coupe']) {
  ok(explicitChoice({ text: t }).pipeline === 'video', `préfixe conservé : « ${t} » → video`);
}
const m = explicitChoice({ text: '/montage comme la référence' });
ok(m.pipeline === 'video' && m.mode === 'montage', '« /montage » → video, mode montage');

// 3. Other screens.
ok(/video:\s*"Montage vidéo"/.test(read('public/activite.js')), 'page Activité : video → « Montage vidéo »');
ok(/"video" to "Montage vidéo"/.test(read('android/app/src/main/java/com/orchestrateur/data/JournalTurns.kt')), 'app Android (journal) : video → « Montage vidéo »');
ok(/VIDEO\("Montage vidéo", "video"/.test(read('android/app/src/main/java/com/orchestrateur/data/PipelineChoice.kt')), 'app Android (choix du pipeline) : « Montage vidéo » → video');

console.log(failed ? `\n${failed} KO` : '\nTout est OK');
process.exit(failed ? 1 : 0);
