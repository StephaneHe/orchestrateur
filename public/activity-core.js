// public/activity-core.js — ONE indicator of activity per musician, readable from afar
//
// User request (2026-11-26, verbatim): « Je veux pouvoir voir sur le tableau de
// bord qu'un musicien est actif ou a une tâche qui tourne ou n'importe quelle
// activité. Je veux pouvoir être sûr de savoir s'il y a une activité du premier
// coup d'oeil ».
//
// One rule, used by every card (dashboard; the Android app mirrors it in
// data/Activity.kt): any live work tied to the musician (turn, background
// process recorded or not, verification, release, integration, running
// pipeline, queue held behind it) makes the card active — never « au repos ».
//   turn        a turn is running (from /api/activity, or seen live in the stream)
//   background  no turn, but live work in the background
//   waiting     nothing running, a decision of yours is awaited (question, pause)
//   rest        truly nothing
// No import nor export (like turn-core.js): sets globalThis.ActivityCore.
(function (global) {
  "use strict";
  const LOOK = Object.freeze({
    turn: Object.freeze({ state: "turn", label: "● ACTIF", title: "un tour est en cours", animated: true }),
    background: Object.freeze({ state: "background", label: "◐ ACTIF EN FOND", title: "du travail tourne en arrière-plan", animated: true }),
    waiting: Object.freeze({ state: "waiting", label: "❓ TA DÉCISION", title: "rien ne tourne, ta réponse est attendue", animated: true }),
    rest: Object.freeze({ state: "rest", label: "○ au repos", title: "aucune activité", animated: false }),
  });
  const LIVE = new Set(["live", "think"]);

  /**
   * The indicator of a card (pure). `activity`: the musician's entry of /api/activity
   * ({state, items, headline}) or null; `liveState`: the card's own state from the stream
   * (live, think, input, idle, unread, error…). → {state, label, title, animated, headline}.
   */
  function indicator(activity, liveState) {
    const a = activity || { state: "rest", items: [] };
    let state;
    if (a.state === "turn" || LIVE.has(liveState)) state = "turn";
    else if (a.state === "background" || (a.items && a.items.length)) state = "background";
    else if (a.state === "waiting" || liveState === "input") state = "waiting";
    else state = "rest";
    return Object.freeze({ ...LOOK[state], headline: a.headline && a.headline !== "au repos" ? a.headline : "" });
  }

  /** The global counter of the header (pure). */
  function counterText(n) {
    const k = Math.max(0, Number(n) || 0);
    if (!k) return "tout est calme";
    return `${k} activité${k > 1 ? "s" : ""} en cours`;
  }

  /** « 18 min », « 2 h 05 » (pure). */
  function duration(ms) {
    const mn = Math.floor(Math.max(0, Number(ms) || 0) / 60000);
    if (mn < 1) return "< 1 min";
    if (mn < 60) return `${mn} min`;
    return `${Math.floor(mn / 60)} h ${String(mn % 60).padStart(2, "0")}`;
  }

  /** One line for an activity item: what · since when · progress · expected end (pure). */
  function itemText(it, now = Date.now()) {
    const parts = [it.label];
    if (it.sinceMs != null) parts.push(`depuis ${duration(it.sinceMs)}`);
    if (it.progress) parts.push(it.progress);
    const eta = Date.parse(it.etaAt || "");
    if (eta) parts.push(eta > now ? `fin estimée dans ${duration(eta - now)}` : "fin estimée dépassée");
    return parts.join(" · ");
  }

  // 2026-12-01 (« Je vois toujours 3 projets en "Actif en fond". psyAI, Ayor et Bookhaven. Que
  // sont-ils en train de faire ? ») : un service permanent (serveur, gardien) n'est pas une
  // activité ; /api/activity le donne à part (byProject[p].services) avec son état, son port et
  // depuis quand. indicator() ne le lit pas.
  /** « service « psyAI-server » · en marche · port 7789 · depuis 8 h 02 » (pur). */
  function serviceText(s) {
    // 2026-12-01 (« Pourquoi Ayor comme service ? ») : un serveur d'outillage (tooling) est dit tel.
    const parts = [`${s.tooling ? "service d’outillage" : "service"} « ${s.name} »`, s.state === "running" ? "en marche" : "arrêté"];
    if (s.port) parts.push(`port ${s.port}`);
    if (s.sinceMs != null) parts.push(`depuis ${duration(s.sinceMs)}`);
    if (s.window) parts.push("🪟 fenêtre visible");
    return parts.join(" · ");
  }

  // 2026-12-01 (« Il faut faire la différence entre les services lancés sur le serveur (bookhaven,
  // soundhive, vubox, ...) et les musiciens qui tournent. Il faut une distinction beaucoup plus
  // nette ») : the services have their own header counter, never the musicians' one.
  /** {running, stopped, total} of a list of services (pure). */
  function serviceCounts(services) {
    const list = Array.isArray(services) ? services : [];
    const running = list.filter((s) => s && s.state === "running").length;
    return Object.freeze({ running, stopped: list.length - running, total: list.length });
  }

  /** « 5 services en marche · 1 arrêté », « aucun service déclaré » (pure). */
  function servicesCounterText(services) {
    const c = serviceCounts(services);
    if (!c.total) return "aucun service connu sur le serveur";
    const parts = [`${c.running} service${c.running > 1 ? "s" : ""} en marche`];
    if (c.stopped) parts.push(`${c.stopped} arrêté${c.stopped > 1 ? "s" : ""}`);
    return parts.join(" · ");
  }

  global.ActivityCore = Object.freeze({ LOOK, indicator, counterText, duration, itemText, serviceText, serviceCounts, servicesCounterText });
})(globalThis);
