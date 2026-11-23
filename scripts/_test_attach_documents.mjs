#!/usr/bin/env node
// Document attachments: PDF, DOCX, TXT, MD, XLSX, CSV (0.184.0).
// User request (2026-11-17): « Oui rajoutes ça, au plus vite. J'en ai besoin en
// prod » — accept PDF, Word (.docx), text (.txt, .md) and spreadsheet (.xlsx,
// .csv) attachments, on the dashboard and in the Android app, and hand the file
// to the musician like the other attachments (a path read with the Read tool).
//
// Protects: the shared policy (public/attach-policy.js) accepts these six types
// by MIME and by extension, refuses the others, keeps images and videos; the
// composer and the file picker offer them; the real dispatch.mjs hands a
// document to the turn as a path to read (never as an image block), for Claude
// and for codex. Live upload: HTTP check `attach-documents`.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath } from 'node:url';
import { attachedFileNote } from './attach-note.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
let pass = 0, fail = 0;
const ok = (c, l, d) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}${!c && d ? `\n      ${String(d).slice(0, 600)}` : ''}`); };

const ctx = vm.createContext({});
vm.runInContext(read('public/attach-policy.js'), ctx, { filename: 'attach-policy.js' });
const P = ctx.AttachPolicy;
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

console.log('1. Types de documents acceptés (MIME et extension)');
for (const [t, e] of [['application/pdf', '.pdf'], [DOCX, '.docx'], ['text/plain', '.txt'], ['text/markdown', '.md'], [XLSX, '.xlsx'], ['text/csv', '.csv']]) {
  ok(P.MIME_TO_EXT.get(t) === e, `${t} → ${e}`);
  ok(P.kindOf(t) === 'document', `${e} : document`);
  const v = P.check({ name: `x${e}`, type: t, size: 1000 });
  ok(v.ok && v.isDocument && !v.isVideo && v.mediaType === t, `${e} accepté par le composer`);
  const noType = P.check({ name: `Fichier${e.toUpperCase()}`, type: '', size: 10 });
  ok(noType.ok && noType.mediaType === t, `${e} sans type (navigateur) accepté par l'extension`);
}
ok(P.check({ name: 'lisez.md', type: 'text/plain', size: 1 }).mediaType === 'text/markdown', '.md annoncé text/plain : gardé en Markdown');
ok(P.check({ name: 'data.csv', type: 'application/vnd.ms-excel', size: 1 }).mediaType === 'text/csv', '.csv annoncé application/vnd.ms-excel (Windows + Excel) : accepté en CSV');
ok(P.normalizeMime('text/x-markdown') === 'text/markdown' && P.normalizeMime('application/csv') === 'text/csv', 'alias text/x-markdown, application/csv');
ok(P.check({ name: 'devis.pdf', type: 'application/pdf', size: P.MAX_BYTES + 1 }).reason === 'size', 'même limite de 500 Mo pour un document');

console.log('2. Les autres types restent refusés ; images et vidéos intactes');
for (const [name, type] of [['a.zip', 'application/zip'], ['vieux.doc', 'application/msword'], ['vieux.xls', 'application/vnd.ms-excel'], ['p.exe', 'application/octet-stream'], ['photo.heic', 'image/heic'], ['page.html', 'text/html']]) {
  ok(P.check({ name, type, size: 1 }).reason === 'type', `${name} refusé`);
}
ok(!P.MIME_TO_EXT.has('application/zip') && !P.MIME_TO_EXT.has('text/html'), 'le serveur refuse zip et html (415)');
ok(P.check({ name: 'a.png', type: 'image/png', size: 1 }).kind === 'image' && P.check({ name: 'v.mkv', type: '', size: 1 }).isVideo, 'image et vidéo inchangées');
ok(/PDF\/DOCX\/TXT\/MD\/XLSX\/CSV/.test(P.unsupportedText(['a.zip'])), `message de refus à jour : ${P.unsupportedText(['a.zip'])}`);

console.log('3. Câblage du tableau de bord');
const html = read('public/index.html');
const accept = (/id="composer-file"[^>]*accept="([^"]*)"/.exec(html) || [])[1] || '';
ok(['.pdf', '.docx', '.txt', '.md', '.xlsx', '.csv'].every(e => accept.split(',').includes(e)), `le sélecteur propose les documents (${accept})`);
const app = read('public/app.js');
ok(/isDocument: verdict\.isDocument/.test(app), 'le composer garde la nature « document »');
ok(/pendingDocs = pendingImages\.filter\(i => i\.isDocument\)/.test(app) && /for \(const doc of pendingDocs\)[\s\S]{0,800}videoPaths\.push\(p\)/.test(app), 'un document part par le canal des chemins (jamais en image)');
ok(/pendingImagesOnly = pendingImages\.filter\(i => !i\.isVideo && !i\.isDocument\)/.test(app), 'un document n\'est jamais envoyé comme image');

console.log('4. Transmission au musicien (vrai dispatch.mjs, faux claude et faux codex)');
const note = attachedFileNote('I:\\x\\attachments\\att-1-ab.pdf');
ok(/Document joint \(PDF\)/.test(note) && /att-1-ab\.pdf/.test(note) && /outil Read/.test(note), 'note de document : chemin + lire avec Read');
ok(/Vidéo jointe/.test(attachedFileNote('a.mkv')), 'note de vidéo inchangée');

const T = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-attach-docs-'));
try {
  const PJ = path.join(T, 'proj');
  for (const d of [path.join(T, 'logs'), path.join(T, 'chef'), PJ, path.join(T, 'attachments')]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(T, 'config.json'), JSON.stringify({
    conductor: 'chef', defaults: { model: 'claude-haiku-5-5', allowedTools: 'Read,Edit,Write,Bash', provider: 'claude' },
    projects: [{ name: 'chef', path: path.join(T, 'chef') }, { name: 'P', path: PJ }],
  }));
  const pdf = path.join(T, 'attachments', 'att-1700000000000-abcd1234.pdf');
  fs.writeFileSync(pdf, '%PDF-1.4\n% recette\n');
  const DUMP = path.join(T, 'prompts.ndjson');
  const CODEX = path.join(T, 'codex-fake.mjs');
  fs.writeFileSync(CODEX, `import fs from 'node:fs';
let input = ''; process.stdin.on('data', d => { input += d; });
process.stdin.on('end', () => {
  fs.appendFileSync(${JSON.stringify(DUMP)}, JSON.stringify({ model: 'codex', prompt: input }) + '\\n');
  const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
  out({ type: 'thread.started', thread_id: 't-doc' });
  out({ type: 'item.completed', item: { id: 'i0', type: 'agent_message', text: 'Document lu : la recette est bien dans le fichier joint.' } });
  out({ type: 'turn.completed', usage: { input_tokens: 10, output_tokens: 5 } });
  process.exit(0);
});
`);
  const env = { ...process.env, DISPATCH_ROOT_FOR_TESTS: T, CLAUDE_BIN: path.join(ROOT, 'tests', 'fake_claude', 'fake_claude.mjs'), CODEX_BIN: CODEX,
    FAKE_CLAUDE_DUMP_PROMPT: DUMP, FAKE_CLAUDE_LATENCY_MS: '5', FAKE_CLAUDE_TOOL_USES: '0', ORCH_PERM_DISABLE: '1', ORCH_PORT: '9', ORCH_TEST_LIST: '0' };
  for (const k of ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'OPENROUTER_API_KEY', 'NVIDIA_API_KEY', 'ORCH_TURN_PROJECT', 'ORCH_TURN_STEP', 'ORCH_STEP_TOKEN', 'ORCH_OBS_ID', 'DISPATCH_SLOT', 'DISPATCH_TICKET', 'ORCH_REQUEST_ID']) delete env[k];
  const envelope = JSON.stringify({ prompt: 'Lis le devis joint.', attachmentPaths: [], videoPaths: [pdf] });
  const dumps = () => { try { return fs.readFileSync(DUMP, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch { return []; } };
  const go = (extra) => spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'dispatch.mjs'), 'P', '--prompt-stdin', '--hors-pipeline', 'recette', ...extra],
    { env, input: envelope, encoding: 'utf8', timeout: 120_000, windowsHide: true });

  const r1 = go([]);
  const d1 = dumps().pop();
  ok(r1.status === 0 && d1 && d1.prompt.includes(pdf) && /Document joint \(PDF\)/.test(d1.prompt) && /outil Read/.test(d1.prompt) && /Lis le devis joint/.test(d1.prompt),
    'claude : le tour reçoit le chemin du PDF à lire avec Read', `code ${r1.status} ${(r1.stderr || '').slice(-400)} ${d1?.prompt?.slice(0, 400)}`);
  ok(d1 && !/Vidéo jointe/.test(d1.prompt), 'claude : un PDF n\'est pas annoncé comme une vidéo');

  const r2 = go(['--provider', 'codex', '--model', 'gpt-5.6-luna']);
  const d2 = dumps().pop();
  ok(r2.status === 0 && d2?.model === 'codex' && d2.prompt.includes(pdf) && /outil Read/.test(d2.prompt),
    'codex : le prompt nomme le PDF joint', `code ${r2.status} ${(r2.stderr || '').slice(-400)} ${d2?.prompt?.slice(-400)}`);
} finally {
  fs.rmSync(T, { recursive: true, force: true });
}

console.log(`\n${pass} OK, ${fail} KO`);
process.exit(fail ? 1 : 0);
