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
  const MARK = { turn: "●", "lane-turn": "●", "verify-job": "⏳", "pipeline-run": "⇄", "pipeline-paused": "❓", unregistered: "⚠" };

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
      const html = rowsHtml(st.data) || `<div class="ab-row ab-calm">${esc(C ? C.counterText(0) : "")}</div>`;
      const body = board.querySelector(".ab-body");
      if (body && body._html !== html) { body.innerHTML = html; body._html = html; }
      // A panel opened from the counter, never a block in the page flow: 30 live works must not
      // push the chef thread off the screen.
      board.hidden = !st.open;
    }
    // Les cadres relisent l'activité (renderRail ne réécrit que ce qui change).
    try { global.Salle?.renderRail?.(); } catch { /* rail pas encore prêt */ }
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

  global.ActivityBoard = { rowsHtml, of, poll, get data() { return st.data; } };
})(globalThis);
