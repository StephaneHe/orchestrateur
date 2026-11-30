// public/verify-queue.js — file visible des vérifications lourdes (2026-11-24)
//
// Décision : « je retiens tout sauf le changement de modèle » (lot 1, « Ne plus
// attendre en boucle ») : une vérification longue tourne détachée
// (scripts/verify-job.mjs) ; la bande #verify-band montre, par projet, celle en
// cours, celles en attente (position, début et fin prévus) et les résultats des
// 30 dernières minutes. Lecture seule (/api/verify-jobs).
// Sans import ni export (comme regress-live.js) : pose globalThis.VerifyQueue.
(function (global) {
  "use strict";
  const POLL_MS = 10000, POLL_HIDDEN_MS = 30000;
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const OUTCOME = { ok: "verte", ko: "rouge", timeout: "arrêtée à son délai", error: "en erreur", refused: "refusée (non lancée)", cancelled: "annulée" };
  const MARK = { running: "⏳", waiting: "⌛", queued: "⌛", ok: "✓", ko: "✕", timeout: "✕", error: "✕", refused: "⊘", cancelled: "⊘" };

  function hm(iso) {
    const t = Date.parse(iso || "");
    if (!t) return "";
    const d = new Date(t);
    return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  }
  /** Texte de la ligne d'une vérification (pur, testé sous Node). */
  function rowText(j) {
    if (j.state === "running") return `en cours depuis ${hm(j.startedAt)} · fin prévue ${j.expectedEndAt ? hm(j.expectedEndAt) : "inconnue (première fois)"}`;
    if (j.state === "waiting" || j.state === "queued") {
      const start = j.expectedStartAt ? `début prévu ${hm(j.expectedStartAt)}` : "début inconnu";
      return `en attente (n° ${j.position}) · ${start}${j.expectedEndAt ? ` · fin prévue ${hm(j.expectedEndAt)}` : ""}${j.waitingFor ? ` · ${j.waitingFor}` : ""}`;
    }
    const commit = j.commitResult ? (j.commitResult.ok ? ` · commit ${j.commitResult.sha}` : " · commit non fait") : "";
    const cancel = j.outcome === "cancelled" && j.cancel?.reason ? ` · ${j.cancel.reason}` : "";
    return `${OUTCOME[j.outcome] || j.outcome} à ${hm(j.endedAt)}${cancel}${commit}${j.woke?.how ? ` · ${j.woke.how}` : ""}`;
  }
  function rowsHtml(data) {
    const rows = [...(data?.active || []), ...(data?.recent || [])];
    return rows.map((j) => {
      const key = j.state === "done" ? j.outcome : j.state;
      return `<div class="rg-row vq-row" data-verify="${esc(key)}" data-verify-id="${esc(j.id)}" data-project="${esc(j.project)}">
          <span class="rg-mark">${esc(MARK[key] || "·")}</span>
          <b class="rg-project">${esc(j.project)}</b>
          <span class="rg-title" title="${esc(j.command)}">Vérification${j.commit ? " + commit" : ""} : ${esc(j.label || j.command)}</span>
          <span class="rg-progress">${esc(rowText(j))}</span>
        </div>`;
    }).join("");
  }

  const st = { data: null, timer: null };
  function paint() {
    const band = document.getElementById("verify-band");
    if (!band) return;
    const html = rowsHtml(st.data);
    if (band._html !== html) { band.innerHTML = html; band._html = html; }
    band.hidden = !html;
  }
  async function poll() {
    clearTimeout(st.timer);
    try {
      const r = await fetch("/api/verify-jobs", { headers: { Accept: "application/json" }, credentials: "same-origin" });
      if (r.ok) { st.data = await r.json(); paint(); }
    } catch { /* serveur indisponible : la bande garde le dernier état */ }
    st.timer = setTimeout(poll, document.hidden ? POLL_HIDDEN_MS : POLL_MS);
  }
  function start() {
    if (!document.getElementById("verify-band")) return;
    poll();
    document.addEventListener("visibilitychange", () => { if (!document.hidden) poll(); });
  }
  if (typeof document !== "undefined") {
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start); else start();
  }

  global.VerifyQueue = { rowText, rowsHtml, poll, get data() { return st.data; } };
})(globalThis);
