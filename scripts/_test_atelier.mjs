// ============================================================================
// scripts/_test_atelier.mjs — the « Atelier vocal » page (voice + background)
// ============================================================================
//
// Protects the user request of 2026-11-29: « Avec les modèles à disposition,
// donnes moi une solution pour que je puisse avoir ce qui se raproche le plus
// d'une discussion orale avec toi. Je voudrais pouvoir te décrire un projet et
// que tu m'aides à le creuser et le facçonner », then « oui, et fais en sorte
// qu'il soit facile de changer de modèle ». Checks:
//   1. scripts/atelier.mjs (pure): voice and background catalogue, defaults read
//      from the Models page cases (atelier.voix / atelier.fond), the living
//      sheet (patch, correction, never mutating), background prompt and answer,
//      transcript merging, the hand-off document;
//   2. Models page: tab « Atelier vocal » with its two cases, the voices only
//      in the voice case (cap voice-live), Fable 5.2 offered, the tab never a
//      routing choice;
//   3. HTTP routes (scripts/atelier-routes.mjs on a real express app): the key
//      read on the server only (never in a response), SDP exchange with the
//      live and realtime shapes, the voice locked during a conversation while
//      the background can change, background turn applying the sheet, usage in
//      minutes, hand-off = attachment for the chef;
//   4. browser (one browser for the suite, fake WebRTC): the page, the two
//      selectors on the Models-page defaults, a conversation whose transcript
//      feeds the background, the note sent to the voice, a background switched
//      mid-session, keyboard edits of the sheet, « Confier au chef » through
//      /api/dispatch with the attachment (screenshots with --shots <dir>).
//
//   node scripts/_test_atelier.mjs [--shots <dir>]
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import express from 'express';
import * as A from './atelier.mjs';
import { mountAtelier } from './atelier-routes.mjs';
import { PIPELINES, CAPS } from './model-pipelines.mjs';
import { createModelRouting, incompatibility, ANTHROPIC_VERIFIED } from './model-routing.mjs';
import { classifierChoices } from './pipeline-classify.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const ok = (c, l, d) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}${!c && d ? `\n      ${String(d).slice(0, 900)}` : ''}`); };
const section = (n) => console.log(`\n── ${n}`);
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-atelier-'));
const shotsArg = process.argv.indexOf('--shots');
const SHOTS = shotsArg > 0 ? path.resolve(process.argv[shotsArg + 1]) : null;
const KEY = `sk-test-${'k7'.repeat(24)}`;

try {
  // -------------------------------------------------------------------------
  section('1. atelier.mjs : catalogue, défauts, fiche, prompts');
  {
    ok(A.VOICE_MODELS.map(v => v.id).join() === 'gpt-live-1.1,gpt-live-1,gpt-realtime-2' && A.DEFAULT_VOICE === 'gpt-live-1.1', 'voix temps réel proposées, gpt-live-1.1 par défaut');
    const bgs = A.backgroundChoices([{ id: 'gpt-6-sol', caps: ['text'] }, { id: 'gpt-x', caps: ['text'], unavailable: true }, { id: 'gpt-live-1.1', caps: ['voice-live'] }]);
    ok(bgs.map(b => b.model).join() === 'claude-opus-5-5,claude-fable-5-2,claude-sonnet-5-5,gpt-6-sol', 'fond : Opus 5.5, Fable 5.2, Sonnet 5.5, puis les modèles texte d’OpenAI (codex) ; ni voix ni annoncé', bgs.map(b => b.model).join());
    ok(A.DEFAULT_BACKGROUND.model === 'claude-opus-5-5' && A.DEFAULT_BACKGROUND.provider === 'anthropic', 'fond par défaut : Claude Opus 5.5');
    const d0 = A.atelierDefaults(null);
    ok(d0.voice === 'gpt-live-1.1' && d0.background.model === 'claude-opus-5-5', 'sans réglage : les défauts intégrés');
    const d1 = A.atelierDefaults({ assignments: { 'atelier.voix': { provider: 'openai', model: 'gpt-realtime-2' }, 'atelier.fond': { provider: 'openai', model: 'gpt-6-sol' } } });
    ok(d1.voice === 'gpt-realtime-2' && d1.background.provider === 'openai' && d1.background.model === 'gpt-6-sol', 'défauts lus dans les cases de la page Models');
    const d2 = A.atelierDefaults({ assignments: { 'atelier.voix': { provider: 'openai', model: 'gpt-6-sol' }, 'atelier.fond': { provider: 'nvidia', model: 'x' } } });
    ok(d2.voice === 'gpt-live-1.1' && d2.background.model === 'claude-opus-5-5', 'case réglée sur un modèle inutilisable ici : retour aux défauts');
    ok(A.validBackground({ provider: 'anthropic', model: 'claude-fable-5-2' }) && !A.validBackground({ provider: 'anthropic', model: 'claude-haiku-5-5' }) && !A.validBackground({ provider: 'openai', model: 'gpt-zz' }, [{ id: 'gpt-6-sol' }]) && A.validBackground({ provider: 'openai', model: 'gpt-zz' }, []), 'fond validé : Claude de la liste, OpenAI de la liste codex (identifiant bien formé si la liste est illisible)');

    const s0 = A.emptySheet();
    const frozen = JSON.stringify(s0);
    const s1 = A.applySheetPatch(s0, { titre: 'Prêts du club', but: 'Suivre les prêts de matériel', ajouter: { utilisateurs: ['membres du club', 'Membres du club'], contraintes: ['hors ligne'] } });
    ok(JSON.stringify(s0) === frozen, 'la fiche reçue n’est jamais modifiée (copie rendue)');
    ok(s1.titre === 'Prêts du club' && s1.but.startsWith('Suivre') && s1.utilisateurs.length === 1 && s1.contraintes[0] === 'hors ligne', 'ajouts appliqués, doublons fusionnés', JSON.stringify(s1));
    const s2 = A.applySheetPatch(s1, { retirer: { contraintes: ['HORS LIGNE'] }, ajouter: { contraintes: ['synchronisation en temps réel'], decisions: ['application web'] } });
    ok(!s2.contraintes.includes('hors ligne') && s2.contraintes.includes('synchronisation en temps réel') && s2.decisions[0] === 'application web' && s2.titre === 'Prêts du club', 'correction à la voix : l’ancienne entrée retirée, la nouvelle ajoutée, le reste gardé');
    const md = A.sheetMarkdown(s2);
    ok(/# Fiche projet — Prêts du club/.test(md) && /## Questions ouvertes/.test(md) && /- application web/.test(md), 'fiche en Markdown (toutes les sections)');
    ok(A.normalizeSheet({ but: 'x', inconnu: 1, idees: 'pas une liste' }).idees.length === 0 && !('inconnu' in A.normalizeSheet({ inconnu: 1 })), 'fiche normalisée : champs inconnus retirés');

    let tr = A.appendTranscript([], [{ role: 'user', text: 'Je veux ' }, { role: 'user', text: 'une appli' }, { role: 'assistant', text: 'Pour qui ?' }]);
    ok(tr.length === 2 && tr[0].text === 'Je veux une appli', 'transcription : les morceaux d’un même tour fusionnés');
    tr = A.appendTranscript(tr, [{ role: 'user', text: 'Pour le club.', final: true }, { role: 'user', text: 'Et les invités.', final: true }]);
    ok(tr.length === 4, 'phrase finale = un tour à elle');
    const prompt = A.backgroundPrompt({ sheet: s2, transcript: tr, fleet: ['orchestrateur', 'boxapp'], asked: ['Qui gère les retards ?'] });
    ok(/Projets de la flotte : orchestrateur, boxapp/.test(prompt) && /Déjà transmis à la voix/.test(prompt) && /Vous : Pour le club\./.test(prompt) && /"pour_la_voix"/.test(prompt), 'prompt du fond : flotte, fiche, transcription, questions déjà posées');
    const long = A.backgroundPrompt({ sheet: s2, transcript: Array.from({ length: 400 }, (_, i) => ({ role: 'user', text: `phrase ${i} `.repeat(30) })), fleet: [] });
    ok(long.length < 26_000 && /début coupé/.test(long) && /phrase 399/.test(long), `prompt borné (${long.length} caractères), la fin de la conversation gardée`);
    const p = A.parseBackground('Voici : {"fiche":{"ajouter":{"idees":["QR code"]}},"pour_la_voix":["Qui gère les retards ?","b","c"],"lire":["boxapp","inconnu"]}', ['boxapp']);
    ok(p.ok && p.patch.ajouter.idees[0] === 'QR code' && p.forVoice.length === 2 && p.read.join() === 'boxapp', 'réponse du fond lue (au plus deux notes, lecture limitée à la flotte)');
    ok(!A.parseBackground('pas de json').ok && !A.parseBackground('{faux}').ok, 'réponse illisible : refusée sans planter');
    ok(/^\[FOND\]/.test(A.voiceNote(['a', 'b'])) && /\[FOND\]/.test(A.voiceInstructions(s0)) && /Fiche actuelle/.test(A.voiceInstructions(s2)), 'consignes de la voix : notes du fond, reprise de la fiche');
    ok(A.voiceMinutes(90) === 1.5 && A.voiceMinutes(0) === 0, 'coût : minutes de voix');
    const ses = { ...A.newSession({ id: 'at-20261129T100000-abcdef', voice: 'gpt-live-1.1', background: A.DEFAULT_BACKGROUND }), sheet: s2, transcript: tr, usage: { voiceSeconds: 120 } };
    const doc = A.handoffDocument(ses);
    ok(/# Fiche projet/.test(doc) && /## Transcription complète/.test(doc) && /Vous : Et les invités\./.test(doc) && /2 min de voix/.test(doc), 'document remis au chef : fiche puis transcription complète');
    ok(/Prêts du club/.test(A.handoffPrompt(ses)) && /pièce jointe/.test(A.handoffPrompt(ses)), 'message au chef : il crée le projet ou lance les tâches');
    ok(A.keyFiles({ root: T, env: { MODEL_CATALOG_FIXTURES: 'x' } }).length === 0 && A.keyFiles({ root: T, env: {} })[0] === path.join(T, 'secrets', 'openai.key'), 'clé : secrets/ de l’orchestrateur, jamais lue par l’instance de test');
  }

  // -------------------------------------------------------------------------
  section('2. page Models : onglet Atelier vocal, voix et fond');
  {
    const at = PIPELINES.find(p => p.id === 'atelier');
    ok(at && at.flow.map(s => s.id).join() === 'voix,fond' && at.flow[0].need?.llm === 'voice-live' && CAPS['voice-live'], 'onglet « Atelier vocal » : cases voix (temps réel) et fond');
    ok(ANTHROPIC_VERIFIED.models.includes('claude-fable-5-2'), 'Fable 5.2 dans la liste Claude vérifiée');
    ok(!classifierChoices(T).some(p => p.id === 'atelier'), 'l’atelier n’est jamais un choix du Routage');
    const fx = path.join(T, 'fixtures'); fs.mkdirSync(fx);
    fs.writeFileSync(path.join(fx, 'models_cache.json'), JSON.stringify({ models: [{ slug: 'gpt-6-sol', priority: 1, input_modalities: ['text'] }] }));
    const mr = createModelRouting({ root: T, cacheFile: path.join(T, 'cache.json'), env: { CODEX_HOME: fx }, fetch: async () => { throw new Error('offline'); }, which: async () => ({ bins: new Set(), py: new Set() }) });
    const cat = await mr.getCatalog();
    const oa = cat.providers.openai.models;
    ok(oa.some(m => m.id === 'gpt-live-1.1' && m.caps.join() === 'voice-live') && oa.some(m => m.id === 'gpt-6-sol'), 'catalogue OpenAI : les voix temps réel ajoutées à la liste codex');
    const voixSlot = { id: 'atelier.voix' };
    ok(incompatibility({ llm: 'voice-live', local: [] }, 'openai', oa.find(m => m.id === 'gpt-6-sol'), voixSlot) && !incompatibility({ llm: 'voice-live', local: [] }, 'openai', oa.find(m => m.id === 'gpt-live-1.1'), voixSlot), 'case voix : un modèle texte refusé, une voix acceptée');
    ok(incompatibility({ llm: 'text', local: [] }, 'openai', oa.find(m => m.id === 'gpt-live-1.1'), { id: 'dev.vert', judge: false }), 'une voix n’est proposée à aucune case texte');
    const r1 = mr.setAssignment('atelier.voix', { provider: 'openai', model: 'gpt-realtime-2' }, 'test');
    const r2 = mr.setAssignment('atelier.fond', { provider: 'anthropic', model: 'claude-fable-5-2' }, 'test');
    const r3 = mr.setAssignment('atelier.voix', { provider: 'openai', model: 'gpt-6-sol' }, 'test');
    const defs = A.atelierDefaults(JSON.parse(fs.readFileSync(path.join(T, 'model-routing.json'), 'utf8')));
    ok(r1.ok && r2.ok && !r3.ok && defs.voice === 'gpt-realtime-2' && defs.background.model === 'claude-fable-5-2', 'défauts réglés sur la page Models → lus par l’atelier', JSON.stringify({ r1, r2, r3: r3.error }));
  }

  // -------------------------------------------------------------------------
  section('3. routes HTTP : clé côté serveur, SDP, sessions, fond, remise au chef');
  const R = path.join(T, 'root'); fs.mkdirSync(path.join(R, 'logs'), { recursive: true });
  const ATT = path.join(R, 'attachments');
  const keyFile = path.join(T, 'openai.key');
  fs.writeFileSync(keyFile, KEY + '\n');
  fs.writeFileSync(path.join(R, 'model-routing.json'), JSON.stringify({ version: 2, assignments: { 'atelier.voix': { provider: 'openai', model: 'gpt-realtime-2' }, 'atelier.fond': { provider: 'anthropic', model: 'claude-fable-5-2' } } }));
  const proj = path.join(T, 'boxapp'); fs.mkdirSync(proj); fs.writeFileSync(path.join(proj, 'README.md'), '# boxapp\nUne appli de boîtes.');
  const openaiCalls = [];
  const fakeOpenAI = async (url, init) => {
    openaiCalls.push({ url, auth: init.headers.Authorization, body: init.body });
    if (url.endsWith('/v1/realtime/calls')) return new Response('v=0\r\no=answer-realtime', { status: 201, headers: { location: '/v1/realtime/calls/rtc_abc123' } });
    if (url.endsWith('/v1/live/sessions')) return new Response(JSON.stringify({ session: { id: 'ls_1' }, transport: { sdp: 'v=0\r\no=answer-live' } }), { status: 200 });
    return new Response('{"error":{"code":"nope","message":"sk-leak"}}', { status: 404 });
  };
  const bgCalls = [];
  let bgAnswer = () => '{"fiche":{"titre":"Prêts du club","but":"Suivre les prêts de matériel du club","ajouter":{"utilisateurs":["membres du club"]}},"pour_la_voix":["Qui gère les retards ?"],"lire":["boxapp"]}';
  const caller = (provider) => async (prompt, o) => { bgCalls.push({ provider, model: o.model, prompt }); return { ok: true, text: bgAnswer(prompt) }; };
  const dispatched = [];
  const app = express();
  app.post('/api/dispatch', express.json(), (req, res) => { dispatched.push(req.body); res.json({ ok: true, ticket: 'tk-1' }); });
  mountAtelier(app, {
    express, root: R, logsDir: path.join(R, 'logs'), attachmentsDir: ATT, publicDir: path.join(ROOT, 'public'),
    sameOriginOnly: (req, res, next) => next(),
    projects: () => [{ name: 'chef', cwd: T }, { name: 'boxapp', cwd: proj }], conductorName: () => 'chef',
    getCatalog: async () => ({ providers: { openai: { models: [{ id: 'gpt-6-sol', caps: ['text'] }] } } }),
    readRouting: () => JSON.parse(fs.readFileSync(path.join(R, 'model-routing.json'), 'utf8')),
    caller, env: { ORCH_ATELIER_KEY_FILE: keyFile }, fetchImpl: fakeOpenAI,
  });
  app.use(express.static(path.join(ROOT, 'public')));
  const server = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const BASE = `http://127.0.0.1:${server.address().port}`;
  const bodies = [];
  const http = async (method, p, body, type = 'application/json') => {
    const r = await fetch(BASE + p, { method, headers: body !== undefined ? { 'Content-Type': type } : {}, body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)) });
    const text = await r.text();
    bodies.push(text);
    let json = null; try { json = JSON.parse(text); } catch { /* sdp */ }
    return { status: r.status, json, text };
  };
  try {
    const page = await http('GET', '/atelier');
    ok(page.status === 200 && /Atelier vocal/.test(page.text) && /id="at-voice"/.test(page.text) && /id="at-background"/.test(page.text) && !/https?:\/\/(?!127)/.test(page.text.replace(/<!--[\s\S]*?-->/g, '')), 'GET /atelier : la page, ses deux sélecteurs, aucune ressource externe');
    const cfg = await http('GET', '/api/atelier/config');
    ok(cfg.json.defaults.voice === 'gpt-realtime-2' && cfg.json.defaults.background.model === 'claude-fable-5-2' && cfg.json.key.present === true && cfg.json.chef === 'chef', 'config : défauts de la page Models, clé présente (sans sa valeur), le chef');
    ok(cfg.json.backgrounds.some(b => b.provider === 'openai' && b.model === 'gpt-6-sol') && cfg.json.voices.length === 3, 'config : fonds Claude et OpenAI, trois voix');
    const bad = await http('POST', '/api/atelier/sessions', { voice: 'gpt-6-sol' });
    const badBg = await http('POST', '/api/atelier/sessions', { background: { provider: 'nvidia', model: 'x' } });
    ok(bad.status === 400 && badBg.status === 400, 'voix ou fond inconnus refusés (400)');
    const c = await http('POST', '/api/atelier/sessions', { voice: 'gpt-live-1.1', background: { provider: 'anthropic', model: 'claude-sonnet-5-5' } });
    const id = c.json.session.id;
    ok(c.status === 201 && A.SESSION_ID_RE.test(id) && fs.existsSync(path.join(R, 'logs', 'atelier', `${id}.json`)), 'session créée et enregistrée sur disque (logs/atelier/)');
    const off = await http('POST', `/api/atelier/sessions/${id}/offer`, 'v=0\r\no=offer', 'application/sdp');
    ok(off.status === 200 && off.text.includes('answer-live') && openaiCalls[0].url === 'https://api.openai.com/v1/live/sessions' && openaiCalls[0].auth === `Bearer ${KEY}`, 'offre SDP échangée côté serveur (gpt-live : /v1/live/sessions), clé dans l’en-tête seulement');
    const liveBody = JSON.parse(openaiCalls[0].body);
    ok(liveBody.session.model === 'gpt-live-1.1' && liveBody.session.audio.output.voice === 'brise' && /\[FOND\]/.test(liveBody.session.instructions) && liveBody.transport.sdp === 'v=0\r\no=offer', 'corps de la session live : modèle, voix, consignes de l’atelier');
    const lock = await http('PATCH', `/api/atelier/sessions/${id}`, { voice: 'gpt-realtime-2' });
    const swap = await http('PATCH', `/api/atelier/sessions/${id}`, { background: { provider: 'anthropic', model: 'claude-opus-5-5' } });
    ok(lock.status === 409 && swap.status === 200 && swap.json.session.background.model === 'claude-opus-5-5', 'pendant la conversation : la voix ne change pas (409), le fond si');
    await http('POST', `/api/atelier/sessions/${id}/transcript`, { fragments: [{ role: 'user', text: 'Je veux une appli pour les prêts de matériel du club.', final: true }, { role: 'assistant', text: 'Qui emprunte ?' }] });
    const an = await http('POST', `/api/atelier/sessions/${id}/analyze`, {});
    ok(an.status === 200 && bgCalls[0].provider === 'claude' && bgCalls[0].model === 'claude-opus-5-5' && /prêts de matériel/.test(bgCalls[0].prompt) && /boxapp/.test(bgCalls[0].prompt) && !/Projets de la flotte : .*chef/.test(bgCalls[0].prompt), 'fond (Claude par le CLI) : transcription et flotte (sans le chef) reçues', bgCalls[0]?.prompt.slice(0, 300));
    ok(an.json.session.sheet.titre === 'Prêts du club' && an.json.session.sheet.utilisateurs[0] === 'membres du club' && /^\[FOND\].*retards/.test(an.json.note), 'fiche mise à jour, note pour la voix rendue');
    const again = await http('POST', `/api/atelier/sessions/${id}/analyze`, {});
    ok(again.json.forVoice.length === 0 && again.json.note === null && again.json.session.forVoice.length === 1, 'une question déjà soufflée à la voix ne l’est pas deux fois');
    bgAnswer = () => '{"fiche":{},"pour_la_voix":[]}';
    await http('POST', `/api/atelier/sessions/${id}/analyze`, { background: { provider: 'openai', model: 'gpt-6-sol' } });
    const bgLast = bgCalls[bgCalls.length - 1];
    ok(bgLast.provider === 'codex' && bgLast.model === 'gpt-6-sol' && /Documentation de boxapp \(README\.md\)/.test(bgLast.prompt),'fond changé en cours de session : OpenAI par codex ; la doc demandée est lue au tour suivant');
    bgAnswer = () => 'je ne sais pas';
    const an3 = await http('POST', `/api/atelier/sessions/${id}/analyze`, {});
    ok(an3.status === 502 && /exploitable/.test(an3.json.error), 'réponse du fond inexploitable : signalée, fiche intacte');
    const edit = await http('PATCH', `/api/atelier/sessions/${id}`, { sheet: { ...an.json.session.sheet, contraintes: ['hors ligne'] } });
    ok(edit.json.session.sheet.contraintes[0] === 'hors ligne' && edit.json.session.sheet.titre === 'Prêts du club', 'fiche corrigée au clavier (PATCH)');
    await http('POST', `/api/atelier/sessions/${id}/usage`, { callSeconds: 50 });
    const u = await http('POST', `/api/atelier/sessions/${id}/usage`, { callSeconds: 90, ended: true });
    ok(u.json.voiceSeconds === 90 && u.json.voiceMinutes === 1.5, 'coût de la session en minutes de voix');
    const unlock = await http('PATCH', `/api/atelier/sessions/${id}`, { voice: 'gpt-realtime-2' });
    ok(unlock.status === 200 && unlock.json.session.voice === 'gpt-realtime-2', 'entre deux conversations : la voix change');
    const off2 = await http('POST', `/api/atelier/sessions/${id}/offer`, 'v=0\r\no=offer2', 'application/sdp');
    const rtSession = JSON.parse(openaiCalls[1].body.get('session'));
    ok(off2.text.includes('answer-realtime') && openaiCalls[1].url.endsWith('/v1/realtime/calls') && rtSession.model === 'gpt-realtime-2' && rtSession.audio.output.voice === 'marin' && rtSession.audio.input.transcription, 'gpt-realtime-2 : /v1/realtime/calls (multipart), transcription de l’utilisateur activée');
    const hp = await http('POST', `/api/atelier/sessions/${id}/handoff`, {});
    const att = hp.json.videoPaths[0];
    const attText = fs.readFileSync(att, 'utf8');
    ok(hp.json.project === 'chef' && path.dirname(att) === ATT && /\.md$/.test(att) && /- hors ligne/.test(attText) && /Vous : Je veux une appli/.test(attText), 'remise : pièce jointe (fiche + transcription complète) dans attachments/, adressée au chef');
    const conf = await http('POST', `/api/atelier/sessions/${id}/handoff`, { confirm: true, ticket: 'tk-9' });
    ok(conf.json.session.handoff.sentAt && conf.json.session.handoff.ticket === 'tk-9', 'remise confirmée, enregistrée dans la session');
    const list = await http('GET', '/api/atelier/sessions');
    ok(list.json.sessions[0].id === id && list.json.sessions[0].titre === 'Prêts du club', 'liste des sessions (la plus récente d’abord)');
    ok((await http('GET', '/api/atelier/sessions/at-nope')).status === 404, 'session inconnue : 404');
    ok(!bodies.some(b => b.includes(KEY) || b.includes('sk-leak')), 'la clé n’apparaît dans aucune réponse, ni le texte d’erreur d’OpenAI');
    fs.writeFileSync(keyFile, 'pas une clé');
    const nokey = await http('POST', `/api/atelier/sessions/${id}/offer`, 'v=0\r\nx', 'application/sdp');
    ok(nokey.status === 409 && (await http('GET', '/api/atelier/config')).json.key.present === false, 'sans clé valable : 409 et « absente » dans la config');
    fs.writeFileSync(keyFile, KEY);

    // -----------------------------------------------------------------------
    section('4. navigateur : page, sélecteurs, conversation, fond, fiche, remise au chef');
    let chromium = null;
    try { ({ chromium } = await import('playwright-core')); } catch (e) { ok(false, `playwright-core absent : ${e.message}`); }
    if (chromium) {
      let handle = null;
      try {
        const { launchHeadless } = await import('./headless-browser.mjs');
        handle = await launchHeadless(chromium, { channel: 'msedge' });
        const ctx = await handle.browser.newContext({ viewport: { width: 1280, height: 900 }, locale: 'fr-FR' });
        try {
          // Fake WebRTC: the page talks to a stub; window.__emit plays OpenAI's events.
          await ctx.addInitScript(() => {
            window.__sent = [];
            const listeners = [];
            window.__emit = (ev) => listeners.forEach(fn => fn({ data: JSON.stringify(ev) }));
            const channel = { readyState: 'open', send: (s) => window.__sent.push(JSON.parse(s)), addEventListener: (t, fn) => { if (t === 'message') listeners.push(fn); } };
            window.RTCPeerConnection = class {
              constructor() { this.iceGatheringState = 'complete'; this.connectionState = 'connected'; }
              createDataChannel() { return channel; }
              addEventListener() {}
              addTrack() {}
              async createOffer() { return { type: 'offer', sdp: 'v=0\r\no=browser-offer' }; }
              async setLocalDescription(d) { this.localDescription = d; }
              async setRemoteDescription(d) { window.__answer = d.sdp; }
              close() {}
            };
            const track = { enabled: true, stop() {} };
            Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia: async () => ({ getAudioTracks: () => [track], getTracks: () => [track] }) } });
          });
          const page = await ctx.newPage();
          const errors = [];
          const apiTexts = [];
          page.on('pageerror', e => errors.push(e.message));
          page.on('response', async (r) => { if (r.url().includes('/api/')) apiTexts.push(await r.text().catch(() => '')); });
          const external = [];
          page.on('request', (r) => { if (!r.url().startsWith(BASE)) external.push(r.url()); });
          bgCalls.length = 0;
          bgAnswer = () => '{"fiche":{"titre":"Prêts du club","but":"Suivre les prêts de matériel","ajouter":{"utilisateurs":["membres du club"],"questions":["Qui gère les retards ?"]}},"pour_la_voix":["Qui gère les retards ?"]}';
          await page.goto(`${BASE}/atelier`);
          await page.waitForFunction(() => document.querySelectorAll('#at-voice option').length === 3, null, { timeout: 8000 });
          ok(await page.inputValue('#at-voice') === 'gpt-realtime-2' && await page.inputValue('#at-background') === 'anthropic|claude-fable-5-2', 'sélecteurs Voix et Fond visibles, sur les défauts de la page Models');
          const bgOpts = await page.$$eval('#at-background option', os => os.map(o => o.value));
          ok(['anthropic|claude-opus-5-5', 'anthropic|claude-fable-5-2', 'anthropic|claude-sonnet-5-5', 'openai|gpt-6-sol'].every(v => bgOpts.includes(v)), 'fond : Opus 5.5, Fable 5.2, Sonnet 5.5 et OpenAI au choix');
          await page.selectOption('#at-background', 'anthropic|claude-sonnet-5-5');
          await page.click('#at-start');
          await page.waitForFunction(() => document.body.dataset.live === '1', null, { timeout: 8000 });
          ok(await page.isDisabled('#at-voice') && /En conversation/.test(await page.innerText('#at-status')) && await page.evaluate(() => window.__answer) === 'v=0\r\no=answer-realtime', 'Parler : session ouverte, réponse SDP du serveur, voix verrouillée pendant la conversation');
          await page.evaluate(() => {
            window.__emit({ type: 'conversation.item.input_audio_transcription.completed', transcript: 'Je voudrais une appli pour suivre les prêts de matériel de mon club.' });
            window.__emit({ type: 'response.output_audio_transcript.delta', delta: 'Très bien. Qui emprunte ' });
            window.__emit({ type: 'response.output_audio_transcript.delta', delta: 'le matériel ?' });
          });
          await page.waitForFunction(() => document.querySelectorAll('#at-transcript li').length === 2, null, { timeout: 8000 });
          await page.waitForFunction(() => document.querySelectorAll('[data-section="utilisateurs"] li').length === 1, null, { timeout: 10000 });
          ok(bgCalls[0]?.model === 'claude-sonnet-5-5' && await page.inputValue('#at-titre') === 'Prêts du club', 'la transcription nourrit le fond choisi (Sonnet 5.5), la fiche se remplit à l’écran');
          ok(/^Prêts du club ·/.test(await page.$eval('#at-session', s => s.selectedOptions[0].textContent)), 'la session prend le titre trouvé par le fond');
          await page.waitForFunction(() => window.__sent.some(e => e.type === 'conversation.item.create'), null, { timeout: 5000 });
          const note = await page.evaluate(() => window.__sent.find(e => e.type === 'conversation.item.create'));
          ok(/^\[FOND\].*retards/.test(note.item.content[0].text) && note.item.role === 'system', 'la question du fond est transmise à la voix (canal de données)');
          await page.selectOption('#at-background', 'anthropic|claude-opus-5-5');
          await page.waitForFunction(() => /Fond : claude-opus-5-5/.test(document.getElementById('at-status').textContent), null, { timeout: 5000 });
          await page.click('#at-think');
          await page.waitForFunction(() => document.getElementById('at-thinking').hidden, null, { timeout: 8000 });
          await page.waitForTimeout(200);
          ok(bgCalls[bgCalls.length - 1].model === 'claude-opus-5-5', 'fond changé pendant la conversation : le tour suivant utilise Opus 5.5');
          await page.fill('[data-section="contraintes"] .at-add input', 'fonctionne hors ligne');
          await page.click('[data-section="contraintes"] .at-add button');
          await page.waitForFunction(() => document.querySelectorAll('[data-section="contraintes"] li').length === 1, null, { timeout: 5000 });
          await page.click('[data-section="utilisateurs"] li button');
          await page.waitForFunction(() => document.querySelectorAll('[data-section="utilisateurs"] li').length === 0, null, { timeout: 5000 });
          const sid = await page.inputValue('#at-session');
          const saved = JSON.parse(fs.readFileSync(path.join(R, 'logs', 'atelier', `${sid}.json`), 'utf8'));
          ok(saved.sheet.contraintes[0] === 'fonctionne hors ligne' && saved.sheet.utilisateurs.length === 0, 'fiche corrigée au clavier : ajout et retrait enregistrés sur disque');
          if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, 'atelier-conversation.png'), fullPage: true }); }
          await page.click('#at-start');
          await page.waitForFunction(() => document.body.dataset.live !== '1', null, { timeout: 8000 });
          ok(!(await page.isDisabled('#at-voice')) && /min de voix/.test(await page.innerText('#at-cost')), 'Arrêter : la voix redevient modifiable, coût affiché en minutes de voix');
          dispatched.length = 0;
          await page.click('#at-handoff');
          await page.waitForFunction(() => /Confiée au chef/.test(document.getElementById('at-handoff-status').textContent), null, { timeout: 8000 });
          const sent = dispatched[0];
          const attachment = sent && fs.readFileSync(sent.videoPaths[0], 'utf8');
          ok(sent?.project === 'chef' && path.dirname(sent.videoPaths[0]) === ATT && /- fonctionne hors ligne/.test(attachment) && /Vous : Je voudrais une appli/.test(attachment) && /pièce jointe/.test(sent.prompt), 'Confier au chef : message du composer (/api/dispatch) avec la fiche et la transcription en pièce jointe');
          if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'atelier-remis.png'), fullPage: true });
          ok(!apiTexts.some(t => t.includes(KEY)) && !(await page.content()).includes(KEY), 'la clé n’atteint jamais le navigateur');
          ok(external.length === 0, 'aucune ressource externe chargée par la page', external.join(' '));
          const mobile = await ctx.newPage();
          await mobile.setViewportSize({ width: 390, height: 844 });
          await mobile.goto(`${BASE}/atelier`);
          await mobile.waitForFunction(() => document.querySelectorAll('#at-voice option').length === 3, null, { timeout: 8000 });
          const overflow = await mobile.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
          ok(overflow <= 1 && await mobile.isVisible('#at-start') && await mobile.isVisible('#at-handoff'), `téléphone : page utilisable sans défilement horizontal (${overflow} px)`);
          if (SHOTS) await mobile.screenshot({ path: path.join(SHOTS, 'atelier-mobile.png'), fullPage: true });
          await mobile.close();
          ok(errors.length === 0, 'aucune erreur JavaScript', errors.join(' | '));
        } finally { await ctx.close().catch(() => {}); }
      } catch (e) { ok(false, `navigateur : ${e.message}`); }
      finally { if (handle) await handle.close().catch(() => {}); }
    }
  } finally {
    await new Promise(r => server.close(r));
  }

  // -------------------------------------------------------------------------
  section('5. AtelierCore (partie pure de public/atelier.js)');
  {
    const ctx = { window: {}, document: { getElementById: () => null } };
    ctx.window = ctx;
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public', 'atelier.js'), 'utf8'), ctx);
    const C = ctx.AtelierCore;
    ok(C.fragmentsOf({ type: 'session.input_transcript.delta', delta: 'bon' })[0].role === 'user' && C.fragmentsOf({ type: 'session.output_transcript.delta', delta: 'oui' })[0].role === 'assistant', 'gpt-live : morceaux de transcription des deux côtés');
    ok(C.fragmentsOf({ type: 'conversation.item.input_audio_transcription.completed', transcript: ' phrase ' })[0].final === true && C.fragmentsOf({ type: 'session.usage.updated' }).length === 0, 'gpt-realtime : phrase de l’utilisateur finale ; autres événements ignorés');
    ok(C.noteEvent('live', 'x', 'e1').type === 'session.instructions.append' && C.noteEvent('realtime', 'x', 'e1').item.role === 'system', 'note du fond : forme adaptée à chaque voix');
    ok(C.minutesLabel(90) === '1,5 min de voix', 'coût affiché en minutes (virgule française)');
  }
} finally {
  fs.rmSync(T, { recursive: true, force: true });
}

console.log(`\n${fail ? '✗' : '✓'} ${pass} OK, ${fail} KO`);
process.exit(fail ? 1 : 0);
