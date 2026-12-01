// public/services-board.js — « Services du serveur » : the fleet's permanent services, apart from the musicians' work
//
// User request (2026-12-01, verbatim): « Il faut faire la différence entre les services lancés
// sur le serveur (bookhaven, soundhive, vubox, ...) et les musiciens qui tournent. Il faut une
// distinction beaucoup plus nette ».
//
// Two notions, never mixed:
//   - the musicians' WORK (turns, verifications, releases, detached tasks): the « N activités en
//     cours » counter (#activity-count), its panel and the musicians' cards (activity-board.js,
//     salle.js);
//   - the server's SERVICES (servers, watchdogs, tooling servers): this counter (#services-count,
//     « ⚙ running · ⊘ stopped ») and its own panel (#services-board), a table: service, project,
//     state, port, since when, health link, visible window. Never on a card, never in the
//     musicians' counter.
// Reads the data activity-board.js already polls (GET /api/activity: `services`, `windows`): no
// request of its own. No import nor export: sets globalThis.ServicesBoard.
(function (global) {
  "use strict";
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const LOOPBACK = /^(?:127\.\d+\.\d+\.\d+|localhost|\[::1\])$/i;

  /**
   * The health link as the browser can open it (pure): a loopback address becomes the dashboard's
   * own host (the services run on the same machine as the dashboard, reached over Tailscale from
   * the phone); only http(s); null otherwise.
   */
  function healthHref(url, pageHost = "") {
    let u;
    try { u = new URL(String(url || "")); } catch { return null; }
    if (!/^https?:$/.test(u.protocol)) return null;
    if (LOOPBACK.test(u.hostname) && pageHost && !LOOPBACK.test(pageHost)) u.hostname = pageHost;
    return u.href;
  }

  /** Rows of the table (pure): services sorted by project then name, with their visible window. */
  function rowsOf(services, windows) {
    const wins = Array.isArray(windows) ? windows : [];
    return (Array.isArray(services) ? services : [])
      .filter(Boolean)
      .map((s) => Object.freeze({ ...s, windowInfo: wins.find((w) => w.project === s.project && w.service === s.name) || null }))
      .sort((a, b) => String(a.project).localeCompare(String(b.project)) || String(a.name).localeCompare(String(b.name)));
  }

  /** The table of services (pure, tested under Node). `project`: one project only (its page). */
  function tableHtml(services, windows, { pageHost = "", project = "" } = {}) {
    const C = global.ActivityCore;
    const rows = rowsOf(services, windows).filter((s) => !project || s.project === project);
    if (!C || !rows.length) return "";
    const head = `<thead><tr><th>Service</th>${project ? "" : "<th>Projet</th>"}<th>État</th><th>Port</th><th>Depuis</th><th>Santé</th><th>Fenêtre</th></tr></thead>`;
    const body = rows.map((s) => {
      const running = s.state === "running";
      const href = healthHref(s.health, pageHost);
      const kind = [s.tooling ? "outillage" : "", s.declared ? "" : "reconnu, non déclaré"].filter(Boolean).join(" · ");
      const win = s.window || s.windowInfo
        ? `<span class="svc-win" title="${esc(`fenêtre de console visible${s.windowInfo?.title ? ` « ${s.windowInfo.title} »` : ""} — à relancer sans fenêtre (bg.mjs service)`)}">🪟 visible</span>`
        : `<span class="svc-dim">aucune</span>`;
      const dim = `<span class="svc-dim">—</span>`;
      // One element per cell: on a phone each cell is a « label | value » grid.
      return `<tr class="svc-row" data-service="${esc(s.name)}" data-project="${esc(s.project)}" data-svc-state="${running ? "running" : "stopped"}"${s.declared ? ' data-declared="1"' : ""} title="${esc([s.why, s.cmd].filter(Boolean).join(" — "))}">
          <td data-label="Service"><span><span class="svc-mark">⚙</span> <b>${esc(s.name)}</b>${kind ? `<span class="svc-kind">${esc(kind)}</span>` : ""}</span></td>
          ${project ? "" : `<td data-label="Projet"><span>${esc(s.project)}</span></td>`}
          <td data-label="État"><span class="svc-state">${running ? "● en marche" : "⊘ arrêté"}</span></td>
          <td data-label="Port">${s.port ? `<span>${esc(s.port)}</span>` : dim}</td>
          <td data-label="Depuis">${running && s.sinceMs != null ? `<span>${esc(C.duration(s.sinceMs))}</span>` : dim}</td>
          <td data-label="Santé">${href ? `<a class="svc-health" href="${esc(href)}" target="_blank" rel="noopener noreferrer" title="${esc(s.health)}">ouvrir ↗</a>` : dim}</td>
          <td data-label="Fenêtre">${win}</td>
        </tr>`;
    }).join("");
    return `<table class="svc-table">${head}<tbody>${body}</tbody></table>`;
  }

  /** The panel's body (pure): a one-line reminder of what it is, then the table. */
  function boardHtml(data, { pageHost = "" } = {}) {
    const C = global.ActivityCore;
    if (!C) return "";
    const services = data?.services || [];
    const note = `<div class="svc-note">${esc(C.servicesCounterText(services))}. Serveurs et gardiens qui tournent en permanence : ce n’est pas le travail des musiciens (celui-là est dans « Activité en cours »).</div>`;
    return note + (tableHtml(services, data?.windows, { pageHost }) || "");
  }

  // Confined mutable UI state of this panel (open or closed, last painted html).
  const st = { open: false, data: null };

  function paint(data = st.data) {
    st.data = data;
    const C = global.ActivityCore;
    const count = document.getElementById("services-count");
    if (count && C) {
      const c = C.serviceCounts(data?.services);
      const text = C.servicesCounterText(data?.services);
      count.hidden = !c.total;
      count.querySelector(".sc-run").textContent = String(c.running);
      const stop = count.querySelector(".sc-stop");
      stop.textContent = c.stopped ? `⊘${c.stopped}` : "";
      count.dataset.svc = c.stopped ? "stopped" : "ok";
      count.title = `${text} — cliquer pour le tableau des services du serveur`;
      count.setAttribute("aria-label", `Services du serveur : ${text}`);
      count.setAttribute("aria-expanded", String(st.open));
    }
    const board = document.getElementById("services-board");
    if (board) {
      const html = boardHtml(data, { pageHost: location.hostname });
      const body = board.querySelector(".svb-body");
      if (body && body._html !== html) { body.innerHTML = html; body._html = html; }
      board.hidden = !st.open;
    }
  }

  function setOpen(open) {
    st.open = open;
    if (open) global.ActivityBoard?.close?.();
    paint();
  }
  function close() { if (st.open) setOpen(false); }

  function start() {
    const count = document.getElementById("services-count");
    if (count) count.addEventListener("click", (e) => { e.stopPropagation(); setOpen(!st.open); });
    document.addEventListener("keydown", (e) => { if (e.key === "Escape" && st.open) setOpen(false); });
    document.addEventListener("click", (e) => {
      const board = document.getElementById("services-board");
      if (st.open && board && !board.contains(e.target)) setOpen(false);
    });
    paint(global.ActivityBoard?.data || null);
  }
  if (typeof document !== "undefined") {
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start); else start();
  }

  global.ServicesBoard = { healthHref, rowsOf, tableHtml, boardHtml, paint, close, get open() { return st.open; } };
})(globalThis);
