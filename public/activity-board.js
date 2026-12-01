// public/activity-board.js — « Activité en cours » : tout ce qui travaille, volet ouvert par le compteur de l’en-tête
//
// Plainte utilisateur (2026-11-26) : « je dois voir tout ce qu'il se passe. Ce n'est
// toujours pas le cas » ; précision : « Je veux pouvoir être sûr de savoir s'il y a une
// activité du premier coup d'oeil ».
//
// Lit GET /api/activity (scripts/live-activity.mjs) toutes les 10 s : une ligne par
// travail vivant, tous musiciens (tours, vérifications, mises en prod, intégrations,
// pipelines, tâches détachées inscrites ou non), plus les décisions attendues ; le
// compteur #activity-count de l'en-tête (« N activités en cours », 0 = tout est calme) ;
// et l'activité de chaque musicien pour l'indicateur de son cadre (salle.js).
// Sans import ni export : pose globalThis.ActivityBoard.
(function (global) {
  "use strict";
  const POLL_MS = 10000, POLL_HIDDEN_MS = 30000;
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const MARK = { turn: "●", "lane-turn": "●", "verify-job": "⏳", "pipeline-run": "⇄", "pipeline-paused": "❓", unregistered: "⚠", window: "🪟" };

  /** Lignes de la vue (pur, testé sous Node). */
  function rowsHtml(data, now = Date.now()) {
    const C = global.ActivityCore;
    if (!data || !C) return "";
    const rows = [...(data.items || []), ...(data.waiting || [])];
    return rows.map((it) => {
      const waiting = it.kind === "pipeline-paused";
      const act = waiting ? "waiting" : it.kind === "turn" || it.kind === "lane-turn" ? "turn" : "background";
      return `<div class="ab-row" data-act="${esc(act)}" data-kind="${esc(it.kind)}" data-project="${esc(it.project)}"${it.registered === false ? ' data-unregistered="1"' : ""}>
          <span class="ab-mark">${esc(MARK[it.kind] || "◐")}</span>
          <b class="ab-project">${esc(it.project)}</b>
          <span class="ab-text">${esc(C.itemText(it, now))}</span>
        </div>`;
    }).join("");
  }

  // Demande utilisateur (2026-11-27) : « Il faudra aussi penser, après tout ce qui est en
  // ligne, à un affichage clair sur le dashboard et dans la page du musicien, de l'occupation
  // des files… » — couloirs occupés (par quelle tâche, depuis quand), vérification qui tient
  // la copie principale, tâches en file avec leur état. Même rendu dans le volet « Activité
  // en cours » (tous les musiciens) et dans la page du musicien (salle.js).
  const LANE_STATE = { input: "attend une réponse", paused: "en pause", running: "en cours" };
  const JOB_STATE = { running: "en cours", waiting: "attend le verrou des suites", queued: "en attente de son tour", delivered: "commitée à l’instant, réveil du musicien d’abord" };
  const since = (C, ms) => (ms != null ? ` · depuis ${C.duration(ms)}` : "");

  /** Is there anything to say about this occupancy (a taken lane, a held copy, a queue)? Pure. */
  function occupied(occ) {
    return !!occ && (occ.counts?.taken > 0 || !!occ.mainCopy || (occ.queue || []).length > 0);
  }

  /** Lignes d'occupation d'un musicien (pur, testé sous Node). `name` : affiché si donné. */
  function occupancyHtml(occ, { name = "" } = {}) {
    const C = global.ActivityCore;
    if (!occ || !C) return "";
    const lanes = occ.lanes || [];
    const queue = occ.queue || [];
    const head = `<div class="oc-head">${name ? `<b class="oc-name">${esc(name)}</b> · ` : ""}couloirs ${occ.counts.taken}/${lanes.length} occupé${occ.counts.taken > 1 ? "s" : ""}` +
      ` · file ${queue.length ? `${queue.length} tâche${queue.length > 1 ? "s" : ""} (${occ.counts.ready} prête${occ.counts.ready > 1 ? "s" : ""}, ${occ.counts.held} retenue${occ.counts.held > 1 ? "s" : ""})` : "vide"}</div>`;
    const laneRows = lanes.map((l) => {
      const where = l.lane === 0 ? "copie principale" : `couloir ${l.lane}`;
      const what = l.task
        ? `« ${esc(l.task.title || l.task.id || "tâche")} » — ${esc(LANE_STATE[l.task.state] || (l.turn ? "en cours" : l.task.state || "garée"))}`
        : l.turn ? "tour en cours" : "libre";
      return `<div class="oc-row" data-oc="lane" data-taken="${l.taken ? 1 : 0}"><span class="oc-mark">${l.taken ? "■" : "□"}</span><span class="oc-text">${esc(where)} : ${what}${l.taken ? esc(since(C, l.sinceMs)) : ""}</span></div>`;
    }).join("");
    const m = occ.mainCopy;
    const main = m
      ? `<div class="oc-row" data-oc="main-copy"><span class="oc-mark">⏳</span><span class="oc-text">copie principale tenue par ${m.delivery ? "la livraison" : "la vérification"} ${esc(m.job)}${m.label ? ` « ${esc(m.label)} »` : ""} — ${esc(JOB_STATE[m.state] || m.state)}${esc(since(C, m.sinceMs))}</span></div>`
      : "";
    const tasks = queue.map((t) => {
      const st = t.state === "held" ? `⏸ retenue${t.hold === "verifying" && t.ref ? ` (vérification ${t.ref})` : t.hold ? ` (${t.hold})` : ""}` : "▶ prête";
      return `<div class="oc-row" data-oc="queued" data-qstate="${esc(t.state)}"${t.why ? ` title="${esc(t.why)}"` : ""}><span class="oc-mark">${t.position}.</span><span class="oc-text">${esc(st)} · « ${esc(t.head)} »${esc(since(C, t.sinceMs))}${t.why ? `<span class="oc-why">${esc(t.why)}</span>` : ""}</span></div>`;
    }).join("");
    return `<div class="oc-block">${head}${laneRows}${main}${tasks}</div>`;
  }

  /** Volet du tableau de bord : l'occupation de chaque musicien qui a quelque chose (pur). */
  function occupancyBoardHtml(data) {
    const by = data?.byProject || {};
    const blocks = Object.keys(by).filter((p) => occupied(by[p].occupancy)).map((p) => occupancyHtml(by[p].occupancy, { name: p })).join("");
    return blocks ? `<div class="ab-head ab-occ-head">Couloirs et files</div>${blocks}` : "";
  }

  // Demande utilisateur (2026-12-01) : « Je vois toujours 3 projets en "Actif en fond". psyAI,
  // Ayor et Bookhaven. Que sont-ils en train de faire ? » — un service permanent s'affiche comme
  // service (état, port, depuis quand), séparément de l'activité ; les fenêtres visibles restent
  // signalées, à part.
  /** Services et fenêtres d'un musicien (pur, testé sous Node). `name` : affiché si donné. */
  function servicesHtml(entry, { name = "" } = {}) {
    const C = global.ActivityCore;
    const services = entry?.services || [];
    const windows = entry?.windows || [];
    if (!C || (!services.length && !windows.length)) return "";
    const who = name ? `<b class="ab-project">${esc(name)}</b>` : "";
    const svc = services.map((s) => `<div class="ab-row ab-service" data-service="${esc(s.name)}" data-svc-state="${esc(s.state)}"${s.declared ? ' data-declared="1"' : ""} title="${esc([s.why, s.cmd].filter(Boolean).join(" — "))}">
          <span class="ab-mark">${s.state === "running" ? "⚙" : "⊘"}</span>${who}<span class="ab-text">${esc(C.serviceText(s))}${s.declared ? "" : " · reconnu (non déclaré)"}</span>
        </div>`).join("");
    const win = windows.map((w) => `<div class="ab-row ab-window" data-window="${esc(w.pid)}" title="${esc(w.cmd || "")}">
          <span class="ab-mark">🪟</span>${who}<span class="ab-text">fenêtre visible${w.title ? ` « ${esc(w.title)} »` : ""}${w.service ? ` — service « ${esc(w.service)} »` : ""}${esc(since(C, w.sinceMs))} · à lancer sans fenêtre (bg.mjs service)</span>
        </div>`).join("");
    return svc + win;
  }

  /** Volet : services permanents et fenêtres visibles de tous les musiciens, hors activité (pur). */
  function servicesBoardHtml(data) {
    const by = data?.byProject || {};
    const blocks = Object.keys(by).map((p) => servicesHtml(by[p], { name: p })).join("");
    return blocks ? `<div class="ab-head ab-svc-head">Services permanents et fenêtres (pas une activité)</div>${blocks}` : "";
  }

  // Confined mutable UI state of this panel (poll timer, last data, open or closed).
  const st = { data: null, timer: null, open: false };
  function of(name) { return st.data?.byProject?.[name] || null; }

  function paint() {
    const C = global.ActivityCore;
    const count = document.getElementById("activity-count");
    if (count && C) {
      const n = st.data?.total || 0;
      const text = C.counterText(n);
      // The topbar shows only the dot and the number (one line on every width, 2026-11-29);
      // the sentence stays in the tooltip, the accessible name and the panel's title.
      if (count._t !== text) {
        count.querySelector(".ac-text").textContent = n ? String(n) : "";
        count.title = `${text} — cliquer pour le détail (vue « Activité en cours »)`;
        count.setAttribute("aria-label", text);
        count._t = text;
      }
      count.dataset.act = n ? "active" : (st.data?.waiting?.length ? "waiting" : "calm");
      count.setAttribute("aria-expanded", String(st.open));
    }
    const board = document.getElementById("activity-board");
    if (board) {
      const html = (rowsHtml(st.data) || `<div class="ab-row ab-calm">${esc(C ? C.counterText(0) : "")}</div>`) + occupancyBoardHtml(st.data) + servicesBoardHtml(st.data);
      const body = board.querySelector(".ab-body");
      if (body && body._html !== html) { body.innerHTML = html; body._html = html; }
      // A panel opened from the counter, never a block in the page flow: 30 live works must not
      // push the chef thread off the screen.
      board.hidden = !st.open;
    }
    // Les cadres relisent l'activité (renderRail ne réécrit que ce qui change).
    try { global.Salle?.renderRail?.(); } catch { /* rail pas encore prêt */ }
    try { global.Salle?.renderDiveOccupancy?.(); } catch { /* page du musicien fermée */ }
  }

  async function poll() {
    clearTimeout(st.timer);
    try {
      const r = await fetch("/api/activity", { headers: { Accept: "application/json" }, credentials: "same-origin" });
      if (r.ok) { st.data = await r.json(); paint(); }
    } catch { /* serveur indisponible : on garde le dernier état */ }
    st.timer = setTimeout(poll, document.hidden ? POLL_HIDDEN_MS : POLL_MS);
  }

  function start() {
    const count = document.getElementById("activity-count");
    const setOpen = (open) => { st.open = open; paint(); };
    if (count) count.addEventListener("click", (e) => { e.stopPropagation(); setOpen(!st.open); });
    document.addEventListener("keydown", (e) => { if (e.key === "Escape" && st.open) setOpen(false); });
    document.addEventListener("click", (e) => {
      const board = document.getElementById("activity-board");
      if (st.open && board && !board.contains(e.target)) setOpen(false);
    });
    poll();
    document.addEventListener("visibilitychange", () => { if (!document.hidden) poll(); });
  }
  if (typeof document !== "undefined") {
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start); else start();
  }

  global.ActivityBoard = { rowsHtml, occupancyHtml, occupancyBoardHtml, servicesHtml, servicesBoardHtml, occupied, of, poll, get data() { return st.data; } };
})(globalThis);
