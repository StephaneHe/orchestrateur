// ============================================================================
// public/models.js — « MODELS PAR TÂCHE » (0.39.0 → 0.40.0 : pipelines)
// ============================================================================
//
// Niveau routé `#/models` de la salle. 14 pipelines en onglets ; chacun est un
// schéma de ses étapes dans l'ordre, avec ses boucles et ses retours dessinés.
// Sur chaque étape : quand / quoi, un exemple, et le menu de model (groupé par
// fournisseur, plus « Outil local » pour le travail média). Les étapes à
// variantes ont un menu par variante, repliable ; une variante vide hérite du
// model de l'étape.
//
// Données : `/api/model-catalog` (listes + capacités) et `/api/model-routing`
// (pipelines, choix, historique, migration). Un choix est enregistré dès qu'il
// change (PUT). Rien ici ne lance de tour : le branchement sur dispatch.mjs
// viendra plus tard.
//
// Désactivable sans redéploiement : `config.json` → `"ui": {"modelRouting":
// false}` (à chaud) ou `?models=0` (ce navigateur).
// ============================================================================
(function (global) {
  "use strict";

  const $  = (sel, root = document) => root.querySelector(sel);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, c =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  const LLM = ["anthropic", "openai", "nvidia", "openrouter"];
  const PLABEL = { anthropic: "Anthropic", openai: "OpenAI", nvidia: "NVIDIA", openrouter: "OpenRouter", local: "Outil local / non-LLM" };
  const PSHORT = { anthropic: "ANT", openai: "OAI", nvidia: "NV", openrouter: "OR", local: "LOCAL" };

  const LS = { disabled: "mr.disabled", pipeline: "mr.pipeline", open: "mr.openVariants", migration: "mr.migrationSeen", suggOnly: "mr.suggOnly" };
  const lsGet = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
  const lsSet = (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch { /* privé */ } };

  const st = {
    serverOn: true,
    open: false,
    loading: null,
    catalog: null,
    routing: null,
    pipeline: lsGet(LS.pipeline) || "dev",
    openVariants: new Set((lsGet(LS.open) || "").split(",").filter(Boolean)),
    suggOnly: lsGet(LS.suggOnly) === "1",   // only the cases with a pending suggested prompt
    undo: null,                // last suggestion decision, undoable for a few seconds
    optionsCache: new Map(),   // clé de besoin → HTML des options
    status: {},                // case → { kind: "saving"|"saved"|"error", text }
    error: null,
    refreshing: false,
    showHistory: false,
    showObs: false,            // panneau « Observation » (phase 1 des pipelines)
    showHealth: false,         // relevé de la mise en service générale (phase 7)
    health: null, healthError: null,
    obs: null,
    obsError: null,
    showKeys: false,           // panneau « Clés API » (0.43.0) — aucune valeur côté client
    keys: null,
    keysError: null,
    keyNotice: {},             // nom → message après une action
    showGaps: false,           // panneau « Lacunes proposées » (0.42.0)
    gaps: null,
    gapsError: null,
    gapNotice: null,           // message après Accepter / Rejeter
    highlight: null,           // case à mettre en évidence (lacune acceptée)
    reco: null,                // /api/model-recommendations (0.46.0), null si absent
    recoConfirm: null,         // { mode: one|empty, slot?, plan?, skipped?, busy?, error? }
    recoNotice: null,
    chef: null,                // /api/chef-model (0.245.0), null on an older server
    chefStatus: null,          // { kind: saving|saved|error, text }
    gPending: 0,
  };

  // ------------------------------------------------------------------------
  // Activation
  // ------------------------------------------------------------------------
  function localOff() { return lsGet(LS.disabled) === "1"; }
  function enabled() { return st.serverOn && !localOff(); }

  function readUrlParam() {
    const m = /[?&]models=([^&#]*)/.exec(location.search);
    if (!m) return;
    const v = decodeURIComponent(m[1]).toLowerCase();
    if (v === "0" || v === "off" || v === "non") lsSet(LS.disabled, "1");
    if (v === "1" || v === "on"  || v === "oui") lsSet(LS.disabled, null);
  }

  function applyUi(ui) {
    const on = !(ui && ui.modelRouting === false);
    if (on === st.serverOn) return;
    st.serverOn = on;
    syncEntryPoints();
    if (!enabled() && isRoute()) location.replace("#/");
  }

  function syncEntryPoints() {
    const on = enabled();
    const pill = document.getElementById("btn-models");
    if (pill) { pill.hidden = !on; pill.setAttribute("aria-pressed", st.open ? "true" : "false"); }
    const mi = document.querySelector('#topmenu [data-act="models"]');
    if (mi) mi.hidden = !on;
  }

  function isRoute() { return String(location.hash || "") === "#/models"; }
  function root() { return document.getElementById("models"); }

  // ------------------------------------------------------------------------
  // Données
  // ------------------------------------------------------------------------
  async function getJson(url, opts) {
    const r = await fetch(url, opts);
    let j = null;
    try { j = await r.json(); } catch { /* corps vide */ }
    if (!r.ok) {
      const e = new Error(j?.error || `HTTP ${r.status}`);
      e.status = r.status;
      throw e;
    }
    return j;
  }

  async function load(refresh) {
    if (st.loading) return st.loading;
    st.loading = (async () => {
      try {
        const [catalog, routing] = await Promise.all([
          getJson("/api/model-catalog" + (refresh ? "?refresh=1" : "")),
          getJson("/api/model-routing"),
        ]);
        if (!Array.isArray(routing.pipelines)) {
          throw Object.assign(new Error("ancien serveur"), { status: 426 });
        }
        st.catalog = catalog;
        st.routing = routing;
        st.error = null;
        // Suggestions de l'étude comparative (0.46.0) : facultatives — un serveur
        // plus ancien ne les a pas, la vue reste utilisable sans elles.
        st.reco = await getJson("/api/model-recommendations").catch(() => null);
        st.chef = await getJson("/api/chef-model").catch(() => null);
        st.optionsCache.clear();
        if (!pipeline()) st.pipeline = routing.pipelines[0].id;
      } catch (e) {
        st.error = e.status === 404 || e.status === 426
          ? "Le serveur ne connaît pas encore cette version de la vue : il doit être redémarré (version ≥ 0.40.0)."
          : `Chargement impossible : ${e.message}`;
      } finally {
        st.loading = null;
      }
    })();
    return st.loading;
  }

  const pipeline = () => st.routing?.pipelines?.find(p => p.id === st.pipeline) || null;
  const slotById = (id) => st.routing?.slots?.find(s => s.id === id) || null;
  const assigned = (slot) => st.routing?.assignments?.[slot] || null;
  const valueOf = (slot) => { const a = assigned(slot); return a ? `${a.provider}|${a.model}` : ""; };
  // Mode double model (0.44.0) : le second, optionnel, à côté du principal.
  const secondOf = (slot) => assigned(slot)?.second || null;
  const valueOf2 = (slot) => { const b = secondOf(slot); return b ? `${b.provider}|${b.model}` : ""; };

  function stepsOf(p) {
    const out = [];
    for (const n of p.flow) {
      if (n.kind === "loop") for (const s of n.steps) out.push(s);
      else out.push(n);
    }
    return out;
  }

  /** Model effectif d'une case : la sienne, sinon celle de son étape. */
  function effective(slotId) {
    const a = assigned(slotId);
    if (a) return a;
    const parts = slotId.split(".");
    return parts.length === 3 ? assigned(parts.slice(0, 2).join(".")) : null;
  }

  /** Famille d'un model (pour le conseil « autre famille »). */
  function family(a) {
    if (!a || a.provider === "local") return null;
    if (a.provider === "anthropic") return "Claude";
    if (a.provider === "openai") return "GPT";
    const v = String(a.model).replace(/^~/, "").split("/")[0].toLowerCase();
    const map = { anthropic: "Claude", openai: "GPT", google: "Gemini", meta: "Llama", "meta-llama": "Llama",
      "deepseek-ai": "DeepSeek", deepseek: "DeepSeek", moonshotai: "Kimi", qwen: "Qwen", "z-ai": "GLM",
      mistralai: "Mistral", "nv-mistralai": "Mistral", nvidia: "Nemotron", "x-ai": "Grok" };
    return map[v] || v;
  }

  // ------------------------------------------------------------------------
  // Menus déroulants
  // ------------------------------------------------------------------------
  function capLabel(c) { return st.routing?.caps?.[c] || c; }

  function optionsFor(slot) {
    const need = slot.need || { llm: "text", local: [] };
    const isVariant = !!slot.variant;
    // Étape d'action : un fournisseur sans harnais d'agent n'y est pas sélectionnable.
    const action = need.llm === "text" && !slot.judge;
    const key = `${need.llm}|${(need.local || []).join(",")}|${isVariant}|${action}`;
    if (st.optionsCache.has(key)) return st.optionsCache.get(key);
    let html = `<option value="">${isVariant ? "(model de l’étape)" : "(défaut du projet)"}</option>`;
    for (const p of LLM) {
      const c = st.catalog?.providers?.[p] || {};
      const all = c.models || [];
      const ok = need.llm ? all.filter(m => (m.caps || []).includes(need.llm)) : [];
      let label = `${PLABEL[p]} (${ok.length})`;
      let disabled = false;
      if (!need.llm) { label = `${PLABEL[p]} — un LLM ne convient pas ici`; disabled = true; }
      else if (!all.length) { label = `${PLABEL[p]} — liste indisponible`; disabled = true; }
      else if (!ok.length) { label = `${PLABEL[p]} — aucun model « ${capLabel(need.llm)} »`; disabled = true; }
      else if (action && st.routing?.agentHarness?.[p] === false) { label = `${PLABEL[p]} — 🔧 outillage en construction : pas encore pour une étape d’action (${ok.length})`; disabled = true; }
      else if (p === "openrouter" && c.disabled) { label = `${PLABEL[p]} — clé non configurée (${ok.length})`; disabled = true; }
      html += `<optgroup label="${esc(label)}" data-provider="${p}"${disabled ? " disabled" : ""}>`;
      for (const m of ok) {
        // Étude comparative : « dominé » (atténué, raison et source au survol),
        // « annoncé » (visible, non sélectionnable tant qu'il n'est pas dans la liste).
        const title = m.dominated ? `Dominé par ${m.dominated.by} : ${m.dominated.reason} (source : ${m.dominated.source})`
          : m.announced ? `${m.announced.note} (source : ${m.announced.source})` : (m.hint || "");
        const label = (m.label || m.id) + (m.dominated ? " · dominé" : "");
        html += `<option value="${esc(p + "|" + m.id)}"${title ? ` title="${esc(title)}"` : ""}${m.dominated ? ' class="is-dominated" data-dominated="1"' : ""}${m.unavailable ? ' disabled data-announced="1"' : ""}>${esc(label)}</option>`;
      }
      html += "</optgroup>";
    }
    if (need.local && need.local.length) {
      const tools = (st.catalog?.providers?.local?.models || []).filter(t => t.caps.some(x => need.local.includes(x)));
      const n = tools.filter(t => t.installed).length;
      html += `<optgroup label="${esc(`${PLABEL.local} (${n} installé${n > 1 ? "s" : ""})`)}" data-provider="local">`;
      for (const t of tools) html += `<option value="${esc("local|" + t.id)}"${t.installed ? "" : " disabled"}>${esc(t.label)}</option>`;
      html += "</optgroup>";
    }
    st.optionsCache.set(key, html);
    return html;
  }

  /** Un choix enregistré absent de la liste (ou incompatible) reste visible et sélectionné. */
  function ensureOption(sel, value) {
    if (!value) return;
    const existing = [...sel.options].find(o => o.value === value);
    if (existing && !existing.disabled && !existing.parentElement?.disabled) return;
    // Hors de tout groupe désactivé, juste sous l'option « hérité ».
    existing?.remove();
    const [p, ...rest] = value.split("|");
    const o = document.createElement("option");
    o.value = value;
    const gone = removedInfo(p, rest.join("|"));
    o.textContent = gone
      ? `⚠ obsolète : ${rest.join("|")} (retiré — ${gone.reason})`
      : `${PLABEL[p] || p} · ${rest.join("|")} (absent de la liste ou incompatible)`;
    if (gone) { o.dataset.obsolete = "1"; o.title = `Retiré : ${gone.reason} (source : ${gone.source}). Le choix est conservé tant que vous ne le changez pas.`; }
    // Juste après l'option « hérité », hors des groupes (options[1] est dans un
    // <optgroup> : insertBefore sur lui levait une exception).
    sel.insertBefore(o, sel.firstElementChild ? sel.firstElementChild.nextSibling : null);
  }

  /** Model retiré des listes par l'étude comparative (null sinon). */
  function removedInfo(provider, model) {
    return (st.catalog?.removed || []).find(r => r.provider === provider && r.model === model) || null;
  }

  function fillSelect(sel) {
    const slot = slotById(sel.dataset.slot);
    if (!slot) return;
    const second = sel.dataset.role === "second";
    sel.innerHTML = second
      ? optionsFor(slot).replace(/^<option value="">[^<]*<\/option>/, '<option value="">(aucun — exécution simple)</option>')
      : optionsFor(slot);
    const v = second ? valueOf2(slot.id) : valueOf(slot.id);
    ensureOption(sel, v);
    sel.value = v;
    sel.dataset.filled = "1";
  }

  // ------------------------------------------------------------------------
  // Rendu
  // ------------------------------------------------------------------------
  function fmtTime(iso) {
    if (!iso) return "";
    const d = new Date(iso);
    if (isNaN(d)) return "";
    const today = new Date().toDateString() === d.toDateString();
    return today
      ? d.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" })
      : d.toLocaleString("fr-FR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
  }

  function slotLabel(id) { return slotById(id)?.label || id; }

  function shortModel(a) {
    if (!a) return "";
    const m = String(a.model);
    return m.length > 26 ? m.slice(0, 25) + "…" : m;
  }

  function sourcesHtml() {
    const c = st.catalog?.providers || {};
    const items = LLM.map(p => {
      const s = c[p] || {};
      const n = (s.models || []).length;
      let extra = "";
      if (p === "openrouter") {
        extra = s.keyPresent
          ? ` · clé présente (${esc((s.keyWhere || []).join(", "))})`
          : ' · <b class="mr-warn">clé non configurée</b>';
      }
      if (st.routing?.agentHarness?.[p] === false) extra += ' · <b class="mr-warn">🔧 outillage d’agent en construction (étapes de jugement seulement)</b>';
      if (p === "nvidia") {
        const miss = (s.models || []).filter(m => m.missing).length;
        if (miss) extra += ` · <b class="mr-warn">${miss} model(s) du failover absent(s) du catalogue</b>`;
      }
      const err = s.error ? ` · <b class="mr-warn">${esc(s.error)}${s.stale ? " — dernière liste connue" : ""}</b>` : "";
      const when = !s.fetchedAt ? ""
        : p === "anthropic" ? ` · vérifiée le ${esc(new Date(s.fetchedAt).toLocaleDateString("fr-FR"))}`
        : ` · ${esc(fmtTime(s.fetchedAt) || s.fetchedAt)}`;
      return `<li class="mr-src" data-provider="${p}" title="${esc(s.source || "")}">
        <span class="mr-ptag" data-provider="${p}">${PSHORT[p]}</span> <b>${PLABEL[p]}</b> ${n} models${when}${extra}${err}</li>`;
    });
    const loc = c.local?.models || [];
    const inst = loc.filter(t => t.installed);
    items.push(`<li class="mr-src" data-provider="local" title="${esc(c.local?.source || "")}">
      <span class="mr-ptag" data-provider="local">LOCAL</span> <b>Outils locaux</b> ${inst.length}/${loc.length} installés :
      ${esc(inst.map(t => t.id).join(", ") || "aucun")}</li>`);
    return items.join("");
  }

  function legendHtml() {
    const open = !(global.matchMedia && global.matchMedia("(max-width: 767.98px)").matches);
    return `<details class="mr-legend"${open ? " open" : ""}><summary>Légende des symboles</summary>
      <ul>
        <li><span class="mr-sym">→</span> étape suivante, dans l’ordre</li>
        <li><span class="mr-sym mr-sym-loop">↻</span> boucle : on recommence ces étapes</li>
        <li><span class="mr-sym mr-sym-ret">↩</span> retour possible vers une étape antérieure</li>
        <li><span class="mr-sym mr-sym-ref">⤳</span> renvoi vers un autre pipeline (ses models s’appliquent)</li>
        <li><span class="mr-sym mr-sym-opt">┄</span> cadre en pointillés : étape optionnelle ou conditionnelle</li>
        <li><span class="mr-sym">◇</span> variantes : un menu par cas ; vide = model de l’étape</li>
        <li><span class="mr-ptag" data-provider="anthropic">ANT</span><span class="mr-ptag" data-provider="openai">OAI</span><span class="mr-ptag" data-provider="nvidia">NV</span><span class="mr-ptag" data-provider="openrouter">OR</span><span class="mr-ptag" data-provider="local">LOCAL</span> couleur = fournisseur choisi (bordure de l’étape)</li>
        <li><span class="mr-sym">💡</span> conseil (non imposé) · <span class="mr-sym">⚠</span> conseil non suivi</li>
        <li><span class="mr-kind" data-kind="action">action</span> lit, écrit ou exécute dans le projet · <span class="mr-kind" data-kind="judge">jugement</span> rend un avis sur un texte fourni · <span class="mr-kind" data-kind="outil">Outil</span> exécuté sans model (programme, outil) : rien à choisir</li>
        ${Object.entries(st.routing?.agentHarness || {}).some(([, v]) => v === false)
          ? `<li><span class="mr-sym">🔧</span> outillage en construction : ${esc(Object.entries(st.routing.agentHarness).filter(([, v]) => v === false).map(([k]) => PLABEL[k] || k).join(" et "))}, étapes de jugement seulement pour l’instant</li>`
          : `<li><span class="mr-sym">🔧</span> tous les fournisseurs sont outillés : NVIDIA et OpenRouter agissent comme Claude et codex (harnais codex)</li>`}
      </ul></details>`;
  }

  function tabsHtml() {
    return st.routing.pipelines.map(p => {
      const slots = st.routing.slots.filter(s => s.pipeline === p.id);
      const n = slots.filter(s => assigned(s.id)).length;
      const sel = p.id === st.pipeline;
      return `<button class="mr-tab" role="tab" type="button" id="mr-tab-${esc(p.id)}" data-pipeline="${esc(p.id)}"
        aria-selected="${sel}" aria-controls="mr-panel" tabindex="${sel ? 0 : -1}">
        <span class="mr-tab-ic" aria-hidden="true">${esc(p.icon || "")}</span>${esc(p.label)}
        <span class="mr-tab-count" data-tab-count="${esc(p.id)}">${n}/${slots.length}</span></button>`;
    }).join("");
  }

  function historyHtml() {
    const h = st.routing?.history || [];
    if (!h.length) return '<p class="mr-empty">Aucun changement enregistré.</p>';
    return `<ol class="mr-hist-list">${h.map(e => `
      <li><time datetime="${esc(e.at)}">${esc(fmtTime(e.at))}</time>
        <span class="mr-hist-task">${esc(slotLabel(e.task))}${e.role === "second" ? ' <span class="mr-dual-badge">second</span>' : ""}</span>
        <span class="mr-hist-from">${esc(e.from || "(hérité)")}</span>
        <span aria-hidden="true">→</span><span class="sr-only">devient</span>
        <span class="mr-hist-to">${esc(e.to || "(hérité)")}</span>
        ${e.by && e.by !== "dashboard" ? `<span class="mr-hist-by">${esc(e.by)}</span>` : ""}</li>`).join("")}</ol>
      ${st.routing.historyTotal > h.length ? `<p class="mr-empty">${h.length} derniers sur ${st.routing.historyTotal}.</p>` : ""}`;
  }

  // --- Observation (phase 1) : classifications récentes, rien n'est imposé ---
  function pipelineLabel(id) { return id == null || id === "null" ? "à classer (model)" : st.routing?.pipelines?.find(p => p.id === id)?.label || id; }

  function obsHtml() {
    if (st.obsError) return `<p class="mr-error" role="alert">${esc(st.obsError)}</p>`;
    const o = st.obs;
    if (!o) return '<p class="mr-empty">Chargement des classifications…</p>';
    const by = o.counts?.byPipeline || {};
    const chips = Object.entries(by).sort((a, b) => b[1] - a[1]).map(([p, n]) =>
      `<span class="mr-obs-chip" data-pipeline="${esc(p)}">${esc(pipelineLabel(p))} <b>${n}</b></span>`).join("");
    const rows = (o.items || []).map(r => `<tr data-entry="${esc(r.entry)}" data-pipeline="${esc(r.pipeline)}">
        <td><time datetime="${esc(r.at)}">${esc(fmtTime(r.at))}</time></td>
        <td title="${esc(o.entryKinds?.[r.entry] || r.entry)}">${esc(r.entry)}</td>
        <td>${esc(r.project || "—")}${r.target ? ` → ${esc(r.target)}` : ""}${r.caller ? ` <span class="mr-obs-dim">(par ${esc(r.caller)})</span>` : ""}</td>
        <td><b>${esc(pipelineLabel(r.pipeline))}</b>${r.mode ? ` · ${esc(r.mode === "leger" ? "léger" : r.mode)}` : ""}
          ${r.explicit ? '<span class="mr-obs-tag">explicite</span>' : ""}${r.unclassifiable ? '<span class="mr-obs-tag mr-warn">inclassable → Discussion</span>' : ""}
          ${r.modeUncertain ? '<span class="mr-obs-tag">mode incertain → léger</span>' : ""}${r.gap ? '<span class="mr-obs-tag mr-warn">⚑ lacune proposée</span>' : ""}</td>
        <td class="mr-obs-dim">${esc(r.confidence || "")}</td>
        <td class="mr-obs-head" title="${esc((r.reasons || []).join(" ; "))}">${esc(r.head || "")}</td>
      </tr>`).join("");
    return `<p class="mr-obs-intro"><b>Observation.</b> Chaque entrée (composer, @musicien, app, dispatch.mjs, file, réveil,
        relais, notify, session neuve, terminal interactif) est journalisée avec son choix explicite (préfixe /dev, /complet…) s’il y en a un.
        <b>Aucun classement par mots-clés</b> : le reste est classé par le sens, par le model de la case « routage.classifier »
        (${o.total || 0} entrées journalisées).</p>
      <div class="mr-obs-chips">${chips || '<span class="mr-empty">Aucune entrée pour l’instant.</span>'}
        ${o.counts?.unclassifiable ? `<span class="mr-obs-chip mr-warn">inclassables <b>${o.counts.unclassifiable}</b></span>` : ""}</div>
      ${rows ? `<div class="mr-obs-scroll"><table class="mr-obs-table">
        <thead><tr><th>Heure</th><th>Entrée</th><th>Projet</th><th>Pipeline · mode</th><th>Confiance</th><th>Demande</th></tr></thead>
        <tbody>${rows}</tbody></table></div>` : ""}
      <button type="button" class="mr-obs-reload">↻ Actualiser</button>`;
  }

  // --- Mise en service générale (phase 7) : le critère « une semaine sans contournement » ---
  function healthHtml() {
    if (st.healthError) return `<p class="mr-error" role="alert">${esc(st.healthError)}</p>`;
    const h = st.health;
    if (!h) return '<p class="mr-empty">Chargement du relevé…</p>';
    if (!h.since) return '<p class="mr-empty">Aucune mise en service générale pour l’instant.</p>';
    const t = h.totals || {};
    const bypass = (t.hors || 0) + (t.ordinaires || 0);
    const cell = (v, warn) => `<td class="${warn && v ? "mr-warn" : ""}">${v || 0}</td>`;
    const row = (label, x) => `<tr><th scope="row">${esc(label)}</th>${cell(x.runs)}${cell(x.hors, true)}${cell(x.ordinaires, true)}${cell(x.refus)}${cell(x.porte)}${cell(x.pauses)}</tr>`;
    const head = '<thead><tr><th></th><th>Exécutions</th><th>Hors pipeline</th><th>Tours ordinaires</th><th>Refus moteur</th><th>Refus porte</th><th>Pauses</th></tr></thead>';
    return `<p class="mr-obs-intro" data-health-summary>Depuis le <time datetime="${esc(h.since)}">${esc(fmtTime(h.since))}</time> :
        <b>${h.projects}</b> projet(s) en service${h.chef ? ", tour du chef en Routage" : ""}${h.terminal ? ", terminal routé" : ""}.
        <b data-health-streak>${h.streakDays}</b> jour(s) complet(s) sans contournement sur ${h.criterion.days} —
        ${h.criterion.met ? '<span class="mr-obs-tag">✓ critère atteint</span>' : '<span class="mr-obs-tag">critère en cours</span>'}
        ${bypass ? `<span class="mr-obs-tag mr-warn">${bypass} contournement(s) relevé(s)</span>` : ""}</p>
      <div class="mr-obs-scroll"><table class="mr-obs-table mr-health-days" aria-label="Relevé par jour">${head}
        <tbody>${(h.days || []).map(d => row(d.date, d)).join("") || '<tr><td colspan="7" class="mr-empty">Aucun tour depuis la mise en service.</td></tr>'}${row("Total", t)}</tbody></table></div>
      <div class="mr-obs-scroll"><table class="mr-obs-table mr-health-projects" aria-label="Relevé par projet">${head.replace("<th></th>", "<th>Projet</th>")}
        <tbody>${(h.perProject || []).map(p => row(p.name, p)).join("")}</tbody></table></div>
      <button type="button" class="mr-health-reload">↻ Actualiser</button>`;
  }

  async function loadHealth() {
    try { st.health = await getJson("/api/pipeline-health?refresh=1"); st.healthError = null; }
    catch (e) { st.healthError = e.status === 404 ? "Le relevé exige le serveur ≥ 0.56.0 : il doit être redémarré." : `Chargement impossible : ${e.message}`; }
    const box = root()?.querySelector(".mr-health");
    if (box) box.innerHTML = '<h2 class="mr-h2">Mise en service générale</h2>' + healthHtml();
    patch();
  }

  async function loadObs() {
    try {
      st.obs = await getJson("/api/pipeline-observe?n=100");
      st.obsError = null;
    } catch (e) {
      st.obsError = e.status === 404
        ? "Le serveur ne journalise pas encore les classifications : il doit être redémarré (version ≥ 0.41.0)."
        : `Chargement impossible : ${e.message}`;
    }
    const box = root()?.querySelector(".mr-obs");
    if (box) box.innerHTML = '<h2 class="mr-h2">Classifications récentes</h2>' + obsHtml();
    patch();
  }

  // --- Clés API (0.43.0) : la valeur n'est jamais lue, gardée ni affichée ---
  function keyStateHtml(k) {
    if (!k.configured) return '<span class="mr-key-state" data-state="absente">○ absente</span>';
    if (k.valid === false) return '<span class="mr-key-state" data-state="invalide">✕ invalide</span>';
    if (k.valid === true) return '<span class="mr-key-state" data-state="valide">✓ configurée · acceptée</span>';
    return '<span class="mr-key-state" data-state="configuree">✓ configurée · non vérifiée</span>';
  }

  function keysHtml() {
    if (st.keysError) return `<p class="mr-error" role="alert">${esc(st.keysError)}</p>`;
    if (!st.keys) return '<p class="mr-empty">Chargement de l’état des clés…</p>';
    return `<p class="mr-obs-intro">Les clés sont écrites dans le <code>.env</code> de l’orchestrateur (non versionné) et prises en compte
        immédiatement. <b>Leur valeur n’est jamais renvoyée ni affichée</b> : seuls ses 4 derniers caractères le sont.</p>
      ${st.keys.map(k => `<div class="mr-key" data-key="${esc(k.name)}">
        <div class="mr-key-head"><b>${esc(k.label)}</b> ${keyStateHtml(k)}
          ${k.last4 ? `<span class="mr-key-mask" title="4 derniers caractères">••••${esc(k.last4)}</span>` : ""}
          ${k.source ? `<span class="mr-obs-dim">source : ${esc(k.source)}</span>` : ""}
          ${k.checkedAt ? `<span class="mr-obs-dim">vérifiée ${esc(fmtTime(k.checkedAt))}</span>` : ""}</div>
        <p class="mr-key-usage">${esc(k.usage)}${k.detail ? ` — <span class="mr-obs-dim">${esc(k.detail)}</span>` : ""}</p>
        <form class="mr-key-form" data-key="${esc(k.name)}" autocomplete="off">
          <label class="sr-only" for="mr-key-in-${esc(k.name)}">Nouvelle clé ${esc(k.label)}</label>
          <input id="mr-key-in-${esc(k.name)}" class="mr-key-input" type="password" autocomplete="new-password" spellcheck="false"
                 placeholder="${k.configured ? "Remplacer la clé…" : `Coller la clé ${esc(k.label)}…`}">
          <button type="submit" class="mr-key-save">Enregistrer</button>
          <button type="button" class="mr-key-test" ${k.configured ? "" : "disabled"}>Tester</button>
          <button type="button" class="mr-key-del" ${k.deletable ? "" : "disabled"} title="${k.deletable ? "Retirer la clé du .env" : k.configured ? "Clé fournie par l’environnement du serveur" : "Aucune clé"}">Supprimer</button>
        </form>
        <p class="mr-key-notice" role="status">${esc(st.keyNotice[k.name] || "")}</p>
      </div>`).join("")}`;
  }

  function renderKeys() {
    const box = root()?.querySelector(".mr-keys");
    if (box) box.innerHTML = '<h2 class="mr-h2">Clés API</h2>' + keysHtml();
    const b = root()?.querySelector(".mr-keys-btn");
    if (b) {
      const missing = (st.keys || []).filter(k => !k.configured || k.valid === false).length;
      b.textContent = missing && st.keys ? `🔑 Clés API (${missing} à régler)` : "🔑 Clés API";
      b.setAttribute("aria-expanded", st.showKeys ? "true" : "false");
    }
    if (box) box.hidden = !st.showKeys;
  }

  async function loadKeys() {
    try {
      st.keys = (await getJson("/api/api-keys")).keys;
      st.keysError = null;
    } catch (e) {
      st.keysError = e.status === 404
        ? "Le serveur ne connaît pas encore cette section : il doit être redémarré (version ≥ 0.43.0)."
        : `Chargement impossible : ${e.message}`;
    }
    renderKeys();
  }

  /** Après un changement de clé : le catalogue (groupe OpenRouter grisé ou non) est relu. */
  async function afterKeyChange() {
    try { st.catalog = await getJson("/api/model-catalog"); st.optionsCache.clear(); } catch { /* menus inchangés */ }
    renderShell();
  }

  async function keyAction(name, action, input) {
    const k = (st.keys || []).find(x => x.name === name);
    try {
      let r;
      if (action === "save") {
        const value = input.value.trim();
        input.value = "";               // la valeur ne reste ni dans le champ ni dans l'état
        if (!value) { st.keyNotice[name] = "Collez d’abord une clé."; renderKeys(); return; }
        st.keyNotice[name] = "Enregistrement et vérification…"; renderKeys();
        r = await getJson(`/api/api-keys/${encodeURIComponent(name)}`, {
          method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ value }),
        });
      } else if (action === "test") {
        st.keyNotice[name] = "Vérification…"; renderKeys();
        r = await getJson(`/api/api-keys/${encodeURIComponent(name)}/test`, { method: "POST" });
      } else {
        if (!confirm(`Retirer la clé ${k?.label || name} du .env ?`)) return;
        r = await getJson(`/api/api-keys/${encodeURIComponent(name)}`, { method: "DELETE" });
      }
      st.keyNotice[name] = action === "del" ? "Clé retirée."
        : r.key.valid === true ? "Clé enregistrée et acceptée par le fournisseur."
        : r.key.valid === false ? "Clé refusée par le fournisseur (invalide)."
        : `Clé enregistrée — vérification impossible : ${r.key.detail || "?"}`;
      await loadKeys();
      await afterKeyChange();
    } catch (e) {
      st.keyNotice[name] = `Échec : ${e.message}`;
      renderKeys();
    }
  }

  // --- Lacunes proposées (0.42.0) : rien n'est forcé, tout est proposé ---
  function gapProposalHtml(p, key, choice) {
    if (!p) return "";
    const kind = { pipeline: "nouveau pipeline", variante: "nouvelle variante", etape: "nouvelle étape", rattachement: "rattachement" }[p.kind] || p.kind;
    return `<div class="mr-gap-prop" data-choice="${choice}">
      <span class="mr-gap-kind">${esc(kind)}</span> ${esc(p.text || "")}
      <button type="button" class="mr-gap-accept" data-gap="${esc(key)}" data-choice="${choice}">✓ ${choice === "primary" ? "Accepter" : "Accepter l’alternative"}</button>
    </div>`;
  }

  function gapsHtml() {
    if (st.gapsError) return `<p class="mr-error" role="alert">${esc(st.gapsError)}</p>`;
    const g = st.gaps;
    if (!g) return '<p class="mr-empty">Chargement des lacunes…</p>';
    const notice = st.gapNotice ? `<p class="mr-gap-notice" role="status">${esc(st.gapNotice)}</p>` : "";
    const open = (g.open || []).map(x => `<article class="mr-gap" data-gap-key="${esc(x.key)}">
        <header><b>« ${esc(x.entries?.[0]?.head || "")} »</b>
          <span class="mr-obs-dim">${esc(x.entries?.[0]?.entry || "")}${x.entries?.[0]?.project ? " · " + esc(x.entries[0].project) : ""}
          · ${x.count} fois · ${esc(fmtTime(x.lastAt))}</span></header>
        <p class="mr-gap-why">${esc(x.why || "")} — traitée en ${esc(pipelineLabel(x.entries?.[0]?.pipeline || "discussion"))} en attendant.</p>
        ${gapProposalHtml(x.proposal, x.key, "primary")}
        ${gapProposalHtml(x.alternative, x.key, "alternative")}
        <button type="button" class="mr-gap-reject" data-gap="${esc(x.key)}">✕ Rejeter</button>
      </article>`).join("");
    const decided = (g.decided || []).map(x => `<li>${esc(x.entries?.[0]?.head || x.key)} —
        <b>${x.decision?.decision === "accepted" ? "acceptée" : "rejetée"}</b>${x.decision?.applied ? ` (${esc(x.decision.applied.kind)} ${esc(x.decision.applied.label || x.decision.applied.pipeline || "")})` : ""}</li>`).join("");
    return `${notice}<p class="mr-obs-intro">Quand une demande ou une étape ne rentre dans aucun pipeline, ou seulement de façon floue,
        elle n’est <b>pas classée de force</b> : elle est traitée en Discussion et une <b>proposition</b> arrive ici (et au chef).
        Accepter ajoute la tâche à la structure ; il reste à lui choisir un model.</p>
      ${open || '<p class="mr-empty">Aucune lacune ouverte.</p>'}
      ${decided ? `<details class="mr-gap-decided"><summary>Déjà traitées (${g.decided.length})</summary><ul>${decided}</ul></details>` : ""}`;
  }

  function syncGapBadges() {
    const n = st.gaps?.open?.length || 0;
    const el = root();
    const b = el && $(".mr-gaps-btn", el);
    if (b) {
      b.textContent = n ? `Lacunes proposées (${n})` : "Lacunes proposées";
      b.classList.toggle("has-gaps", n > 0);
      b.setAttribute("aria-expanded", st.showGaps ? "true" : "false");
    }
    const pill = document.querySelector("#btn-models .pm-k");
    if (pill) pill.textContent = n ? `⇄ Models · ${n} ⚑` : "⇄ Models";
    const box = el && $(".mr-gaps", el);
    if (box) box.hidden = !st.showGaps;
  }

  async function loadGaps() {
    try {
      st.gaps = await getJson("/api/pipeline-gaps");
      st.gapsError = null;
    } catch (e) {
      st.gapsError = e.status === 404
        ? "Le serveur ne connaît pas encore les lacunes : il doit être redémarré (version ≥ 0.42.0)."
        : `Chargement impossible : ${e.message}`;
    }
    const box = root()?.querySelector(".mr-gaps");
    if (box) box.innerHTML = '<h2 class="mr-h2">Lacunes proposées</h2>' + gapsHtml();
    syncGapBadges();
    // 0.123.0 — the automatic answer only ever touches a gap the user was shown.
    const shown = st.showGaps && box && !box.hidden ? (st.gaps?.open || []).map(g => `gap:${g.key}`) : [];
    if (shown.length) {
      fetch("/api/auto-answer/presented", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ keys: shown }) }).catch(() => {});
    }
  }

  async function decideGap(key, action, choice) {
    try {
      const r = await getJson(`/api/pipeline-gaps/${encodeURIComponent(key)}/${action}`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify(action === "accept" ? { choice } : {}),
      });
      if (action === "accept" && r.applied) {
        st.routing = await getJson("/api/model-routing");
        st.optionsCache.clear();
        const a = r.applied;
        st.gapNotice = `✓ Acceptée : ${a.kind} « ${a.label || a.pipeline} » ajouté au pipeline ${pipelineLabel(a.pipeline)} — choisissez son model ci-dessous.`;
        if (a.slot) {
          const parts = a.slot.split(".");
          if (parts.length === 3) st.openVariants.add(parts.slice(0, 2).join("."));
          st.highlight = a.slot;
        }
        st.pipeline = a.pipeline;
        lsSet(LS.pipeline, a.pipeline);
        await loadGaps();
        renderShell();
        const sel = a.slot && root().querySelector(`.mr-select[data-slot="${CSS.escape(a.slot)}"]`);
        if (sel) { sel.closest(".mr-card, .mr-var")?.classList.add("is-new"); sel.scrollIntoView?.({ block: "center" }); sel.focus(); }
      } else {
        st.gapNotice = "✕ Lacune rejetée : rien n’est ajouté.";
        await loadGaps();
      }
    } catch (e) {
      st.gapNotice = `Échec : ${e.message}`;
      await loadGaps();
    }
  }

  function migrationHtml() {
    const m = st.routing?.migration;
    if (!m || lsGet(LS.migration) === m.at) return "";
    const lost = m.lost || [];
    return `<div class="mr-migration" role="status">
      <b>Migration depuis l’ancienne structure (20 types en 6 étapes)</b> :
      ${m.mapped.length} affectation(s) reprise(s)${lost.length ? `, <b class="mr-warn">${lost.length} perdue(s)</b>` : ", aucune perdue"}.
      <details><summary>Détail</summary><ul>
        ${m.mapped.map(x => `<li>${esc(x.from)} (${esc(x.model)}) → ${x.to.map(t => esc(slotLabel(t))).join(" ; ")}</li>`).join("")}
        ${lost.map(x => `<li class="mr-warn">${esc(x.from)} (${esc(x.model || "?")}) : perdue — ${esc(x.reason)}</li>`).join("")}
      </ul></details>
      <button type="button" class="mr-mig-ok">Compris</button></div>`;
  }

  function needHtml(need) {
    if (!need || (need.llm === "text" && !(need.local || []).length)) return "";
    const parts = [];
    if (need.llm) parts.push(`un model capable de <b>${esc(capLabel(need.llm))}</b>`);
    if ((need.local || []).length) parts.push("un outil local");
    return `<p class="mr-need">Exige : ${parts.join(" ou ")}.</p>`;
  }

  function selectHtml(slotId, label, isVariant) {
    const lazy = isVariant ? ' data-lazy="1"' : "";
    // Principal (obligatoire, ou défaut du projet) et second (optionnel) : avec
    // un second, la tâche tourne sur les deux puis le principal relit.
    return `<div class="mr-sel-pair">
        <div class="mr-sel-col"><label class="mr-sel-label" for="mr-sel-${esc(slotId)}">Principal · ${esc(label)}</label>
          <select class="mr-select" id="mr-sel-${esc(slotId)}" data-slot="${esc(slotId)}"${lazy}></select></div>
        <div class="mr-sel-col mr-sel-second"><label class="mr-sel-label" for="mr-sel2-${esc(slotId)}">Second (optionnel)</label>
          <select class="mr-select2" id="mr-sel2-${esc(slotId)}" data-slot="${esc(slotId)}" data-role="second"${lazy}></select></div>
      </div>
      <div class="mr-prompts" data-prompts="${esc(slotId)}"></div>
      <p class="mr-dual-note" data-dual="${esc(slotId)}" hidden></p>
      <p class="mr-obsolete" data-obsolete-warn="${esc(slotId)}" hidden></p>
      <div class="mr-status" data-status="${esc(slotId)}" aria-live="polite"></div>
      <div class="mr-reco" data-reco="${esc(slotId)}"></div>`;
  }

  // ------------------------------------------------------------------------
  // Prompt de chaque model (0.168.0) — un par EMPLACEMENT de la case
  // (principal, second, relecture par le principal), jamais par model : deux
  // emplacements avec le même model ont deux prompts distincts.
  // ------------------------------------------------------------------------
  const POS_LABEL = { principal: "Principal", second: "Second", relecture: "Relecture (par le principal)" };
  const POS_HINT = {
    principal: "le model principal de l’étape",
    second: "le second model, qui fait le même travail de son côté",
    relecture: "le principal, quand il relit les deux résultats et garde le meilleur",
  };
  const PROMPT_MAX = 8000;
  const positionsOf = (slot) => (secondOf(slot) ? ["principal", "second", "relecture"] : ["principal"]);
  const promptOf = (slot, pos) => st.routing?.slotPrompts?.[slot]?.[pos] || null;
  const fmtModel = (a) => (a ? `${a.provider}:${a.model}` : null);
  function modelAt(slot, pos) {
    const a = assigned(slot);
    return pos === "second" ? secondOf(slot) : a;
  }
  /** A variant without its own model runs with the step's model AND the step's prompts. */
  function inheritsStep(slot) {
    const parts = slot.split(".");
    return parts.length === 3 && !assigned(slot) && !!assigned(parts.slice(0, 2).join("."));
  }
  function modelText(slot, pos) {
    const m = modelAt(slot, pos);
    return m ? shortModel(m) : "défaut du projet";
  }
  /** The prompt was written while another model held the placement. */
  function modelChanged(slot, pos) {
    const p = promptOf(slot, pos);
    if (!p) return null;
    const now = fmtModel(modelAt(slot, pos));
    return (p.model || null) !== now ? (p.model ? p.model.split(":").slice(1).join(":") : "défaut du projet") : null;
  }
  function preview(text, n = 90) {
    const t = String(text || "").replace(/\s+/g, " ").trim();
    return t.length > n ? `${t.slice(0, n).replace(/\s+\S*$/, "")}…` : t;
  }
  // Suggested prompts (0.170.0, docs/prompts-proposes.json): shown only for a
  // placement that exists now — a second's suggestion appears when a second
  // model is added. Never sent to a model until validated.
  const suggOf = (slot, pos) => st.routing?.suggestions?.[slot]?.[pos] || null;
  const suggPending = (slot, pos) => suggOf(slot, pos)?.status === "pending" && positionsOf(slot).includes(pos);
  const slotHasPending = (slot) => positionsOf(slot).some(pos => suggPending(slot, pos));
  /** Model the suggestion was written for, when it is not the one of the placement now. */
  function suggWrittenFor(slot, pos) {
    const s = suggOf(slot, pos);
    const w = s?.writtenFor || null;
    if (!s || w === fmtModel(modelAt(slot, pos))) return null;
    return w ? w.split(":").slice(1).join(":") : "le model par défaut du projet";
  }
  function promptsHtml(slot) {
    if (!st.routing) return "";
    const off = inheritsStep(slot);
    const btns = positionsOf(slot).map(pos => {
      const p = promptOf(slot, pos);
      const changed = modelChanged(slot, pos);
      const sugg = suggPending(slot, pos);
      const forOther = sugg && suggWrittenFor(slot, pos);
      return `<button type="button" class="mr-prompt-btn" data-prompt-slot="${esc(slot)}" data-prompt-pos="${pos}" data-has="${p ? "1" : ""}"${sugg ? ' data-sugg="1"' : ""}
          aria-label="${esc(`${p ? "Modifier" : "Écrire"} le prompt — ${POS_LABEL[pos]}, ${modelText(slot, pos)}${sugg ? " — suggestion en attente" : ""}`)}">
          <span class="mr-prompt-head"><span class="mr-prompt-pos">${esc(POS_LABEL[pos])}</span> <span class="mr-prompt-model">${esc(modelText(slot, pos))}</span>${sugg ? '<span class="mr-sugg-badge">suggestion</span>' : ""}${forOther ? `<span class="mr-sugg-for">écrit pour ${esc(forOther)}</span>` : ""}</span>
          <span class="mr-prompt-state">${p ? `📝 prompt défini <span class="mr-prompt-preview">« ${esc(preview(p.text))} »</span>` : "＋ ajouter un prompt"}</span>
          ${changed ? `<span class="mr-prompt-changed">⚠ écrit pour ${esc(changed)} : le model de cet emplacement a changé depuis</span>` : ""}
        </button>`;
    }).join("");
    return `<div class="mr-prompts-title">Prompt de chaque model <span class="mr-prompts-help">— ajouté aux consignes de l’étape, pour ce model seulement</span></div>
      ${off ? '<p class="mr-prompt-off">Cette variante n’a pas de model à elle : ce sont le model et les prompts de l’étape qui s’appliquent.</p>' : ""}
      <div class="mr-prompts-list">${btns}</div>`;
  }

  const ed = { el: null, slot: null, pos: null, initial: "", opener: null, busy: false, sugg: null };
  function editorEl() {
    if (ed.el) return ed.el;
    const el = document.createElement("div");
    el.id = "slot-prompt-overlay";
    el.className = "overlay";
    el.hidden = true;
    el.innerHTML = `<div class="overlay-scrim" data-spo-close></div>
      <section class="spo-box" role="dialog" aria-modal="true" aria-labelledby="spo-title">
        <header class="spo-head"><h3 id="spo-title" class="spo-title"></h3>
          <button type="button" class="spo-x" data-spo-close aria-label="Fermer">✕</button></header>
        <dl class="spo-where"></dl>
        <p class="spo-explain"></p>
        <p class="spo-warn" hidden></p>
        <div class="spo-cols">
          <div class="spo-cur">
            <label class="spo-label" for="spo-text">Prompt de cet emplacement</label>
            <textarea id="spo-text" class="spo-text" maxlength="${PROMPT_MAX}" rows="12" spellcheck="true"
              placeholder="Ex. : Réponds en listes courtes. Vérifie d’abord les cas limites."></textarea>
            <p class="spo-count" aria-live="polite"></p>
          </div>
          <section class="spo-sugg" aria-labelledby="spo-sugg-title" hidden>
            <h4 id="spo-sugg-title" class="spo-sugg-title"><span class="mr-sugg-badge">suggestion</span> Prompt suggéré</h4>
            <p class="spo-sugg-for" hidden></p>
            <p class="spo-sugg-why"></p>
            <details class="spo-sugg-src"><summary>Sources</summary><ul></ul></details>
            <label class="spo-label" for="spo-sugg-text">Texte suggéré (modifiable avant de valider)</label>
            <textarea id="spo-sugg-text" class="spo-sugg-text" maxlength="${PROMPT_MAX}" rows="12" spellcheck="true"></textarea>
            <div class="spo-sugg-replace" role="group" aria-label="Remplacer le prompt actuel" hidden>
              <span>Cet emplacement a déjà un prompt. Le remplacer par la suggestion ?</span>
              <button type="button" class="spo-sugg-replace-ok">Remplacer mon prompt</button>
              <button type="button" class="spo-sugg-replace-no">Garder mon prompt</button></div>
            <div class="spo-sugg-actions">
              <button type="button" class="spo-sugg-ok">Valider la suggestion</button>
              <button type="button" class="spo-sugg-no">Refuser</button></div>
            <p class="spo-sugg-note">Une suggestion n’est jamais envoyée à un model : seul un prompt validé sert aux étapes.</p>
          </section>
        </div>
        <details class="spo-sugg-hist" hidden><summary>Historique des décisions sur les suggestions</summary><ol></ol></details>
        <p class="spo-error" role="alert" hidden></p>
        <div class="spo-discard" role="group" aria-label="Modifications non enregistrées" hidden>
          <span>Vos modifications ne sont pas enregistrées. Les abandonner ?</span>
          <button type="button" class="spo-discard-ok">Abandonner les modifications</button>
          <button type="button" class="spo-discard-no">Continuer l’édition</button></div>
        <footer class="spo-foot">
          <span class="spo-hint">Vide = aucun prompt ajouté · Ctrl+Entrée pour enregistrer</span>
          <button type="button" class="spo-cancel">Annuler</button>
          <button type="button" class="spo-save">Enregistrer</button></footer>
      </section>`;
    el.addEventListener("click", (e) => {
      if (e.target.closest("[data-spo-close], .spo-cancel")) { closeEditor(); return; }
      if (e.target.closest(".spo-save")) { saveEditor(); return; }
      if (e.target.closest(".spo-discard-ok")) { closeEditor(true); return; }
      if (e.target.closest(".spo-discard-no")) { el.querySelector(".spo-discard").hidden = true; el.querySelector(".spo-text").focus(); }
      if (e.target.closest(".spo-sugg-ok")) { decideSugg("validate"); return; }
      if (e.target.closest(".spo-sugg-replace-ok")) { decideSugg("validate", true); return; }
      if (e.target.closest(".spo-sugg-replace-no")) { el.querySelector(".spo-sugg-replace").hidden = true; el.querySelector(".spo-sugg-ok").focus(); return; }
      if (e.target.closest(".spo-sugg-no")) { decideSugg("refuse"); return; }
    });
    el.querySelector(".spo-text").addEventListener("input", syncEditor);
    el.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); e.target.closest?.(".spo-sugg-text") ? decideSugg("validate") : saveEditor(); }
    });
    document.body.appendChild(el);
    // Capture: Escape closes this window (asking first if text would be lost), not the view behind.
    document.addEventListener("keydown", (e) => {
      if (e.key !== "Escape" || !ed.el || ed.el.hidden) return;
      e.preventDefault(); e.stopImmediatePropagation();
      closeEditor();
    }, true);
    window.addEventListener("beforeunload", (e) => { if (editorDirty()) { e.preventDefault(); e.returnValue = ""; } });
    return (ed.el = el);
  }
  const suggDirty = () => !!ed.sugg && !ed.el.querySelector(".spo-sugg").hidden && ed.el.querySelector(".spo-sugg-text").value !== ed.sugg.text;
  const editorDirty = () => !!ed.el && !ed.el.hidden && (ed.el.querySelector(".spo-text").value !== ed.initial || suggDirty());
  function syncEditor() {
    const el = ed.el;
    const n = el.querySelector(".spo-text").value.length;
    el.querySelector(".spo-count").textContent = `${n} / ${PROMPT_MAX} caractères${editorDirty() ? " · non enregistré" : ""}`;
    el.querySelector(".spo-discard").hidden = true;
  }
  function openEditor(slot, pos, opener) {
    const el = editorEl();
    const s = slotById(slot);
    const p = st.routing?.pipelines?.find(x => x.id === s?.pipeline);
    const step = p && stepsOf(p).find(x => x.id === s.step);
    const variant = s?.variant && step?.variants?.find(v => v.id === s.variant);
    ed.slot = slot; ed.pos = pos; ed.opener = opener || null;
    ed.initial = promptOf(slot, pos)?.text || "";
    el.querySelector(".spo-title").textContent = `Prompt — ${POS_LABEL[pos]} · ${modelText(slot, pos)}`;
    const row = (k, v) => (v ? `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>` : "");
    el.querySelector(".spo-where").innerHTML = row("Pipeline", p?.label || s?.pipeline)
      + row("Étape", step ? `${step.n} ${step.title}` : s?.step) + row("Variante", variant?.label || "")
      + row("Emplacement", POS_LABEL[pos]) + row("Model", modelAt(slot, pos) ? `${PLABEL[modelAt(slot, pos).provider] || ""} ${modelAt(slot, pos).model}`.trim() : "défaut du projet");
    el.querySelector(".spo-explain").textContent = `Ce texte guide ${POS_HINT[pos]}. Il s’ajoute aux consignes de l’étape, à la fin, pour ce model seulement : les consignes de l’étape et les règles de l’orchestrateur restent prioritaires. Il sert dès la prochaine étape lancée.`;
    const changed = modelChanged(slot, pos);
    const warns = [changed && `⚠ Ce prompt a été écrit pour ${changed}. Le model de cet emplacement a changé : relisez-le, puis enregistrez pour le confirmer.`,
      inheritsStep(slot) && "⚠ Cette variante n’a pas de model à elle : tant qu’aucun model n’y est choisi, ce sont le model et les prompts de l’étape qui s’appliquent."].filter(Boolean);
    const w = el.querySelector(".spo-warn");
    w.hidden = !warns.length; w.textContent = warns.join(" ");
    const ta = el.querySelector(".spo-text");
    ta.value = ed.initial;
    el.querySelector(".spo-error").hidden = true;
    el.querySelector(".spo-save").disabled = false;
    ed.sugg = null;
    el.querySelector(".spo-sugg").hidden = true;
    el.querySelector(".spo-sugg-hist").hidden = true;
    el.querySelector(".spo-cols").dataset.sugg = "";
    el.hidden = false;
    syncEditor();
    ta.focus();
    if (suggOf(slot, pos)) loadSugg(slot, pos);
  }

  /** Suggestion of the open placement: text, why, sources, decision history. */
  async function loadSugg(slot, pos) {
    let r;
    try { r = await getJson(`/api/model-routing/${encodeURIComponent(slot)}/suggestions`); } catch { return; }
    const el = ed.el;
    if (el.hidden || ed.slot !== slot || ed.pos !== pos) return;
    const s = r.positions?.[pos];
    const hist = (r.history || []).filter(h => h.role === `suggestion:${pos}`);
    const h = el.querySelector(".spo-sugg-hist");
    h.hidden = !hist.length;
    h.querySelector("ol").innerHTML = hist.map(x => `<li><time datetime="${esc(x.at)}">${esc(fmtTime(x.at))}</time> ${esc(x.to)}${x.by && x.by !== "dashboard" ? ` · ${esc(x.by)}` : ""}</li>`).join("");
    if (!s || !suggPending(slot, pos)) return;
    ed.sugg = s;
    const box = el.querySelector(".spo-sugg");
    const forOther = suggWrittenFor(slot, pos);
    const f = box.querySelector(".spo-sugg-for");
    f.hidden = !forOther;
    f.textContent = forOther ? `⚠ écrit pour ${forOther} — le model de cet emplacement est ${modelText(slot, pos)}.` : "";
    box.querySelector(".spo-sugg-why").textContent = s.why || "";
    const src = box.querySelector(".spo-sugg-src");
    src.hidden = !(s.sources || []).length;
    src.querySelector("ul").innerHTML = (s.sources || []).map(x => `<li><b>${esc(x.id)}</b> ${x.url ? `<a href="${esc(x.url)}" target="_blank" rel="noopener noreferrer">${esc(x.title)}</a>` : esc(x.title)}</li>`).join("");
    box.querySelector(".spo-sugg-text").value = s.text;
    box.querySelector(".spo-sugg-replace").hidden = true;
    box.hidden = false;
    el.querySelector(".spo-cols").dataset.sugg = "1";
  }

  /** Validate (possibly edited; an existing prompt only replaced on confirmation) or refuse. */
  async function decideSugg(action, replace = false) {
    if (ed.busy || !ed.sugg) return;
    const el = ed.el;
    const text = el.querySelector(".spo-sugg-text").value;
    const cur = promptOf(ed.slot, ed.pos)?.text || "";
    if (action === "validate" && !replace && cur && cur !== text.trim()) {
      const box = el.querySelector(".spo-sugg-replace");
      box.hidden = false;
      box.querySelector(".spo-sugg-replace-ok").focus();
      return;
    }
    ed.busy = true;
    const { slot, pos } = ed;
    try {
      await getJson(`/api/model-routing/${encodeURIComponent(slot)}/suggestion`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ position: pos, action, ...(action === "validate" ? { text, replace } : {}) }),
      });
      st.routing = await getJson("/api/model-routing");
      const what = action === "validate" ? `Suggestion validée : c’est le prompt ${POS_LABEL[pos].toLowerCase()}` : "Suggestion refusée : prompt actuel inchangé";
      st.status[slot] = { kind: "saved", text: `✓ ${what.toLowerCase()} · ${fmtTime(new Date().toISOString())}` };
      ed.initial = el.querySelector(".spo-text").value;
      ed.sugg = null;
      closeEditor(true);
      showUndo({ slot, pos, action, text: `${what} (${slotLabel(slot)}).` });
      patch();
    } catch (e) {
      const er = el.querySelector(".spo-error");
      er.hidden = false;
      er.textContent = `✕ Décision non enregistrée : ${e.message}.`;
    } finally {
      ed.busy = false;
    }
  }

  // Undo of the last decision, offered for a few seconds (the server accepts it a bit longer).
  const UNDO_MS = 10000;
  function undoEl() {
    let el = document.getElementById("mr-undo");
    if (el) return el;
    el = document.createElement("div");
    el.id = "mr-undo";
    el.setAttribute("role", "status");
    el.hidden = true;
    el.innerHTML = '<span class="mr-undo-text"></span><button type="button" class="mr-undo-btn">Annuler</button>';
    el.querySelector(".mr-undo-btn").addEventListener("click", undoSugg);
    document.body.appendChild(el);
    return el;
  }
  function showUndo(u) {
    const el = undoEl();
    clearTimeout(st.undo?.timer);
    st.undo = { ...u, timer: setTimeout(hideUndo, UNDO_MS) };
    el.querySelector(".mr-undo-text").textContent = u.text;
    el.querySelector(".mr-undo-btn").hidden = false;
    el.hidden = false;
  }
  function hideUndo() {
    clearTimeout(st.undo?.timer);
    st.undo = null;
    const el = document.getElementById("mr-undo");
    if (el) el.hidden = true;
  }
  async function undoSugg() {
    const u = st.undo;
    if (!u) return;
    const el = undoEl();
    clearTimeout(u.timer);
    el.querySelector(".mr-undo-btn").hidden = true;
    try {
      await getJson(`/api/model-routing/${encodeURIComponent(u.slot)}/suggestion`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ position: u.pos, action: "undo" }),
      });
      st.routing = await getJson("/api/model-routing");
      st.status[u.slot] = { kind: "saved", text: `↶ décision annulée : la suggestion est de nouveau en attente · ${fmtTime(new Date().toISOString())}` };
      el.querySelector(".mr-undo-text").textContent = "Décision annulée : la suggestion est de nouveau en attente.";
    } catch (e) {
      el.querySelector(".mr-undo-text").textContent = `✕ Annulation impossible : ${e.message}.`;
    }
    st.undo = { ...u, timer: setTimeout(hideUndo, 4000) };
    patch();
  }
  function closeEditor(force) {
    if (!ed.el || ed.el.hidden) return;
    if (!force && editorDirty()) {
      const d = ed.el.querySelector(".spo-discard");
      d.hidden = false;
      d.querySelector(".spo-discard-no").focus();
      return;
    }
    ed.el.hidden = true;
    const back = ed.opener && document.contains(ed.opener) ? ed.opener
      : root()?.querySelector(`.mr-prompt-btn[data-prompt-slot="${CSS.escape(ed.slot)}"][data-prompt-pos="${ed.pos}"]`);
    back?.focus();
  }
  async function saveEditor() {
    if (ed.busy) return;
    const el = ed.el;
    const text = el.querySelector(".spo-text").value;
    // Saving an unchanged prompt still confirms it for the new model (warning cleared).
    if (text === ed.initial && !modelChanged(ed.slot, ed.pos)) { closeEditor(true); return; }
    ed.busy = true;
    el.querySelector(".spo-save").disabled = true;
    try {
      await getJson(`/api/model-routing/${encodeURIComponent(ed.slot)}/prompt`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ position: ed.pos, text }),
      });
      st.routing = await getJson("/api/model-routing");
      st.status[ed.slot] = { kind: "saved", text: `✓ prompt ${POS_LABEL[ed.pos].toLowerCase()} ${text.trim() ? "enregistré" : "retiré"} · ${fmtTime(new Date().toISOString())}` };
      ed.initial = text;
      closeEditor(true);
      patch();
    } catch (e) {
      const er = el.querySelector(".spo-error");
      er.hidden = false;
      er.textContent = `✕ Non enregistré : ${e.message}. Votre texte est gardé ici.`;
    } finally {
      ed.busy = false;
      el.querySelector(".spo-save").disabled = false;
    }
  }
  /** Prompts a choice would take away: second removed ⇒ second and relecture. */
  // Removing the principal removes the second too (server rule), hence one test for both menus.
  function promptsLost(slot, value) {
    if (value || !secondOf(slot)) return [];
    return ["second", "relecture"].filter(p => promptOf(slot, p)).map(p => POS_LABEL[p]);
  }

  // ------------------------------------------------------------------------
  // Suggestions de l'étude comparative (0.46.0) — affichées, jamais imposées.
  // Toutes les valeurs viennent de data/model-recommendations.json (servi par
  // /api/model-recommendations) : rien n'est codé ici.
  // ------------------------------------------------------------------------
  function refText(r) {
    if (!r) return "";
    if (r.external) return `${r.external}${r.note ? ` (${r.note})` : ""}`;
    return `${r.model}${r.effort ? ` · effort ${r.effort}` : ""}${r.note ? ` (${r.note})` : ""}`;
  }

  function altHtml(a) {
    if (a.external) return `<span class="mr-reco-ext" title="Hors des listes : pas encore câblé dans l’orchestrateur">${esc(refText(a))}</span>`;
    if (a.target && !a.available) {
      return `<span class="mr-reco-target" title="${esc(a.reason || "annoncé, pas encore disponible")}">${esc(a.model)} <i>(cible : pas encore dans codex)</i></span>`
        + (a.today ? ` → aujourd’hui <b>${esc(refText(a.today))}</b>` : "");
    }
    return `<b>${esc(a.model)}</b>${a.target ? " <i>(cible, désormais disponible)</i>" : ""}${a.note ? ` (${esc(a.note)})` : ""}${a.available === false ? ' <span class="mr-warn">— indisponible ici</span>' : ""}`;
  }

  function recoHtml(slotId) {
    const r = st.reco?.slots?.[slotId];
    if (!r) return "";
    const rep = st.reco.report || {};
    const a = assigned(slotId);
    const p = r.principal;
    const followed = a && !p.external && a.provider === p.provider && a.model === p.model;
    const stateTxt = !p.applicable ? `<span class="mr-reco-na">non applicable ici : ${esc(p.reason)}</span>`
      : followed ? '<span class="mr-reco-ok">✓ suivie</span>'
      : a ? '<span class="mr-reco-diff">votre choix est différent (conservé)</span>' : "";
    const conf = esc(r.confidence || "");
    const confirm = st.recoConfirm?.slot === slotId ? confirmHtml(st.recoConfirm) : "";
    return `<div class="mr-reco-head"><span aria-hidden="true">💡</span> <b>Suggestion${r.inherited ? " (celle de l’étape)" : ""}</b>
        <span class="mr-reco-conf" data-conf="${conf}" title="Niveau de confiance donné par le rapport">confiance ${conf}</span>
        ${r.undecided ? '<span class="mr-reco-und" title="Le rapport dit que les preuves ne départagent pas : choix de cohérence et de coût, pas une victoire mesurée">non tranché</span>' : ""}
        ${r.extrapolated ? `<span class="mr-reco-xtra" title="${esc(r.extrapolated)}">extrapolé</span>` : ""}</div>
      <p class="mr-reco-main">Principal suggéré : <b>${esc(refText(p))}</b> ${stateTxt}</p>
      ${r.alternatives?.length ? `<p class="mr-reco-alt">Alternative : ${r.alternatives.map(altHtml).join(" · ")}</p>` : ""}
      <details class="mr-reco-why"><summary>Pourquoi ? (${esc(r.section || "")})</summary>
        <p>${esc(r.why || "")}</p>
        ${r.extrapolated ? `<p><i>${esc(r.extrapolated)}</i></p>` : ""}${r.note ? `<p><i>${esc(r.note)}</i></p>` : ""}
        <p class="mr-reco-src">Source : rapport du ${esc(rep.date || "?")}, ${esc(r.section || "")} — ${esc(rep.file || "")}${rep.commit ? ` (commit ${esc(rep.commit)})` : ""}. ${esc(rep.author || "")}</p>
      </details>
      <button type="button" class="mr-reco-apply" data-reco-apply="${esc(slotId)}"${p.applicable && !followed ? "" : " disabled"}
        title="${esc(p.applicable ? (followed ? "Déjà suivie" : "Affecter le principal suggéré à cette case (avec confirmation)") : p.reason)}">Appliquer la suggestion</button>
      ${confirm}`;
  }

  function recoBoxHtml() {
    const R = st.reco;
    if (!R?.report) return "";
    const rep = R.report, age = R.age || {};
    const when = new Date(rep.date + "T00:00:00").toLocaleDateString("fr-FR", { day: "numeric", month: "long", year: "numeric" });
    const aging = age.level === "stale"
      ? `<p class="mr-reco-age" data-level="stale">⚠ Rapport de ${age.days} jours : dépassé — ${esc(rep.redoHint || "à refaire")}.</p>`
      : age.level === "aging" ? `<p class="mr-reco-age" data-level="aging">⚠ Rapport de ${age.days} jours : il vieillit — ${esc(rep.redoHint || "à refaire d’ici 1-2 mois")}.</p>` : "";
    const c = R.counts || {};
    const confirm = st.recoConfirm?.mode === "empty" ? confirmHtml(st.recoConfirm) : "";
    return `<section class="mr-reco-box" aria-label="Suggestions de l’étude comparative">
      <p><span aria-hidden="true">💡</span> <b>Suggestions</b> de l’étude comparative du <b data-reco-date>${esc(when)}</b>
        (${esc(rep.file || "")}${rep.commit ? `, commit ${esc(rep.commit)}` : ""}) :
        <b data-reco-count>${c.withSuggestion || 0}</b> cases sur ${c.slots || 0} ont une suggestion, dont ${c.applicable || 0} applicables ici ;
        ${c.undecided || 0} relèvent d’étapes que le rapport juge <span class="mr-reco-und">non tranchées</span>.
        Rien n’est modifié sans votre clic.</p>
      ${aging}
      <button type="button" class="mr-reco-empty">Appliquer les suggestions aux étapes vides seulement</button>
      ${confirm}
    </section>`;
  }

  function confirmHtml(c) {
    if (c.error) return `<div class="mr-reco-confirm" role="alert"><p class="mr-warn">✕ ${esc(c.error)}</p><button type="button" class="mr-reco-cancel">Fermer</button></div>`;
    if (!c.plan) return '<div class="mr-reco-confirm"><p>Préparation…</p></div>';
    const list = c.plan.map(p => `<li>${esc(slotLabel(p.slot))} : ${p.from ? `${esc(p.from)} → ` : ""}<b>${esc(p.provider)}:${esc(p.model)}</b></li>`).join("");
    const why = {};
    for (const s of c.skipped || []) why[s.reason] = (why[s.reason] || 0) + 1;
    const skipped = Object.entries(why).map(([k, n]) => `${n} ${esc(k)}`).join(" · ");
    const head = c.mode === "empty"
      ? `${c.plan.length} case(s) vide(s) recevront la suggestion.${skipped ? ` Laissées telles quelles : ${skipped}.` : ""}`
      : c.plan[0]?.from ? `Remplacer votre choix par la suggestion ?` : `Affecter la suggestion à cette case ?`;
    return `<div class="mr-reco-confirm" role="group" aria-label="Confirmation">
      <p>${head}</p>
      ${c.plan.length ? `<details${c.mode === "one" ? " open" : ""}><summary>Détail (${c.plan.length})</summary><ul>${list}</ul></details>` : ""}
      <button type="button" class="mr-reco-ok-btn"${c.plan.length && !c.busy ? "" : " disabled"}>Confirmer</button>
      <button type="button" class="mr-reco-cancel">Annuler</button>
      <span class="mr-reco-note">Chaque changement est inscrit dans l’historique (« suggestion du rapport »).</span>
    </div>`;
  }

  async function recoPrepare(mode, slot) {
    st.recoConfirm = { mode, slot: mode === "one" ? slot : null, plan: null };
    patch();
    try {
      const r = await getJson("/api/model-routing/apply-suggestions", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ mode, slots: mode === "one" ? [slot] : [], dryRun: true }),
      });
      if (st.recoConfirm?.mode !== mode) return;
      st.recoConfirm.plan = r.plan;
      st.recoConfirm.skipped = r.skipped;
    } catch (e) { if (st.recoConfirm) st.recoConfirm.error = e.message; }
    patch();
    root()?.querySelector(".mr-reco-confirm .mr-reco-ok-btn:not([disabled]), .mr-reco-confirm .mr-reco-cancel")?.focus();
  }

  async function recoConfirm() {
    const c = st.recoConfirm;
    if (!c?.plan) return;
    c.busy = true;
    patch();
    try {
      const r = await getJson("/api/model-routing/apply-suggestions", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ mode: c.mode, slots: c.mode === "one" ? [c.slot] : [] }),
      });
      st.routing = await getJson("/api/model-routing");
      st.recoConfirm = null;
      const msg = `✓ suggestion appliquée · ${fmtTime(new Date().toISOString())}`;
      for (const a of r.applied) st.status[a.slot] = { kind: "saved", text: msg };
      for (const f of r.failed) st.status[f.slot] = { kind: "error", text: `✕ non appliquée : ${f.error}` };
      st.recoNotice = c.mode === "empty" ? `${r.applied.length} case(s) vide(s) remplie(s) avec la suggestion${r.failed.length ? `, ${r.failed.length} en échec` : ""}.` : null;
      renderPanel();
    } catch (e) {
      c.busy = false;
      c.error = e.message;
      patch();
    }
  }

  function stepCard(p, s, ctx) {
    const slotId = `${p.id}.${s.id}`;
    const opt = (s.optional ? `<span class="mr-opt">${esc(s.optional)}</span>` : "")
      + (s.custom || p.custom ? '<span class="mr-opt mr-custom" title="Ajouté depuis une lacune acceptée">✦ ajouté</span>' : "");
    const incoming = ctx.incoming[s.id] || [];
    const ret = (s.returns || []).map(r => {
      const target = ctx.byId[r.to];
      return `<p class="mr-ret"><span class="mr-sym mr-sym-ret" aria-hidden="true">↩</span>
        <b>retour vers ${esc(target ? `${target.n} ${target.title}` : r.to)}</b> — ${esc(r.label)}</p>`;
    }).join("");
    const inc = incoming.map(f => `<p class="mr-inc">⟲ point de retour depuis ${esc(f.n)} ${esc(f.title)}</p>`).join("");
    const advice = s.advice ? `<p class="mr-advice">💡 ${esc(s.advice)}</p>` : "";
    if (s.ref) {
      const target = st.routing.pipelines.find(x => x.id === s.ref.pipeline);
      return `<article class="mr-card mr-ref" data-step="${esc(s.id)}" data-ref="${esc(s.ref.pipeline)}">
        <header class="mr-card-head"><span class="mr-num">${esc(s.n)}</span><h3 class="mr-card-title">${esc(s.title)}</h3>${opt}</header>
        <p class="mr-what">${esc(s.what)}</p>
        <p class="mr-ex"><b>Ex.</b> ${esc(s.example)}</p>
        ${ret}${inc}
        <button type="button" class="mr-goto" data-goto="${esc(s.ref.pipeline)}">
          <span class="mr-sym mr-sym-ref" aria-hidden="true">⤳</span> ${esc(s.ref.label)} — ouvrir « ${esc(target?.label || s.ref.pipeline)} »</button>
      </article>`;
    }
    // A step done by the program (pipelines phase 1): no case, no menu — said as such.
    if (s.code) {
      return `<article class="mr-card mr-code" data-step="${esc(s.id)}" data-code="1">
        <header class="mr-card-head"><span class="mr-num">${esc(s.n)}</span><h3 class="mr-card-title">${esc(s.title)}</h3>${opt}<span class="mr-kind" data-kind="code" title="Fait par le programme de l’orchestrateur, sans model : rien à choisir">programme</span></header>
        <p class="mr-what">${esc(s.what)}</p>
        <p class="mr-ex"><b>Ex.</b> ${esc(s.example)}</p>
        ${ret}${inc}
      </article>`;
    }
    // A step shown as a tool (user decision 2026-11-09, « C »): executed without a
    // model, so no menu and no prompt — who runs it, and why.
    if (s.outil) {
      return `<article class="mr-card mr-code mr-outil" data-step="${esc(s.id)}" data-outil="1" data-kind="outil">
        <header class="mr-card-head"><span class="mr-num">${esc(s.n)}</span><h3 class="mr-card-title">${esc(s.title)}</h3>${opt}<span class="mr-kind" data-kind="outil" title="Exécuté sans model : rien à choisir">Outil</span></header>
        <p class="mr-outil-by"><b>Exécuté par :</b> ${esc(s.outil.by)}</p>
        <p class="mr-outil-why">${esc(s.outil.why)}</p>
        <p class="mr-what">${esc(s.what)}</p>
        <p class="mr-ex"><b>Ex.</b> ${esc(s.example)}</p>
        ${ret}${inc}
      </article>`;
    }
    // A stopping point decided by the user (video montage, 2026-11-09): no case.
    if (s.user) {
      return `<article class="mr-card mr-code mr-user" data-step="${esc(s.id)}" data-user="1">
        <header class="mr-card-head"><span class="mr-num">${esc(s.n)}</span><h3 class="mr-card-title">${esc(s.title)}</h3>${opt}<span class="mr-kind" data-kind="user" title="Point d’arrêt : c’est vous qui décidez, aucun model ni outil">vous</span></header>
        <p class="mr-what">${esc(s.what)}</p>
        <p class="mr-ex"><b>Ex.</b> ${esc(s.example)}</p>
        ${ret}${inc}
      </article>`;
    }
    const variants = s.variants || [];
    const openKey = slotId;
    const vars = variants.length ? `
      <details class="mr-vars" data-vars="${esc(openKey)}"${st.openVariants.has(openKey) ? " open" : ""}>
        <summary><span class="mr-sym" aria-hidden="true">◇</span> Variantes (${variants.length})
          <span class="mr-dots" data-dots="${esc(slotId)}"></span></summary>
        ${variants.map(v => `<div class="mr-var" data-variant="${esc(v.id)}">
          <div class="mr-var-head"><b>${esc(v.label)}</b> <span class="mr-dual-badge" data-dualbadge="${esc(slotId)}.${esc(v.id)}" hidden title="Mode double : deux models en parallèle, puis relecture par le principal">×2</span>${v.custom ? ' <span class="mr-opt mr-custom">✦ ajouté</span>' : ""} <span class="mr-var-what">${esc(v.what || "")}</span></div>
          ${needHtml(v.need && v.need !== s.need ? v.need : null)}
          ${selectHtml(`${slotId}.${v.id}`, `Model — ${v.label}`, true)}
        </div>`).join("")}
      </details>` : "";
    const isText = !s.need || s.need.llm === "text";
    // A step done by a local tool (video montage « Vérifier », 2026-11-09): its case offers tools only.
    const kind = s.tool ? `<span class="mr-kind" data-kind="tool" title="Fait par un outil local lancé par le programme : choisissez l’outil, aucun model">Outil</span>` : isText ? `<span class="mr-kind" data-kind="${s.judge ? "judge" : "action"}" title="${s.judge
      ? "Jugement : avis sur un texte fourni — tout model peut la tenir"
      : "Action : lit, écrit ou exécute dans le projet — il faut un harnais d’agent"}">${s.judge ? "jugement" : "action"}</span>` : "";
    return `<article class="mr-card${s.optional ? " is-optional" : ""}" data-step="${esc(s.id)}" data-slot-card="${esc(slotId)}" data-kind="${s.tool ? "tool" : isText ? (s.judge ? "judge" : "action") : "media"}">
      <header class="mr-card-head"><span class="mr-num">${esc(s.n)}</span><h3 class="mr-card-title">${esc(s.title)}</h3>${opt}${kind}
        <span class="mr-dual-badge" data-dualbadge="${esc(slotId)}" hidden title="Mode double : deux models en parallèle, puis relecture par le principal">×2</span>
        <span class="mr-ptag" data-ptag="${esc(slotId)}"></span></header>
      <p class="mr-what">${esc(s.what)}</p>
      <p class="mr-ex"><b>Ex.</b> ${esc(s.example)}</p>
      ${needHtml(s.need)}
      ${advice}<p class="mr-warn-live" data-warn="${esc(slotId)}" hidden></p>
      ${ret}${inc}
      ${selectHtml(slotId, s.tool ? "Outil de l’étape" : variants.length ? "Model de l’étape (toutes variantes)" : "Model de l’étape", false)}
      ${vars}
    </article>`;
  }

  function flowHtml(p) {
    const byId = {};
    const incoming = {};
    for (const n of p.flow) {
      byId[n.id] = n;
      if (n.kind === "loop") for (const s of n.steps) byId[s.id] = s;
    }
    for (const s of stepsOf(p)) for (const r of s.returns || []) (incoming[r.to] = incoming[r.to] || []).push(s);
    const ctx = { byId, incoming };
    const items = [];
    p.flow.forEach((n, i) => {
      if (i) items.push('<li class="mr-arrow" aria-hidden="true"><span>→</span></li>');
      if (n.kind === "loop") {
        const from = byId[n.back.from], to = byId[n.back.to];
        const inc = (incoming[n.id] || []).map(f => `<p class="mr-inc">⟲ point de retour depuis ${esc(f.n)} ${esc(f.title)}</p>`).join("");
        items.push(`<li class="mr-node mr-loop" data-loop="${esc(n.id)}">
          <div class="mr-loop-head"><span class="mr-sym mr-sym-loop" aria-hidden="true">↻</span>
            <span class="mr-num">${esc(n.n)}</span> <b>${esc(n.title)}</b></div>
          <p class="mr-loop-what">${esc(n.what)}</p>${inc}
          <ol class="mr-loop-flow">
            ${n.steps.map((s, j) => `${j ? '<li class="mr-arrow" aria-hidden="true"><span>→</span></li>' : ""}<li class="mr-node">${stepCard(p, s, ctx)}</li>`).join("")}
          </ol>
          <div class="mr-loop-back" data-loop-back="${esc(n.id)}">
            <span class="mr-loop-line" aria-hidden="true"></span>
            <span class="mr-loop-label"><span class="mr-sym mr-sym-loop" aria-hidden="true">↺</span>
              ${esc(from.n)} ${esc(from.title)} → ${esc(to.n)} ${esc(to.title)} : ${esc(n.back.label)}</span>
          </div>
        </li>`);
      } else {
        items.push(`<li class="mr-node">${stepCard(p, n, ctx)}</li>`);
      }
    });
    return `<ol class="mr-flow" aria-label="Étapes du pipeline ${esc(p.label)}, dans l’ordre">${items.join("")}</ol>`;
  }

  /** Toutes les boucles et tous les retours du pipeline, en clair. */
  function loopsHtml(p) {
    const rows = [];
    const byId = {};
    for (const n of p.flow) { byId[n.id] = n; if (n.kind === "loop") for (const s of n.steps) byId[s.id] = s; }
    for (const n of p.flow) {
      if (n.kind === "loop") {
        rows.push(`<li data-kind="loop"><span class="mr-sym mr-sym-loop">↻</span> <b>${esc(byId[n.back.from].n)} ${esc(byId[n.back.from].title)} → ${esc(byId[n.back.to].n)} ${esc(byId[n.back.to].title)}</b> — ${esc(n.back.label)}</li>`);
      }
    }
    for (const s of stepsOf(p)) for (const r of s.returns || []) {
      const t = byId[r.to];
      rows.push(`<li data-kind="return"><span class="mr-sym mr-sym-ret">↩</span> <b>${esc(s.n)} ${esc(s.title)} → ${esc(t ? `${t.n} ${t.title}` : r.to)}</b> — ${esc(r.label)}</li>`);
    }
    for (const s of stepsOf(p)) if (s.ref) {
      const t = st.routing.pipelines.find(x => x.id === s.ref.pipeline);
      rows.push(`<li data-kind="ref"><span class="mr-sym mr-sym-ref">⤳</span> <b>${esc(s.n)} ${esc(s.title)} → pipeline ${esc(t?.label || s.ref.pipeline)}</b> — ${esc(s.ref.label)}</li>`);
    }
    if (!rows.length) return "";
    return `<section class="mr-loops" aria-label="Boucles et retours"><h3 class="mr-h3">Boucles, retours et renvois</h3><ul>${rows.join("")}</ul></section>`;
  }

  function panelHtml(p) {
    const vinfo = (p.variantsInfo || []).map(v => `<li><b>${esc(v.label)}</b> : ${esc(v.text)}</li>`).join("");
    const advice = (p.advice || []).map(a => `<p class="mr-advice">💡 ${esc(a)}</p>`).join("");
    return `<section class="mr-banner" aria-label="À quoi sert ce pipeline">
        <h2 class="mr-banner-title"><span aria-hidden="true">${esc(p.icon || "")}</span> ${esc(p.label)}</h2>
        <p><b>À quoi il sert :</b> ${esc(p.purpose)}</p>
        <p><b>Quand il s’applique :</b> ${esc(p.when)}</p>
        ${vinfo ? `<ul class="mr-vinfo">${vinfo}</ul>` : ""}
        ${advice}
        ${p.source ? `<p class="mr-srcref">Référence : <a href="${esc(p.source.url)}" target="_blank" rel="noopener noreferrer">${esc(p.source.label)}</a></p>` : ""}
        <p class="mr-distrib" data-distrib="${esc(p.id)}"></p>
      </section>
      <p class="mr-sugg-empty" hidden>Aucune suggestion de prompt en attente dans ce pipeline.</p>
      ${flowHtml(p)}
      ${loopsHtml(p)}`;
  }

  // ------------------------------------------------------------------------
  // « Chef » case (0.245.0): the model of every ordinary chef turn, apart from
  // the routage.* cases and the fleet default. Only models able to hold the role.
  // ------------------------------------------------------------------------
  function chefHtml() {
    const c = st.chef;
    if (!c) return "";
    const cur = c.choice ? `anthropic|${c.choice.model}` : "";
    const dflt = c.default?.model ? `${c.default.model} — ${c.default.source === "project" ? "model du projet chef" : "défaut général"}` : "défaut";
    let opts = `<option value="">(défaut : ${esc(dflt)})</option>`;
    const known = new Set();
    for (const m of c.eligible || []) {
      known.add(m.id);
      const title = m.dominated ? `Dominé par ${m.dominated.by} : ${m.dominated.reason}` : "";
      opts += `<option value="${esc("anthropic|" + m.id)}"${title ? ` title="${esc(title)}"` : ""}>${esc((m.label || m.id) + (m.dominated ? " · dominé" : ""))}</option>`;
    }
    if (c.choice && !known.has(c.choice.model)) opts += `<option value="${esc(cur)}">⚠ ${esc(c.choice.model)} (absent de la liste ou exclu)</option>`;
    const sel = opts.replace(`value="${esc(cur)}"`, `value="${esc(cur)}" selected`);
    const used = (c.lastUsed || []).map(u => {
      const who = esc(u.name);
      if (u.failed) return `<li class="mr-chef-used" data-chef-used="${who}" data-failed="1">✕ <b>${who}</b> : dernier tour en échec — model ${esc(u.requested || "?")} indisponible${u.at ? ` · ${esc(fmtTime(u.at))}` : ""}</li>`;
      if (!u.model) return `<li class="mr-chef-used" data-chef-used="${who}"><b>${who}</b> : aucun tour encore</li>`;
      const differs = c.choice && c.appliesNow && !String(u.model).toLowerCase().startsWith(c.choice.model.toLowerCase());
      return `<li class="mr-chef-used" data-chef-used="${who}">✓ <b>${who}</b> : <code>${esc(u.model)}</code>${u.at ? ` · ${esc(fmtTime(u.at))}` : ""}${differs ? " <span class=\"mr-chef-next\">(le choix ci-dessus s’appliquera au prochain tour)</span>" : ""}</li>`;
    }).join("");
    const excl = (c.excluded || []).map(x => `<li data-chef-excluded="${esc(x.provider + (x.model ? "|" + x.model : ""))}"><b>${esc(x.model || PLABEL[x.provider] || x.provider)}</b>${x.model ? "" : x.count ? ` (${x.count} models)` : ""} : ${esc(x.reason)}</li>`).join("");
    const notes = [
      !c.appliesNow ? `⚠ Le chef tourne aujourd’hui sur le fournisseur « ${esc(c.provider)} » : la case ne s’applique qu’à un tour servi par Claude.` : "",
      c.routage ? "Le Routage du chef est en service : ses étapes suivent les cases routage.* ; cette case fixe les autres tours du chef." : "",
    ].filter(Boolean).map(t => `<p class="mr-chef-note">${t}</p>`).join("");
    const status = st.chefStatus ? `<span class="mr-chef-status" data-kind="${esc(st.chefStatus.kind)}" role="status">${esc(st.chefStatus.text)}</span>` : "";
    return `<section class="mr-chef" aria-label="Model du chef" data-chef-case>
      <h2 class="mr-h2">Chef</h2>
      <p class="mr-chef-what">Model de chaque tour du chef (et de chef-2 / chef-3 s’ils existent), indépendant des cases du Routage et du défaut général. Appliqué dès le tour suivant, sans redémarrage. Un model choisi est explicite : s’il est indisponible, le tour du chef échoue avec un message clair, sans repli sur un autre model.</p>
      <div class="mr-chef-row">
        <label for="mr-chef-sel">Model du chef</label>
        <select id="mr-chef-sel" class="mr-chef-select">${sel}</select>
        <button type="button" class="mr-chef-default"${c.choice ? "" : " disabled"}>Revenir au défaut</button>
        ${status}
      </div>
      <p class="mr-chef-eff">Prochain tour : <code data-chef-effective>${esc(c.effective?.model || "model par défaut de Claude Code")}</code> (${c.effective?.source === "chef-case" ? "case Chef" : c.effective?.source === "project" ? "model du projet chef" : "défaut général"})</p>
      ${notes}
      <h3 class="mr-h3">Réellement utilisé au dernier tour</h3>
      <ul class="mr-chef-used-list">${used}</ul>
      <details class="mr-chef-excl"><summary>Models non proposés, et pourquoi</summary>
        <p>Le chef est une session Claude Code reprise d’un tour à l’autre, avec son CLAUDE.md, sa mémoire, ses autorisations, Bash et la lecture de fichiers, sur de longues sessions : seuls les models qui tiennent ce rôle sont proposés.</p>
        <ul>${excl}</ul>
      </details>
    </section>`;
  }

  function renderChef() {
    const wrap = root()?.querySelector("[data-chef-wrap]");
    if (!wrap) return;
    const html = chefHtml();
    if (wrap._html === html) return;
    const focused = document.activeElement && wrap.contains(document.activeElement) ? document.activeElement.className : null;
    const open = wrap.querySelector("details.mr-chef-excl")?.open;
    wrap.innerHTML = html;
    wrap._html = html;
    if (open) { const d = wrap.querySelector("details.mr-chef-excl"); if (d) d.open = true; }
    if (focused) wrap.querySelector(`.${focused.split(" ")[0]}`)?.focus();
  }

  async function saveChef(value) {
    const before = st.chef?.choice ? `anthropic|${st.chef.choice.model}` : "";
    if (value === before) return;
    const [provider, ...rest] = value.split("|");
    st.chefStatus = { kind: "saving", text: "enregistrement…" };
    renderChef();
    try {
      const r = await getJson("/api/chef-model", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(value ? { provider, model: rest.join("|") } : { default: true }),
      });
      st.chef = { ...st.chef, ...r };
      st.chefStatus = { kind: "saved", text: `✓ enregistré · ${fmtTime(r.updatedAt || new Date().toISOString())} — appliqué au prochain tour du chef` };
    } catch (e) {
      st.chefStatus = { kind: "error", text: `✕ non enregistré : ${e.message}` };
    }
    renderChef();
  }

  function renderShell() {
    const el = root();
    const body = $(".mr-body", el);
    if (st.error && !st.routing) {
      body.innerHTML = `<p class="mr-error" role="alert">${esc(st.error)}</p>`;
      return;
    }
    if (!st.routing) { body.innerHTML = '<p class="mr-empty">Chargement des pipelines et des listes de models…</p>'; return; }
    // Les onglets d'abord : c'est la navigation. Les sources, techniques, en bas.
    body.innerHTML = `${st.error ? `<p class="mr-error" role="alert">${esc(st.error)}</p>` : ""}
      ${migrationHtml()}
      <section class="mr-history" ${st.showHistory ? "" : "hidden"} aria-label="Historique des changements">
        <h2 class="mr-h2">Historique</h2>${historyHtml()}
      </section>
      <section class="mr-langs" hidden aria-label="Langues des models"></section>
      <section class="mr-keys" ${st.showKeys ? "" : "hidden"} aria-label="Clés API">
        <h2 class="mr-h2">Clés API</h2>${keysHtml()}
      </section>
      <section class="mr-gaps" ${st.showGaps ? "" : "hidden"} aria-label="Lacunes proposées">
        <h2 class="mr-h2">Lacunes proposées</h2>${gapsHtml()}
      </section>
      <section class="mr-health" ${st.showHealth ? "" : "hidden"} aria-label="Mise en service générale">
        <h2 class="mr-h2">Mise en service générale</h2>${healthHtml()}
      </section>
      <section class="mr-obs" ${st.showObs ? "" : "hidden"} aria-label="Classifications récentes des entrées">
        <h2 class="mr-h2">Classifications récentes</h2>${obsHtml()}
      </section>
      <div class="mr-chef-wrap" data-chef-wrap></div>
      <div class="mr-reco-wrap" data-reco-wrap></div>
      <div class="mr-tabs" role="tablist" aria-label="Pipelines">${tabsHtml()}</div>
      <label class="mr-sugg-filter"><input type="checkbox" class="mr-sugg-only"${st.suggOnly ? " checked" : ""}>
        Afficher seulement les cases qui ont une suggestion de prompt en attente</label>
      ${legendHtml()}
      <div class="mr-panel" id="mr-panel" role="tabpanel"></div>
      <section class="mr-sources-box" aria-label="Sources des listes">
        <h3 class="mr-h3">D’où viennent les listes</h3>
        <ul class="mr-sources">${sourcesHtml()}</ul>
      </section>`;
    renderPanel();
    renderChef();
    // A full render recreates the languages section empty and hidden: an open table must come back.
    if (global.Langue && global.Langue.renderModels) global.Langue.renderModels(el);
  }

  function renderPanel() {
    const el = root();
    const panel = $(".mr-panel", el);
    const p = pipeline();
    if (!panel || !p) return;
    panel.setAttribute("aria-labelledby", `mr-tab-${p.id}`);
    panel.dataset.pipeline = p.id;
    panel.innerHTML = panelHtml(p);
    for (const sel of panel.querySelectorAll(".mr-select, .mr-select2")) {
      const det = sel.closest("details.mr-vars");
      if (!sel.dataset.lazy || !det || det.open) fillSelect(sel);
    }
    patch();
  }

  function statusHtml(slotId) {
    const s = st.status[slotId];
    if (s) return esc(s.text);
    const a = assigned(slotId);
    return a?.at ? `✓ enregistré · ${esc(fmtTime(a.at))}` : "";
  }

  /**
   * "Only the cases with a pending suggestion": hides the other cards, variants
   * and steps done by the program; tabs get a mark, never a number (0.170.0).
   */
  function applySuggFilter(el, all) {
    const on = st.suggOnly;
    const panel = $(".mr-panel", el);
    if (panel) panel.dataset.suggOnly = on ? "1" : "";
    for (const t of el.querySelectorAll("[data-tab-count]")) {
      const id = t.dataset.tabCount;
      t.closest(".mr-tab")?.toggleAttribute("data-sugg", on && all.some(s => s.pipeline === id && slotHasPending(s.id)));
    }
    if (!panel) return;
    for (const v of panel.querySelectorAll(".mr-var")) {
      const slot = v.querySelector(".mr-select")?.dataset.slot;
      v.hidden = on && !(slot && slotHasPending(slot));
    }
    for (const card of panel.querySelectorAll(".mr-card")) {
      const id = card.dataset.slotCard;
      const has = !!id && (slotHasPending(id) || all.some(s => s.variant && s.id.startsWith(`${id}.`) && slotHasPending(s.id)));
      card.closest(".mr-node").hidden = on && !has;
      const sum = card.querySelector(".mr-vars > summary");
      if (sum) sum.toggleAttribute("data-sugg", !!id && all.some(s => s.variant && s.id.startsWith(`${id}.`) && slotHasPending(s.id)));
    }
    for (const loop of panel.querySelectorAll(".mr-loop")) {
      loop.hidden = on && ![...loop.querySelectorAll(".mr-loop-flow .mr-card")].some(c => !c.closest(".mr-node").hidden);
    }
    const empty = $(".mr-sugg-empty", panel);
    if (empty) empty.hidden = !on || [...panel.querySelectorAll(".mr-card")].some(c => !c.closest(".mr-node").hidden);
  }

  /** Mise à jour sans recréer les menus (le focus et l'ouverture restent). */
  function patch() {
    const el = root();
    if (!el || !st.routing) return;
    const all = st.routing.slots;
    const n = all.filter(s => assigned(s.id)).length;
    const saving = Object.values(st.status).some(s => s.kind === "saving");
    const last = st.routing.updatedAt ? ` · dernier enregistrement ${fmtTime(st.routing.updatedAt)}` : "";
    $(".mr-summary", el).textContent = `${n}/${all.length} cases affectées${saving ? " · enregistrement…" : " · tout est enregistré"}${last}`;
    const hb = $(".mr-hist-btn", el);
    hb.textContent = `Historique (${st.routing.historyTotal || 0})`;
    hb.setAttribute("aria-expanded", st.showHistory ? "true" : "false");
    const ob = $(".mr-obs-btn", el);
    if (ob) {
      ob.textContent = st.obs ? `Observation (${st.obs.total || 0})` : "Observation";
      ob.setAttribute("aria-expanded", st.showObs ? "true" : "false");
    }
    const obsBox = $(".mr-obs", el);
    if (obsBox) obsBox.hidden = !st.showObs;
    const hb2 = $(".mr-health-btn", el);
    if (hb2) hb2.setAttribute("aria-expanded", st.showHealth ? "true" : "false");
    const healthBox = $(".mr-health", el);
    if (healthBox) healthBox.hidden = !st.showHealth;
    syncGapBadges();
    const rb = $(".mr-refresh", el);
    rb.disabled = st.refreshing;
    rb.textContent = st.refreshing ? "↻ Rafraîchissement…" : "↻ Rafraîchir les listes";

    for (const p of st.routing.pipelines) {
      const c = el.querySelector(`[data-tab-count="${p.id}"]`);
      if (!c) continue;
      const slots = all.filter(s => s.pipeline === p.id);
      c.textContent = `${slots.filter(s => assigned(s.id)).length}/${slots.length}`;
    }
    const p = pipeline();
    if (!p) return;
    for (const card of el.querySelectorAll("[data-slot-card]")) {
      const id = card.dataset.slotCard;
      const a = assigned(id);
      card.dataset.provider = a ? a.provider : "";
      const tag = card.querySelector(`[data-ptag="${id}"]`);
      if (tag) { tag.dataset.provider = a ? a.provider : ""; tag.textContent = a ? `${PSHORT[a.provider]} · ${shortModel(a)}` : "défaut"; tag.title = a ? `${PLABEL[a.provider]} : ${a.model}` : "défaut du projet"; }
      const dots = card.querySelector(`[data-dots="${id}"]`);
      if (dots) {
        const vs = all.filter(s => s.pipeline === p.id && s.step === id.split(".")[1] && s.variant);
        dots.innerHTML = vs.map(v => { const e = effective(v.id); return `<span class="mr-dot" data-provider="${e ? e.provider : ""}" title="${esc((slotById(v.id)?.label || v.id) + " : " + (e ? `${PLABEL[e.provider]} ${e.model}` : "défaut du projet"))}"></span>`; }).join("");
      }
    }
    for (const sel2 of el.querySelectorAll(".mr-select2")) {
      const has = !!assigned(sel2.dataset.slot);
      sel2.disabled = !has;
      sel2.title = has ? "Avec un second model, la tâche tourne sur les deux en parallèle, puis le principal relit et garde le meilleur." : "Choisissez d’abord le model principal de cette case.";
    }
    for (const b of el.querySelectorAll("[data-dualbadge]")) b.hidden = !secondOf(b.dataset.dualbadge);
    // Prompt of each placement: rewritten only when it changes (focus kept).
    for (const b of el.querySelectorAll("[data-prompts]")) {
      const html = promptsHtml(b.dataset.prompts);
      if (b._html === html) continue;
      const had = document.activeElement?.closest?.(".mr-prompt-btn");
      const key = had && b.contains(had) ? had.dataset.promptPos : null;
      b.innerHTML = html;
      b._html = html;
      if (key) b.querySelector(`.mr-prompt-btn[data-prompt-pos="${key}"]`)?.focus();
    }
    applySuggFilter(el, all);
    for (const n of el.querySelectorAll("[data-dual]")) {
      const a = assigned(n.dataset.dual), b = secondOf(n.dataset.dual);
      n.hidden = !b;
      if (!b) { n.textContent = ""; continue; }
      const same = a && a.provider === b.provider && a.model === b.model;
      n.dataset.same = same ? "1" : "";
      n.textContent = same
        ? "⚠ principal et second identiques : le mode double n’apporte presque rien."
        : `×2 : ${shortModel(a)} et ${shortModel(b)} travaillent en parallèle, chacun de son côté, puis ${shortModel(a)} relit et garde le meilleur — coût ≈ ×2,5, durée ≈ la plus longue des deux + la relecture.`;
    }
    for (const s of el.querySelectorAll("[data-status]")) {
      const id = s.dataset.status;
      s.innerHTML = statusHtml(id);
      s.dataset.kind = st.status[id]?.kind || (assigned(id) ? "saved" : "");
    }
    // Choix existant sur un model retiré : conservé, signalé « obsolète ».
    for (const o of el.querySelectorAll("[data-obsolete-warn]")) {
      const a = assigned(o.dataset.obsoleteWarn), b = secondOf(o.dataset.obsoleteWarn);
      const gone = [a, b].filter(Boolean).map(x => ({ x, r: removedInfo(x.provider, x.model) })).filter(g => g.r);
      o.hidden = !gone.length;
      o.textContent = gone.length ? gone.map(g => `⚠ ${g.x.model} est obsolète (${g.r.reason}). Votre choix est conservé : changez-le quand vous voulez.`).join(" ") : "";
    }
    // Suggestions : réécrites seulement si elles changent (focus et ouverture gardés).
    const wrap = el.querySelector("[data-reco-wrap]");
    if (wrap) {
      const html = recoBoxHtml() + (st.recoNotice ? `<p class="mr-reco-notice" role="status">✓ ${esc(st.recoNotice)}</p>` : "");
      if (wrap._html !== html) { wrap.innerHTML = html; wrap._html = html; }
    }
    for (const b of el.querySelectorAll("[data-reco]")) {
      const html = recoHtml(b.dataset.reco);
      if (b._html === html) continue;
      const open = b.querySelector("details.mr-reco-why")?.open;
      b.innerHTML = html;
      b._html = html;
      b.hidden = !html;
      if (open) { const d = b.querySelector("details.mr-reco-why"); if (d) d.open = true; }
      b.dataset.state = !html ? "" : st.reco.slots[b.dataset.reco].principal.applicable ? "ok" : "na";
    }
    const d = el.querySelector(`[data-distrib="${p.id}"]`);
    if (d) {
      const slots = all.filter(s => s.pipeline === p.id);
      const counts = {};
      for (const s of slots) { const a = assigned(s.id); const k = a ? a.provider : "inherit"; counts[k] = (counts[k] || 0) + 1; }
      d.innerHTML = `<b>Répartition :</b> ` + [...LLM, "local"].filter(k => counts[k]).map(k =>
        `<span class="mr-ptag" data-provider="${k}">${PSHORT[k]}</span> ${counts[k]}`).join(" · ")
        + `${counts.inherit ? `${Object.keys(counts).length > 1 ? " · " : ""}<span class="mr-ptag">hérité</span> ${counts.inherit}` : ""}`
        + (slots.some(s => secondOf(s.id)) ? ` · <span class="mr-dual-badge">×2</span> ${slots.filter(s => secondOf(s.id)).length}` : "");
    }
    adviceChecks(p);
    const hist = $(".mr-history", el);
    if (hist) { hist.hidden = !st.showHistory; if (st.showHistory) hist.innerHTML = '<h2 class="mr-h2">Historique</h2>' + historyHtml(); }
  }

  /** Conseils non imposés : on signale, on ne bloque rien. */
  function adviceChecks(p) {
    const el = root();
    const warn = (slot, text) => {
      const w = el.querySelector(`[data-warn="${slot}"]`);
      if (!w) return;
      w.hidden = !text;
      w.textContent = text ? `⚠ ${text}` : "";
    };
    const same = (x, y) => x && y && x.provider === y.provider && x.model === y.model;
    if (p.id === "dev") {
      const vert = assigned("dev.vert");
      const rouge = assigned("dev.rouge"), liste = assigned("dev.liste-tests");
      const clash = [same(rouge, vert) && "4a", same(liste, vert) && "3"].filter(Boolean);
      warn("dev.vert", clash.length ? `même model que ${clash.join(" et ")} : la preuve n’est plus indépendante (conseil : un model différent).` : "");
      warn("dev.rouge", same(rouge, vert) ? "même model que 4b (conseil : un model différent)." : "");
      warn("dev.liste-tests", same(liste, vert) ? "même model que 4b (conseil : un model différent)." : "");
    }
    if (p.id === "audit") {
      const f1 = family(assigned("audit.revue-manuelle")), f2 = family(assigned("audit.second-avis"));
      warn("audit.second-avis", f1 && f2 && f1 === f2 ? `même famille (${f1}) que la revue manuelle (conseil : une autre famille).` : "");
    }
  }

  // ------------------------------------------------------------------------
  // Enregistrement
  // ------------------------------------------------------------------------
  async function save(sel) {
    const slot = sel.dataset.slot;
    const role = sel.dataset.role === "second" ? "second" : "principal";
    const before = role === "second" ? valueOf2(slot) : valueOf(slot);
    const v = sel.value;
    if (v === before) return;
    // A placement removed takes its prompt with it: asked first, nothing lost silently.
    const lost = promptsLost(slot, v);
    if (lost.length && !confirm(`Retirer ${role === "second" ? "le second model" : "le model principal (et donc le second)"} supprimera aussi ${lost.length > 1 ? "les prompts" : "le prompt"} : ${lost.join(", ")}. Continuer ?`)) {
      ensureOption(sel, before);
      sel.value = before;
      return;
    }
    const [provider, ...rest] = v.split("|");
    const body = { ...(v ? { provider, model: rest.join("|") } : { default: true }), ...(role === "second" ? { role } : {}) };
    st.status[slot] = { kind: "saving", text: "enregistrement…" };
    patch();
    try {
      const r = await getJson(`/api/model-routing/${encodeURIComponent(slot)}`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      st.routing = await getJson("/api/model-routing");
      st.status[slot] = { kind: "saved", text: `✓ enregistré${role === "second" ? " (second)" : ""} · ${fmtTime(r.updatedAt || new Date().toISOString())}${r.warning ? ` — ⚠ ${r.warning}` : ""}` };
      // Le principal retiré emporte le second : le menu du second suit.
      const s2 = root()?.querySelector(`.mr-select2[data-slot="${CSS.escape(slot)}"]`);
      if (s2 && s2.dataset.filled) fillSelect(s2);
    } catch (e) {
      ensureOption(sel, before);
      sel.value = before;
      st.status[slot] = { kind: "error", text: `✕ non enregistré : ${e.message}` };
    }
    patch();
  }

  async function refreshLists() {
    st.refreshing = true;
    patch();
    await load(true);
    st.refreshing = false;
    renderShell();
  }

  function selectPipeline(id, focus) {
    if (!st.routing?.pipelines?.some(p => p.id === id)) return;
    st.pipeline = id;
    lsSet(LS.pipeline, id);
    for (const t of root().querySelectorAll(".mr-tab")) {
      const on = t.dataset.pipeline === id;
      t.setAttribute("aria-selected", on ? "true" : "false");
      t.tabIndex = on ? 0 : -1;
      if (on && focus) t.focus();
      if (on) t.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    }
    renderPanel();
  }

  // ------------------------------------------------------------------------
  // Ouverture / fermeture (appelées par Salle.router)
  // ------------------------------------------------------------------------
  function show() {
    const el = root();
    if (!el || !enabled()) return false;
    st.open = true;
    el.hidden = false;
    document.getElementById("main-row")?.classList.add("is-models");
    syncEntryPoints();
    if (!st.routing) {
      renderShell();
      load(false).then(renderShell).then(loadGaps);
    } else {
      // Retour sur la vue : relire les choix (un autre navigateur a pu changer).
      getJson("/api/model-routing").then(r => { st.routing = r; patch(); }).catch(() => {});
      getJson("/api/model-recommendations").then(r => { st.reco = r; patch(); }).catch(() => {});
      getJson("/api/chef-model").then(r => { st.chef = r; renderChef(); }).catch(() => {});
      loadGaps();
    }
    return true;
  }

  function hide() {
    if (!st.open) return;
    st.open = false;
    const el = root();
    if (el) el.hidden = true;
    document.getElementById("main-row")?.classList.remove("is-models");
    syncEntryPoints();
  }

  function open() {
    if (!enabled()) return;
    if (isRoute()) global.Salle?.router();
    else location.hash = "#/models";
  }

  function back() { location.hash = "#/"; }

  // ------------------------------------------------------------------------
  // Câblage
  // ------------------------------------------------------------------------
  function wire() {
    const el = root();
    if (!el || el._wired) return;
    el._wired = true;
    el.addEventListener("change", (e) => {
      if (e.target.closest(".mr-sugg-only")) {
        st.suggOnly = e.target.checked;
        lsSet(LS.suggOnly, st.suggOnly ? "1" : null);
        patch();
        return;
      }
      const chefSel = e.target.closest(".mr-chef-select");
      if (chefSel) { saveChef(chefSel.value); return; }
      const sel = e.target.closest(".mr-select, .mr-select2");
      if (sel) save(sel);
    });
    el.addEventListener("submit", (e) => {
      const form = e.target.closest(".mr-key-form");
      if (!form) return;
      e.preventDefault();
      keyAction(form.dataset.key, "save", form.querySelector(".mr-key-input"));
    });
    el.addEventListener("toggle", (e) => {
      const det = e.target.closest?.("details.mr-vars");
      if (!det) return;
      const k = det.dataset.vars;
      if (det.open) { st.openVariants.add(k); for (const s of det.querySelectorAll(".mr-select:not([data-filled]), .mr-select2:not([data-filled])")) fillSelect(s); }
      else st.openVariants.delete(k);
      lsSet(LS.open, [...st.openVariants].join(",") || null);
    }, true);
    el.addEventListener("click", (e) => {
      if (e.target.closest(".mr-back")) { back(); return; }
      if (e.target.closest(".mr-refresh")) { refreshLists(); return; }
      if (e.target.closest(".mr-chef-default")) { saveChef(""); return; }
      if (e.target.closest(".mr-hist-btn")) { st.showHistory = !st.showHistory; patch(); return; }
      if (e.target.closest(".mr-health-btn")) { st.showHealth = !st.showHealth; patch(); if (st.showHealth) loadHealth(); return; }
      if (e.target.closest(".mr-health-reload")) { loadHealth(); return; }
      if (e.target.closest(".mr-obs-btn")) { st.showObs = !st.showObs; patch(); if (st.showObs) loadObs(); return; }
      if (e.target.closest(".mr-obs-reload")) { loadObs(); return; }
      const pb = e.target.closest(".mr-prompt-btn");
      if (pb) { openEditor(pb.dataset.promptSlot, pb.dataset.promptPos, pb); return; }
      const ra = e.target.closest("[data-reco-apply]");
      if (ra) { st.recoNotice = null; recoPrepare("one", ra.dataset.recoApply); return; }
      if (e.target.closest(".mr-reco-empty")) { st.recoNotice = null; recoPrepare("empty"); return; }
      if (e.target.closest(".mr-reco-ok-btn")) { recoConfirm(); return; }
      if (e.target.closest(".mr-reco-cancel")) { st.recoConfirm = null; patch(); return; }
      if (e.target.closest(".mr-langs-btn") && global.Langue) { global.Langue.toggleModels(root()); return; }
      if (e.target.closest(".mr-keys-btn")) { st.showKeys = !st.showKeys; renderKeys(); if (st.showKeys) loadKeys(); return; }
      const kt = e.target.closest(".mr-key-test");
      if (kt) { keyAction(kt.closest("form").dataset.key, "test"); return; }
      const kd = e.target.closest(".mr-key-del");
      if (kd) { keyAction(kd.closest("form").dataset.key, "del"); return; }
      if (e.target.closest(".mr-gaps-btn")) { st.showGaps = !st.showGaps; st.gapNotice = null; syncGapBadges(); if (st.showGaps) loadGaps(); return; }
      const acc = e.target.closest(".mr-gap-accept");
      if (acc) { acc.disabled = true; decideGap(acc.dataset.gap, "accept", acc.dataset.choice); return; }
      const rej = e.target.closest(".mr-gap-reject");
      if (rej) { rej.disabled = true; decideGap(rej.dataset.gap, "reject"); return; }
      const tab = e.target.closest(".mr-tab");
      if (tab) { selectPipeline(tab.dataset.pipeline); return; }
      const go = e.target.closest(".mr-goto");
      if (go) { selectPipeline(go.dataset.goto, true); $(".mr-panel", el)?.scrollIntoView?.({ block: "start" }); return; }
      if (e.target.closest(".mr-mig-ok")) {
        lsSet(LS.migration, st.routing?.migration?.at || null);
        e.target.closest(".mr-migration")?.remove();
      }
    });
    // Onglets au clavier : flèches, Début, Fin.
    el.addEventListener("keydown", (e) => {
      const tab = e.target.closest?.(".mr-tab");
      if (!tab) return;
      const ids = st.routing.pipelines.map(p => p.id);
      const i = ids.indexOf(tab.dataset.pipeline);
      const j = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: ids.length - 1 }[e.key];
      if (j == null) return;
      e.preventDefault();
      selectPipeline(ids[(j + ids.length) % ids.length], true);
    });
    document.getElementById("btn-models")?.addEventListener("click", () => (st.open ? back() : open()));
    document.addEventListener("keydown", (e) => {
      const typing = e.target.closest?.("input, textarea, select, [contenteditable='true']");
      const overlayOpen = !!document.querySelector(".overlay:not([hidden])");
      if (st.open && !overlayOpen && e.key === "Escape" && !typing) { e.preventDefault(); back(); return; }
      // « g » puis « m » : ouvrir la vue de n'importe où.
      if (typing || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === "g") { st.gPending = Date.now(); return; }
      if (e.key === "m" && Date.now() - st.gPending < 1200) { st.gPending = 0; open(); }
    }, true);
  }

  function init() {
    readUrlParam();
    syncEntryPoints();
    wire();
    // Badge « ⚑ » de la pill : les lacunes ouvertes se voient sans ouvrir la vue.
    if (enabled()) {
      loadGaps();
      setInterval(() => { if (!document.hidden && enabled()) loadGaps(); }, 60_000);
    }
  }

  global.Models = {
    init, applyUi, show, hide, open, enabled, isRoute, selectPipeline,
    get isOpen() { return st.open; },
  };
})(window);
