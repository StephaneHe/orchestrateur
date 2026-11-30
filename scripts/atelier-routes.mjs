// ============================================================================
// scripts/atelier-routes.mjs — HTTP routes of the « Atelier vocal » page
// ============================================================================
//
// Mounted by server.js (mountAtelier). Every route sits behind the network
// guard like the rest; writes also require the page's own origin.
//
//   GET  /atelier                              the page (public/atelier.html)
//   GET  /api/atelier/config                   voices, backgrounds, Models-page defaults, key present?
//   GET  /api/atelier/sessions                 saved sessions, newest first
//   POST /api/atelier/sessions                 {voice?, background?} → new session
//   GET  /api/atelier/sessions/:id             one session (sheet, transcript, usage)
//   PATCH /api/atelier/sessions/:id            {voice?, background?, sheet?} (keyboard edits, model switch)
//   POST /api/atelier/sessions/:id/offer       SDP offer (text) → SDP answer (text); the key stays here
//   POST /api/atelier/sessions/:id/transcript  {fragments:[{role,text,final?}]}
//   POST /api/atelier/sessions/:id/usage       {callSeconds, ended?}
//   POST /api/atelier/sessions/:id/analyze     {background?} → background turn: sheet + notes for the voice
//   POST /api/atelier/sessions/:id/handoff     {confirm?} → the attachment and prompt for the chef
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import * as A from './atelier.mjs';

const BACKGROUND_TIMEOUT_MS = 180_000;

export function mountAtelier(app, deps) {
  const {
    express, root, logsDir, attachmentsDir, publicDir, sameOriginOnly,
    projects = () => [], conductorName = () => 'chef', getCatalog = async () => null,
    readRouting = () => null, caller, log = () => {}, env = process.env,
    fetchImpl = fetch, now = () => new Date(),
  } = deps;
  const store = A.createSessionStore(path.join(logsDir, 'atelier'));
  const files = () => A.keyFiles({ root, env });
  const baseUrl = env.ORCH_ATELIER_OPENAI_BASE || 'https://api.openai.com';
  // In-memory, confined: the sessions whose background turn is running (one at a time each).
  const running = new Set();

  async function openaiModels() {
    try {
      const cat = await getCatalog();
      return (cat?.providers?.openai?.models || []).filter(m => (m.caps || []).includes('text'));
    } catch { return null; }
  }

  const fleet = () => projects().map(p => p.name).filter(n => n !== conductorName());
  const load = (req, res) => {
    const s = store.read(req.params.id);
    if (!s) res.status(404).json({ ok: false, error: 'session inconnue' });
    return s;
  };
  const view = (s) => ({ ...s, voiceMinutes: A.voiceMinutes(s.usage?.voiceSeconds), running: running.has(s.id) });

  app.get('/atelier', (req, res) => res.sendFile(path.join(publicDir, 'atelier.html')));

  app.get('/api/atelier/config', async (req, res) => {
    const models = await openaiModels();
    res.json({
      ok: true,
      voices: A.VOICE_MODELS,
      backgrounds: A.backgroundChoices(models || []),
      defaults: A.atelierDefaults(readRouting()),
      slots: { voice: A.VOICE_SLOT, background: A.BACKGROUND_SLOT },
      key: A.keyStatus(files()),
      chef: conductorName(),
      sections: A.SHEET_SECTIONS,
    });
  });

  app.get('/api/atelier/sessions', (req, res) => res.json({ ok: true, sessions: store.list() }));

  app.post('/api/atelier/sessions', sameOriginOnly, express.json({ limit: '8kb' }), async (req, res) => {
    const d = A.atelierDefaults(readRouting());
    const voice = req.body?.voice ?? d.voice;
    const background = req.body?.background ?? d.background;
    if (!A.voiceModel(voice)) return res.status(400).json({ ok: false, error: `voix inconnue : ${voice}` });
    if (!A.validBackground(background, await openaiModels())) return res.status(400).json({ ok: false, error: 'modèle de fond refusé' });
    const s = store.write(A.newSession({ id: A.newSessionId(now()), voice, background: { provider: background.provider, model: background.model }, now: now() }));
    log(`[atelier] session ${s.id} créée (voix ${voice}, fond ${background.model})`);
    res.status(201).json({ ok: true, session: view(s) });
  });

  app.get('/api/atelier/sessions/:id', (req, res) => {
    const s = load(req, res);
    if (s) res.json({ ok: true, session: view(s) });
  });

  app.patch('/api/atelier/sessions/:id', sameOriginOnly, express.json({ limit: '256kb' }), async (req, res) => {
    const s = load(req, res);
    if (!s) return;
    const b = req.body || {};
    if (b.voice !== undefined) {
      if (!A.voiceModel(b.voice)) return res.status(400).json({ ok: false, error: `voix inconnue : ${b.voice}` });
      if (s.live && b.voice !== s.voice) return res.status(409).json({ ok: false, error: 'la voix change entre deux conversations : arrêtez d’abord celle en cours' });
    }
    if (b.background !== undefined && !A.validBackground(b.background, await openaiModels())) return res.status(400).json({ ok: false, error: 'modèle de fond refusé' });
    const next = store.write({
      ...s,
      ...(b.voice !== undefined ? { voice: b.voice } : {}),
      ...(b.background !== undefined ? { background: { provider: b.background.provider, model: b.background.model } } : {}),
      ...(b.sheet !== undefined ? { sheet: A.normalizeSheet(b.sheet) } : {}),
    });
    res.json({ ok: true, session: view(next) });
  });

  app.post('/api/atelier/sessions/:id/offer', sameOriginOnly, express.text({ type: () => true, limit: '64kb' }), async (req, res) => {
    const s = load(req, res);
    if (!s) return;
    const sdp = typeof req.body === 'string' ? req.body : '';
    if (!/^v=0/.test(sdp)) return res.status(400).json({ ok: false, error: 'offre SDP invalide' });
    const k = A.loadOpenAiKey(files());
    if (!k) return res.status(409).json({ ok: false, error: 'clé OpenAI introuvable côté serveur (secrets/openai.key de l’orchestrateur, ou celle de psyAI)' });
    try {
      const answer = await A.exchangeOffer({ key: k.key, voice: s.voice, sdp, instructions: A.voiceInstructions(s.sheet), baseUrl, fetchImpl });
      if (!answer.sdp) throw new A.VoiceApiError(502, undefined);
      store.write({ ...(store.read(s.id) || s), live: true, call: { id: answer.id, api: answer.api, at: now().toISOString() } });
      log(`[atelier] ${s.id} : conversation ouverte (${s.voice})`);
      res.type('application/sdp').send(answer.sdp);
    } catch (e) {
      const err = e instanceof A.VoiceApiError ? e : new A.VoiceApiError(undefined, undefined);
      log(`[atelier] ${s.id} : ouverture refusée (${err.status ?? 'réseau'}${err.code ? ` ${err.code}` : ''})`);
      res.status(502).json({ ok: false, error: A.describeVoiceError(err) });
    }
  });

  app.post('/api/atelier/sessions/:id/transcript', sameOriginOnly, express.json({ limit: '256kb' }), (req, res) => {
    const s = load(req, res);
    if (!s) return;
    const transcript = A.appendTranscript(s.transcript, req.body?.fragments, now().getTime());
    const next = store.write({ ...s, transcript });
    res.json({ ok: true, turns: next.transcript.length, transcript: next.transcript.slice(-200) });
  });

  app.post('/api/atelier/sessions/:id/usage', sameOriginOnly, express.json({ limit: '2kb' }), (req, res) => {
    const s = load(req, res);
    if (!s) return;
    const call = Math.max(0, Math.min(6 * 3600, Number(req.body?.callSeconds) || 0));
    const u = s.usage || {};
    const closed = Number(u.closedSeconds) || 0;
    // The page reports the running total of the current conversation; it only grows.
    const callSeconds = Math.max(Number(u.callSeconds) || 0, call);
    const ended = req.body?.ended === true;
    const usage = ended
      ? { ...u, closedSeconds: closed + callSeconds, callSeconds: 0, voiceSeconds: closed + callSeconds }
      : { ...u, callSeconds, voiceSeconds: closed + callSeconds };
    const next = store.write({ ...s, usage, ...(ended ? { live: false, transcript: A.closeTurn(s.transcript) } : {}) });
    res.json({ ok: true, voiceSeconds: next.usage.voiceSeconds, voiceMinutes: A.voiceMinutes(next.usage.voiceSeconds) });
  });

  app.post('/api/atelier/sessions/:id/analyze', sameOriginOnly, express.json({ limit: '4kb' }), async (req, res) => {
    const s = load(req, res);
    if (!s) return;
    if (running.has(s.id)) return res.status(409).json({ ok: false, busy: true, error: 'le fond réfléchit déjà' });
    const bg = req.body?.background ?? s.background;
    if (!A.validBackground(bg, await openaiModels())) return res.status(400).json({ ok: false, error: 'modèle de fond refusé' });
    if (!s.transcript.length) return res.json({ ok: true, session: view(s), forVoice: [], skipped: 'transcription vide' });
    const call = caller(bg.provider === 'anthropic' ? 'claude' : 'codex');
    if (!call) return res.status(500).json({ ok: false, error: 'fournisseur non géré' });
    running.add(s.id);
    try {
      const names = fleet();
      const readings = (s.toRead || []).map(n => A.readProjectDoc(projects(), n)).filter(Boolean);
      const prompt = A.backgroundPrompt({ sheet: s.sheet, transcript: s.transcript, fleet: names, readings, asked: s.forVoice || [] });
      const r = await call(prompt, { model: bg.model, timeoutMs: BACKGROUND_TIMEOUT_MS });
      const parsed = r?.ok ? A.parseBackground(r.text, names) : { ok: false, why: r?.why || 'pas de réponse' };
      // Re-read: the sheet may have been edited by hand while the model was thinking.
      const fresh = store.read(s.id) || s;
      const u = fresh.usage || {};
      const usage = { ...u, backgroundRuns: (u.backgroundRuns || 0) + 1, backgroundByModel: { ...(u.backgroundByModel || {}), [bg.model]: ((u.backgroundByModel || {})[bg.model] || 0) + 1 } };
      if (!parsed.ok) {
        store.write({ ...fresh, usage });
        log(`[atelier] ${s.id} : fond ${bg.model} sans réponse exploitable (${parsed.why})`);
        return res.status(502).json({ ok: false, error: `le fond (${bg.model}) n’a pas rendu de réponse exploitable : ${parsed.why}` });
      }
      // A note already handed to the voice is not handed again.
      const already = (fresh.forVoice || []).map(q => q.toLowerCase());
      const forVoice = parsed.forVoice.filter(q => !already.includes(q.toLowerCase()));
      const next = store.write({
        ...fresh, usage,
        background: { provider: bg.provider, model: bg.model },
        sheet: A.applySheetPatch(fresh.sheet, parsed.patch),
        forVoice: [...(fresh.forVoice || []), ...forVoice].slice(-60),
        toRead: parsed.read,
      });
      res.json({ ok: true, session: view(next), forVoice, note: forVoice.length ? A.voiceNote(forVoice) : null });
    } finally {
      running.delete(s.id);
    }
  });

  app.post('/api/atelier/sessions/:id/handoff', sameOriginOnly, express.json({ limit: '2kb' }), (req, res) => {
    const s = load(req, res);
    if (!s) return;
    if (req.body?.confirm === true) {
      if (!s.handoff?.file) return res.status(409).json({ ok: false, error: 'rien de préparé' });
      const next = store.write({ ...s, handoff: { ...s.handoff, sentAt: now().toISOString(), ...(typeof req.body.ticket === 'string' ? { ticket: req.body.ticket.slice(0, 80) } : {}) } });
      return res.json({ ok: true, session: view(next) });
    }
    fs.mkdirSync(attachmentsDir, { recursive: true });
    const file = path.join(attachmentsDir, `att-${now().getTime()}-${crypto.randomBytes(4).toString('hex')}.md`);
    fs.writeFileSync(file, A.handoffDocument(s));
    store.write({ ...s, handoff: { preparedAt: now().toISOString(), file } });
    res.json({ ok: true, project: conductorName(), prompt: A.handoffPrompt(s), videoPaths: [file] });
  });
}
