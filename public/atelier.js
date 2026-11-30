// Atelier vocal (2026-11-29): talk a project through by voice.
// Audio: WebRTC straight between this browser and OpenAI; the SDP offer goes to
// our server, which alone holds the key and answers with OpenAI's SDP (engine of
// psyAI's live-session.mjs). The transcript is copied to the server, where the
// background model reads it, keeps the sheet and returns notes for the voice.
(function (global) {
  "use strict";

  // ── Pure part (tested by scripts/_test_atelier.mjs) ─────────────────────────
  const LIVE_ROLES = { "session.input_transcript.delta": "user", "session.output_transcript.delta": "assistant" };

  /** A data-channel event → transcript fragments `[{role, text, final?}]` (live and realtime shapes). */
  function fragmentsOf(event) {
    if (!event || typeof event.type !== "string") return [];
    const role = LIVE_ROLES[event.type];
    if (role && typeof event.delta === "string" && event.delta) return [{ role, text: event.delta }];
    if (event.type === "conversation.item.input_audio_transcription.completed" && typeof event.transcript === "string" && event.transcript.trim()) {
      return [{ role: "user", text: event.transcript.trim(), final: true }];
    }
    if (event.type === "response.output_audio_transcript.delta" && typeof event.delta === "string" && event.delta) return [{ role: "assistant", text: event.delta }];
    return [];
  }

  /** The event that hands the background's note to the voice, per API shape. */
  function noteEvent(api, text, id) {
    if (api === "realtime") {
      return { type: "conversation.item.create", event_id: id, item: { type: "message", role: "system", content: [{ type: "input_text", text }] } };
    }
    return { type: "session.instructions.append", event_id: id, content: text, delegation_id: null };
  }

  function minutesLabel(seconds) {
    const m = Math.round((Number(seconds) || 0) / 6) / 10;
    return `${String(m).replace(".", ",")} min de voix`;
  }

  global.AtelierCore = { fragmentsOf, noteEvent, minutesLabel };
  if (!document.getElementById("at-start")) return;

  // ── Page ─────────────────────────────────────────────────────────────────────
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const ICE_TIMEOUT_MS = 3000;
  const FLUSH_MS = 2500;
  const USAGE_MS = 15000;
  const THINK_EVERY_MS = 30000;

  // Confined page state (UI, live connection, timers): replaced field by field.
  const st = {
    config: null, session: null, live: null, pending: [], thinking: false,
    wantThink: false, lastThinkAt: 0, userSinceThink: false, lastRole: null, sheetTimer: null,
  };

  async function api(url, opts = {}) {
    const r = await fetch(url, { ...opts, headers: { "Content-Type": "application/json", ...(opts.headers || {}) } });
    let j = null;
    try { j = await r.json(); } catch { /* empty body */ }
    if (!r.ok) throw Object.assign(new Error(j?.error || `HTTP ${r.status}`), { status: r.status, busy: j?.busy });
    return j;
  }
  const sid = () => st.session?.id;
  const url = (tail = "") => `/api/atelier/sessions/${encodeURIComponent(sid())}${tail}`;

  function status(text, kind) { const el = $("at-status"); el.textContent = text; el.dataset.kind = kind || ""; }
  function banner(text, kind) { const el = $("at-banner"); el.hidden = !text; el.textContent = text || ""; el.dataset.kind = kind || ""; }

  // ── Model selectors ────────────────────────────────────────────────────────
  const bgValue = (b) => `${b.provider}|${b.model}`;
  function fillSelectors() {
    const c = st.config;
    $("at-voice").innerHTML = c.voices.map(v => `<option value="${esc(v.id)}">${esc(v.label)}</option>`).join("");
    $("at-background").innerHTML = c.backgrounds.map(b => `<option value="${esc(bgValue(b))}">${esc(b.label)}</option>`).join("");
    selectModels(c.defaults.voice, c.defaults.background);
  }
  function selectModels(voice, background) {
    $("at-voice").value = voice;
    const v = bgValue(background);
    const sel = $("at-background");
    if (![...sel.options].some(o => o.value === v)) sel.insertAdjacentHTML("beforeend", `<option value="${esc(v)}">${esc(background.model)}</option>`);
    sel.value = v;
  }
  const chosenBackground = () => { const [provider, model] = $("at-background").value.split("|"); return { provider, model }; };

  // ── Sessions ───────────────────────────────────────────────────────────────
  async function loadSessions(selectId) {
    const j = await api("/api/atelier/sessions");
    $("at-session").innerHTML = `<option value="">— nouvelle —</option>` + j.sessions.map(s =>
      `<option value="${esc(s.id)}">${esc(s.titre || "sans titre")} · ${esc(String(s.updatedAt).slice(0, 16).replace("T", " "))}${s.handoff?.sentAt ? " · confiée" : ""}</option>`).join("");
    $("at-session").value = selectId || "";
  }
  async function ensureSession() {
    if (st.session) return st.session;
    const j = await api("/api/atelier/sessions", { method: "POST", body: JSON.stringify({ voice: $("at-voice").value, background: chosenBackground() }) });
    showSession(j.session);
    await loadSessions(j.session.id);
    return st.session;
  }
  function showSession(s) {
    st.session = s;
    if (s) selectModels(s.voice, s.background);
    renderSheet();
    renderTranscript(s?.transcript || []);
    renderNotes(s?.forVoice || []);
    $("at-cost").textContent = minutesLabel(s?.usage?.voiceSeconds || 0);
    $("at-handoff-status").textContent = s?.handoff?.sentAt ? `confiée au chef le ${s.handoff.sentAt.slice(0, 16).replace("T", " ")}` : "";
  }

  // ── Transcript and notes ───────────────────────────────────────────────────
  function renderTranscript(list) {
    const el = $("at-transcript");
    el.innerHTML = list.map(t => `<li data-role="${t.role === "user" ? "user" : "assistant"}"><span class="at-who">${t.role === "user" ? "Vous" : "Voix"}</span>${esc(t.text)}</li>`).join("");
    el.scrollTop = el.scrollHeight;
  }
  function renderNotes(list) { $("at-notes").innerHTML = list.slice(-8).map(n => `<li>${esc(n)}</li>`).join(""); }

  function onFragments(frags) {
    if (!frags.length) return;
    st.pending = [...st.pending, ...frags];
    for (const f of frags) {
      if (f.role === "user") st.userSinceThink = true;
      // The user stopped and the voice answers (or the user's words came final): time to think.
      if ((st.lastRole === "user" && f.role === "assistant") || (f.role === "user" && f.final)) st.wantThink = true;
      st.lastRole = f.role;
    }
  }
  async function flush() {
    if (!st.pending.length || !sid()) return;
    const fragments = st.pending;
    st.pending = [];
    try {
      const j = await api(url("/transcript"), { method: "POST", body: JSON.stringify({ fragments }) });
      st.session = { ...st.session, transcript: j.transcript };
      renderTranscript(j.transcript);
    } catch (e) { st.pending = [...fragments, ...st.pending]; status(`Transcription non enregistrée : ${e.message}`, "err"); }
    if (st.wantThink || (st.userSinceThink && Date.now() - st.lastThinkAt > THINK_EVERY_MS)) think(false);
  }

  // ── Background ─────────────────────────────────────────────────────────────
  async function think(manual) {
    if (st.thinking || !sid()) return;
    st.wantThink = false; st.userSinceThink = false; st.lastThinkAt = Date.now();
    st.thinking = true; $("at-thinking").hidden = false; $("at-think").disabled = true;
    try {
      await flushSheetNow();
      const j = await api(url("/analyze"), { method: "POST", body: JSON.stringify({ background: chosenBackground() }) });
      st.session = j.session;
      renderSheet(); renderNotes(j.session.forVoice || []);
      const opt = $("at-session").querySelector(`option[value="${CSS.escape(sid())}"]`);
      if (opt && j.session.sheet?.titre && !opt.textContent.startsWith(j.session.sheet.titre)) opt.textContent = opt.textContent.replace(/^[^·]*/, `${j.session.sheet.titre} `);
      if (j.note && st.live) st.live.send(noteEvent(st.live.api, j.note, `fond-${Date.now()}`));
      if (manual && j.skipped) status("Rien à relire pour l’instant : parlez d’abord.");
    } catch (e) {
      if (!e.busy) status(e.message, "err");
    } finally {
      st.thinking = false; $("at-thinking").hidden = true; $("at-think").disabled = false;
    }
  }

  // ── Sheet (keyboard edits) ─────────────────────────────────────────────────
  function renderSheet() {
    const s = st.session?.sheet || { titre: "", but: "" };
    if (document.activeElement !== $("at-titre")) $("at-titre").value = s.titre || "";
    if (document.activeElement !== $("at-but")) $("at-but").value = s.but || "";
    const sections = (st.config?.sections || []).filter(x => !x.single);
    $("at-lists").innerHTML = sections.map(sec => `
      <div class="at-section" data-section="${esc(sec.id)}">
        <h3>${esc(sec.label)}</h3>
        <ul>${(s[sec.id] || []).map((item, i) => `<li><span>${esc(item)}</span><button type="button" data-remove="${i}" title="Retirer" aria-label="Retirer « ${esc(item)} »">✕</button></li>`).join("")}</ul>
        <form class="at-add"><input type="text" maxlength="600" placeholder="ajouter…" aria-label="Ajouter à ${esc(sec.label)}"><button class="at-btn" type="submit">+</button></form>
      </div>`).join("");
  }
  function editedSheet(change) {
    const s = st.session?.sheet || {};
    return change({ ...s, titre: $("at-titre").value, but: $("at-but").value });
  }
  async function saveSheet(sheet) {
    await ensureSession();
    const j = await api(url(), { method: "PATCH", body: JSON.stringify({ sheet }) });
    st.session = { ...st.session, sheet: j.session.sheet };
    renderSheet();
  }
  function scheduleSheetSave() {
    clearTimeout(st.sheetTimer);
    st.sheetTimer = setTimeout(() => { st.sheetTimer = null; saveSheet(editedSheet(s => s)).catch(e => status(e.message, "err")); }, 700);
  }
  async function flushSheetNow() {
    if (!st.sheetTimer) return;
    clearTimeout(st.sheetTimer); st.sheetTimer = null;
    await saveSheet(editedSheet(s => s));
  }

  // ── Voice (WebRTC) ─────────────────────────────────────────────────────────
  const waitForIce = (pc) => new Promise((resolve) => {
    if (pc.iceGatheringState === "complete") return resolve();
    const t = setTimeout(resolve, ICE_TIMEOUT_MS);
    pc.addEventListener("icegatheringstatechange", () => { if (pc.iceGatheringState === "complete") { clearTimeout(t); resolve(); } });
    return undefined;
  });

  async function start() {
    if (st.live) return;
    $("at-start").disabled = true;
    status("Ouverture du micro…");
    let mic = null, pc = null;
    try {
      await ensureSession();
      await flushSheetNow();
      mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      const [track] = mic.getAudioTracks();
      pc = new RTCPeerConnection();
      const channel = pc.createDataChannel("oai-events");
      pc.addEventListener("track", (e) => { $("at-audio").srcObject = new MediaStream([e.track]); });
      pc.addTrack(track, mic);
      const voice = st.config.voices.find(v => v.id === st.session.voice);
      const live = {
        pc, mic, track, channel, api: voice?.api || "live", startedAt: performance.now(), usageSeconds: null,
        send: (ev) => { if (channel.readyState === "open") channel.send(JSON.stringify(ev)); },
        timers: [],
      };
      channel.addEventListener("message", ({ data }) => {
        let ev; try { ev = JSON.parse(data); } catch { return; }
        onFragments(fragmentsOf(ev));
        if (ev.type === "session.usage.updated" || ev.type === "session.closed") live.usageSeconds = ev.usage?.seconds ?? live.usageSeconds;
        if (ev.type === "error") status(`OpenAI a signalé une erreur${/^\w+$/.test(ev.error?.code || "") ? ` (${ev.error.code})` : ""}.`, "err");
      });
      pc.addEventListener("connectionstatechange", () => { if (pc.connectionState === "failed" && st.live === live) stop("connexion perdue"); });
      status("Connexion à la voix…");
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      await waitForIce(pc);
      const r = await fetch(url("/offer"), { method: "POST", headers: { "Content-Type": "application/sdp" }, body: pc.localDescription.sdp });
      if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error(j.error || `HTTP ${r.status}`); }
      await pc.setRemoteDescription({ type: "answer", sdp: await r.text() });
      st.live = live;
      live.timers = [setInterval(flush, FLUSH_MS), setInterval(reportUsage, USAGE_MS)];
      document.body.dataset.live = "1";
      $("at-start").textContent = "■ Arrêter";
      $("at-mute").hidden = false; $("at-mute").textContent = "🎤 Couper le micro"; $("at-mute").setAttribute("aria-pressed", "false");
      $("at-voice").disabled = true;
      status("En conversation : parlez, décrivez votre projet.");
    } catch (e) {
      try { mic?.getTracks().forEach(t => t.stop()); pc?.close(); } catch { /* already closed */ }
      status(e.name === "NotAllowedError" ? "Micro refusé par le navigateur : autorisez-le pour cette page." : e.message, "err");
    } finally { $("at-start").disabled = false; }
  }

  const callSeconds = (live) => (live.usageSeconds != null ? live.usageSeconds : (performance.now() - live.startedAt) / 1000);
  async function reportUsage(ended) {
    const live = st.live;
    if (!live || !sid()) return;
    try {
      const j = await api(url("/usage"), { method: "POST", body: JSON.stringify({ callSeconds: Math.round(callSeconds(live)), ended: ended === true }) });
      $("at-cost").textContent = minutesLabel(j.voiceSeconds);
      st.session = { ...st.session, usage: { ...(st.session.usage || {}), voiceSeconds: j.voiceSeconds } };
    } catch { /* next report */ }
  }

  async function stop(reason) {
    const live = st.live;
    if (!live) return;
    if (live.api === "live") live.send({ type: "session.close" });
    live.timers.forEach(clearInterval);
    await flush();
    await reportUsage(true);
    st.live = null;
    try { live.track.stop(); live.pc.close(); } catch { /* already closed */ }
    $("at-audio").srcObject = null;
    document.body.dataset.live = "";
    $("at-start").textContent = "▶ Parler";
    $("at-mute").hidden = true;
    $("at-voice").disabled = false;
    status(reason ? `Conversation arrêtée (${reason}).` : "Conversation arrêtée.");
    if (st.userSinceThink || st.wantThink) think(false);
  }

  // ── Handoff to the chef (the composer's own route, with the attachment) ────
  async function handoff() {
    const btn = $("at-handoff");
    btn.disabled = true;
    try {
      if (st.live) await stop();
      await ensureSession();
      await flushSheetNow();
      const prep = await api(url("/handoff"), { method: "POST", body: "{}" });
      const sent = await api("/api/dispatch", { method: "POST", body: JSON.stringify({ project: prep.project, prompt: prep.prompt, videoPaths: prep.videoPaths }) });
      const j = await api(url("/handoff"), { method: "POST", body: JSON.stringify({ confirm: true, ticket: sent?.ticket || undefined }) });
      st.session = j.session;
      $("at-handoff-status").textContent = `Confiée au chef (${prep.project}) : fiche + transcription en pièce jointe.`;
      await loadSessions(sid());
    } catch (e) {
      $("at-handoff-status").textContent = `Échec de la remise : ${e.message}`;
    } finally { btn.disabled = false; }
  }

  // ── Wiring ─────────────────────────────────────────────────────────────────
  function wire() {
    $("at-start").addEventListener("click", () => (st.live ? stop() : start()));
    $("at-mute").addEventListener("click", () => {
      if (!st.live) return;
      const muted = st.live.track.enabled;
      st.live.track.enabled = !muted;
      if (st.live.api === "live") st.live.send({ type: muted ? "session.input_audio.mute" : "session.input_audio.unmute" });
      $("at-mute").setAttribute("aria-pressed", muted ? "true" : "false");
      $("at-mute").textContent = muted ? "🎤 Rouvrir le micro" : "🎤 Couper le micro";
    });
    $("at-think").addEventListener("click", () => think(true));
    $("at-handoff").addEventListener("click", handoff);
    $("at-voice").addEventListener("change", () => {
      if (sid()) api(url(), { method: "PATCH", body: JSON.stringify({ voice: $("at-voice").value }) }).then(j => { st.session = { ...st.session, voice: j.session.voice }; }).catch(e => status(e.message, "err"));
    });
    // The background can change at any time, even during a conversation: the next turn uses it.
    $("at-background").addEventListener("change", () => {
      if (sid()) api(url(), { method: "PATCH", body: JSON.stringify({ background: chosenBackground() }) }).then(j => { st.session = { ...st.session, background: j.session.background }; status(`Fond : ${j.session.background.model}.`); }).catch(e => status(e.message, "err"));
    });
    $("at-session").addEventListener("change", async () => {
      if (st.live) await stop();
      const id = $("at-session").value;
      if (!id) { showSession(null); selectModels(st.config.defaults.voice, st.config.defaults.background); return; }
      try { showSession((await api(`/api/atelier/sessions/${encodeURIComponent(id)}`)).session); } catch (e) { status(e.message, "err"); }
    });
    $("at-titre").addEventListener("input", scheduleSheetSave);
    $("at-but").addEventListener("input", scheduleSheetSave);
    $("at-lists").addEventListener("click", (e) => {
      const b = e.target.closest("[data-remove]");
      if (!b) return;
      const sec = b.closest("[data-section]").dataset.section;
      const i = Number(b.dataset.remove);
      saveSheet(editedSheet(s => ({ ...s, [sec]: (s[sec] || []).filter((_, k) => k !== i) }))).catch(err => status(err.message, "err"));
    });
    $("at-lists").addEventListener("submit", (e) => {
      e.preventDefault();
      const form = e.target.closest(".at-add");
      const input = form.querySelector("input");
      const text = input.value.trim();
      if (!text) return;
      const sec = form.closest("[data-section]").dataset.section;
      input.value = "";
      saveSheet(editedSheet(s => ({ ...s, [sec]: [...(s[sec] || []), text] }))).catch(err => status(err.message, "err"));
    });
    window.addEventListener("pagehide", () => { if (st.live) stop(); });
  }

  async function init() {
    wire();
    try {
      st.config = await api("/api/atelier/config");
      fillSelectors();
      renderSheet();
      await loadSessions("");
      if (!st.config.key.present) {
        banner("Aucune clé OpenAI côté serveur : la voix ne peut pas démarrer. Déposez-la dans secrets/openai.key de l’orchestrateur (la fiche et le fond restent utilisables).");
        $("at-start").disabled = true;
      }
      if (!global.RTCPeerConnection || !navigator.mediaDevices?.getUserMedia) {
        banner("Ce navigateur ne permet pas la conversation vocale (WebRTC ou micro indisponible ; en HTTP simple, le micro n’est permis que sur 127.0.0.1 ou en HTTPS).");
        $("at-start").disabled = true;
      }
    } catch (e) { banner(`Chargement impossible : ${e.message}`); }
  }
  init();
})(window);
