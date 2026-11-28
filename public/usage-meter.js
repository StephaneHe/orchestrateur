// public/usage-meter.js — tiny usage gauges in the topbar: Claude and OpenAI
// (codex), 5-hour window and week.
//
// User request (2026-11-28): « un petit indicateur de l'état de la consommation
// des tokens openai et anthropic pour surveiller la fin des 5 heures et de la
// semaine. Visible en petit sur le dashboard », then « Essaies un indicateur
// visuel qui prendrait moins de place ».
//   - no permanent text: per provider two micro-gauges (5 h, week) coloured
//     green / orange / red by threshold, with a thin mark of the time elapsed in
//     the window (a fill above the mark = consuming faster than the clock);
//   - unknown window (no reading, or reset since the reading): dashed outline,
//     never an invented figure;
//   - all the figures (%, reset time) only on hover (title) or touch/click
//     (popover #usage-meter-pop);
//   - two variants: « barres » (default, the most compact) and « anneaux »;
//     chosen by localStorage `usageMeter.variant` or `?jauge=anneaux|barres`.
// Data: GET /api/usage-meter (files already on disk, no model call), every minute.
// No import or export: sets globalThis.UsageMeter.
(function (global) {
  "use strict";
  const POLL_MS = 60_000;
  const VARIANTS = ["barres", "anneaux"];
  const KEY = "usageMeter.variant";
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const hm = (d) => `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  const DAYS = ["dim.", "lun.", "mar.", "mer.", "jeu.", "ven.", "sam."];

  /** « 19:40 » today, « lun. 09:00 » another day. Pure (given now). */
  function resetLabel(iso, now = Date.now()) {
    const t = Date.parse(iso || "");
    if (!t) return "";
    const d = new Date(t);
    return new Date(now).toDateString() === d.toDateString() ? hm(d) : `${DAYS[d.getDay()]} ${hm(d)}`;
  }
  function inLabel(iso, now = Date.now()) {
    const ms = Date.parse(iso || "") - now;
    if (!(ms > 0)) return "";
    const m = Math.round(ms / 60_000);
    if (m < 60) return `dans ${m} min`;
    const h = Math.floor(m / 60);
    if (h < 48) return `dans ${h} h ${String(m % 60).padStart(2, "0")}`;
    return `dans ${Math.round(h / 24)} j`;
  }
  function windowText(name, w, now) {
    if (!w || !w.known) return `${name} : inconnu${w?.why ? ` (${w.why})` : ""}`;
    const r = w.resetsAt ? ` · reset ${resetLabel(w.resetsAt, now)}${inLabel(w.resetsAt, now) ? ` (${inLabel(w.resetsAt, now)})` : ""}` : " · reset inconnu";
    return `${name} : ${w.pct} %${r}`;
  }
  /** One line per window (provider × 5 h / week), the figures behind the gauges. Pure. */
  function detailLines(data, now = Date.now()) {
    return (data?.providers || []).flatMap(p => [`${p.label} — ${windowText("5 h", p.fiveHour, now)}`, `${p.label} — ${windowText("semaine", p.week, now)}`]);
  }

  // ── Drawing (pure: data → SVG string) ───────────────────────────────────────
  const cls = (w) => `um-w um-${w && w.known ? w.level : "unknown"}`;
  function bar(x, w) {
    const H = 16, W = 4;
    const parts = [`<g class="${cls(w)}" data-pct="${w && w.known ? w.pct : ""}">`,
      `<rect class="um-bg" x="${x}" y="0" width="${W}" height="${H}" rx="1"/>`];
    if (w && w.known) {
      const h = Math.max(w.pct > 0 ? 1 : 0, (w.pct / 100) * H);
      parts.push(`<rect class="um-fill" x="${x}" y="${(H - h).toFixed(2)}" width="${W}" height="${h.toFixed(2)}" rx="1"/>`);
      if (Number.isFinite(w.elapsed)) { const y = (H - w.elapsed * H).toFixed(2); parts.push(`<line class="um-tick" x1="${x - 0.8}" x2="${x + W + 0.8}" y1="${y}" y2="${y}"/>`); }
    }
    parts.push("</g>");
    return parts.join("");
  }
  function ring(r, w) {
    const C = 2 * Math.PI * r;
    const parts = [`<g class="${cls(w)}" data-pct="${w && w.known ? w.pct : ""}">`,
      `<circle class="um-bg" cx="9" cy="9" r="${r}"/>`];
    if (w && w.known) {
      parts.push(`<circle class="um-fill" cx="9" cy="9" r="${r}" stroke-dasharray="${((w.pct / 100) * C).toFixed(2)} ${C.toFixed(2)}" transform="rotate(-90 9 9)"/>`);
      if (Number.isFinite(w.elapsed)) {
        const a = w.elapsed * 2 * Math.PI - Math.PI / 2;
        parts.push(`<circle class="um-tick-dot" cx="${(9 + r * Math.cos(a)).toFixed(2)}" cy="${(9 + r * Math.sin(a)).toFixed(2)}" r="0.9"/>`);
      }
    }
    parts.push("</g>");
    return parts.join("");
  }
  function providerSvg(p, variant) {
    const label = esc(`${p.label} : 5 h et semaine`);
    if (variant === "anneaux") {
      return `<svg class="um-p um-rings" data-provider="${esc(p.provider)}" viewBox="0 0 18 18" aria-label="${label}">${ring(7.4, p.fiveHour)}${ring(3.8, p.week)}</svg>`;
    }
    return `<svg class="um-p um-bars" data-provider="${esc(p.provider)}" viewBox="-1 -0.5 11 17" aria-label="${label}">${bar(0, p.fiveHour)}${bar(5, p.week)}</svg>`;
  }
  function render(data, variant = "barres") {
    const v = VARIANTS.includes(variant) ? variant : "barres";
    return (data?.providers || []).map(p => providerSvg(p, v)).join("");
  }
  /** The worst level shown, for the frame colour. Pure. */
  function worst(data) {
    const order = ["unknown", "ok", "warn", "crit"];
    let best = "unknown";
    for (const p of data?.providers || []) for (const w of [p.fiveHour, p.week]) {
      const l = w && w.known ? w.level : "unknown";
      if (order.indexOf(l) > order.indexOf(best)) best = l;
    }
    return best;
  }

  // ── DOM ─────────────────────────────────────────────────────────────────────
  const st = { data: null, timer: null };
  function variantChosen() {
    try {
      const q = new URLSearchParams(global.location?.search || "").get("jauge");
      if (VARIANTS.includes(q)) return q;
      const s = global.localStorage?.getItem(KEY);
      if (VARIANTS.includes(s)) return s;
    } catch { /* storage refused */ }
    return "barres";
  }
  function paint() {
    const el = global.document?.getElementById("usage-meter");
    if (!el) return;
    const now = Date.now();
    const v = variantChosen();
    el.dataset.variant = v;
    el.dataset.level = st.data ? worst(st.data) : "unknown";
    const g = el.querySelector(".um-gauges");
    if (g) g.innerHTML = st.data ? render(st.data, v) : "";
    const lines = st.data ? detailLines(st.data, now) : ["Consommation : inconnue (serveur injoignable)"];
    el.title = lines.join("\n");
    el.setAttribute("aria-label", `Consommation des modèles. ${lines.join(". ")}`);
    const pop = global.document.getElementById("usage-meter-pop");
    if (pop) {
      pop.innerHTML = `<div class="ump-h">Consommation (5 h · semaine)</div>` +
        lines.map(l => `<div class="ump-l">${esc(l)}</div>`).join("") +
        `<div class="ump-f">Trait fin : temps écoulé de la fenêtre. Seuils : orange ≥ ${esc(st.data?.levels?.warn ?? 70)} %, rouge ≥ ${esc(st.data?.levels?.crit ?? 90)} %.` +
        ` <button type="button" class="ump-v" data-variant="${v === "barres" ? "anneaux" : "barres"}">Variante : ${v === "barres" ? "anneaux" : "barres"}</button></div>`;
    }
  }
  async function refresh() {
    try {
      const r = await fetch("/api/usage-meter", { headers: { Accept: "application/json" }, credentials: "same-origin" });
      st.data = r.ok ? await r.json() : null;
    } catch { st.data = null; }
    paint();
  }
  function togglePop(force) {
    const pop = global.document.getElementById("usage-meter-pop");
    const el = global.document.getElementById("usage-meter");
    if (!pop || !el) return;
    const open = force ?? pop.hidden;
    pop.hidden = !open;
    el.setAttribute("aria-expanded", open ? "true" : "false");
  }
  function mount() {
    const el = global.document?.getElementById("usage-meter");
    if (!el) return;
    el.hidden = false;
    el.addEventListener("click", (e) => { e.stopPropagation(); togglePop(); });
    el.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); togglePop(); } else if (e.key === "Escape") togglePop(false); });
    const pop = global.document.getElementById("usage-meter-pop");
    pop?.addEventListener("click", (e) => {
      e.stopPropagation();
      const b = e.target.closest?.(".ump-v");
      if (b) { try { global.localStorage?.setItem(KEY, b.dataset.variant); } catch { /* */ } paint(); }
    });
    global.document.addEventListener("click", () => togglePop(false));
    global.document.addEventListener("visibilitychange", () => { if (global.document.visibilityState === "visible") refresh(); });
    refresh();
    st.timer = setInterval(refresh, POLL_MS);
  }

  global.UsageMeter = { render, detailLines, resetLabel, worst, refresh, paint, VARIANTS, _state: st };
  if (global.document) {
    if (global.document.readyState === "loading") global.document.addEventListener("DOMContentLoaded", mount);
    else mount();
  }
})(globalThis);
