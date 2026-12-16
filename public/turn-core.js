// ============================================================================
// public/turn-core.js — v0.31.0 : vu/acquitté, arrêt par le chef, journal
// ============================================================================
//
// UN SEUL fichier pour le navigateur (chargé en <script>) et Node (importé pour
// ses effets par fleet-status-core.mjs et server.js) : aucun import/export, il
// pose `globalThis.TurnCore`. Un script classique sans `this` de premier niveau
// est aussi un module ES valide.
//
// Trois règles partagées par tous les réducteurs d'état :
//
// 1. ACQUITTEMENT (« vu ») : un événement `notification/acknowledged` ajouté au
//    log fait passer `error` (échec ou arrêt) à `idle`. Comme la question
//    acquittée de 0.25.0, c'est un événement de log et pas un sidecar : tous
//    les réducteurs lisent déjà le log dans l'ordre, l'acquittement survit au
//    redémarrage, part par le SSE, et un nouveau tour reprend naturellement la
//    main. `unread` passe par le marqueur de lecture existant (/api/mark-read),
//    `input` par « Marquer comme répondue ».
//
// 2. ARRÊT PAR LE CHEF : `kill-stalled.mjs` clôt le tour par un result
//    `error_killed_by_conductor`. L'état reste `error` (vocabulaire verrouillé),
//    avec l'attribut additif `stopped` ({by, reason}) pour l'afficher « Arrêté
//    par le chef » et non « Échec ». Avant 0.31.0, dispatch.mjs écrivait ensuite
//    un second result (« model indisponible… le CLI a échoué ») qui masquait
//    l'arrêt : tout result qui suit un arrêt dans le même tour est ignoré.
//
// 3. JOURNAL : `createJournal()` réduit les événements, dans l'ordre, en une
//    liste de tours (demande, ce qui a été fait, issue, durée, coût, model).
//    Déterministe, aucun appel LLM. Le serveur l'utilise sur la fin du log, le
//    client y pousse ensuite les événements du SSE.
// ============================================================================
(function (g) {
  "use strict";

  function isAcknowledged(ev) {
    return !!ev && ev.type === "notification" && ev.subtype === "acknowledged";
  }
  function isQuestionResolved(ev) {
    return !!ev && ev.type === "notification" && ev.subtype === "question_resolved";
  }
  function isConductorStop(ev) {
    return !!ev && ev.type === "result" && ev.subtype === "error_killed_by_conductor";
  }
  /** Même définition que fleet-status-core.isPhantomResult (copie : le client
   *  ne peut pas importer ce module Node). */
  function isPhantomResult(ev) {
    return !!ev && ev.type === "result" && !ev.synthetic &&
      ev.num_turns === 0 && ev.duration_api_ms === 0;
  }
  /** The text a `result` answers with: its own `result` field, else the last
   *  assistant text. The last text alone is not enough: a turn may hold several
   *  results, written after the text of the next one (incident 2026-12-16). */
  function resultText(ev, lastText) {
    const own = !isResultError(ev) && typeof ev?.result === "string" ? ev.result.trim() : "";
    return own || String(lastText || "").trim();
  }
  function isResultError(ev) {
    return !!ev && (!!ev.is_error || (typeof ev.subtype === "string" && ev.subtype.startsWith("error")));
  }
  /** Ouverture de tour (même règle que les réducteurs d'état).
   *  0.57.1 — a pipeline or dual-model run dispatched by the chef writes a
   *  SOURCED user_prompt and no system/init in the musician's log (its steps have
   *  their own logs): `pipeline_start` / `dual_start` is then the only sign that
   *  a turn began. Without it, the previous question stayed `input` for the whole
   *  run and came back at its result ("À examiner" kept answered questions). */
  function isTurnStart(ev) {
    if (!ev) return false;
    return (ev.type === "user_prompt" && !ev.source) ||
      (ev.type === "system" && (ev.subtype === "init" || ev.subtype === "pipeline_start" || ev.subtype === "dual_start"));
  }
  /** State once a turn opens: a new turn supersedes a pending question, an
   *  unread result or a failure (0.57.1 — `input` and `error` used to survive
   *  until the first assistant event, which a pipeline run never writes). */
  function stateAtTurnStart(state) {
    return state === "idle" || state === "unread" || state === "input" || state === "error" ? "live" : state;
  }
  function stopInfo(ev) {
    const reason = typeof ev.reason === "string" && ev.reason.trim() ? ev.reason.trim() : "";
    return { by: ev.stopped_by || "chef", reason, ts: ev.timestamp || null };
  }
  // 0.47.2 — demande utilisateur : « Si il n'y a pas eu de probleme, ca n'aurait
  // pas du etre affiche en rouge ». Un arrêt VOLONTAIRE (chef, supervision,
  // essai, utilisateur) s'affiche neutre, avec son auteur et son motif.
  const STOP_BY = { chef: "par le chef", supervision: "par la supervision", test: "(essai)", utilisateur: "par l'utilisateur" };
  function stopWord(stop) {
    return `Arrêté ${STOP_BY[stop && stop.by] || (stop && stop.by ? `par ${stop.by}` : "par le chef")}`;
  }
  /** « ■ Arrêté par le chef — motif ». */
  function stopText(stop) {
    return `■ ${stopWord(stop)}${stop && stop.reason ? ` — ${stop.reason}` : ""}`;
  }
  /** Tour d'essai (dispatch.mjs --test "<libellé>") : jamais affiché en rouge. */
  function testInfo(ev) {
    const t = ev && ev.test;
    if (!t) return null;
    return { label: typeof t === "string" ? t : (t.label || "essai"), by: (t && t.by) || null };
  }

  // --------------------------------------------------------------------------
  // Résumés
  // --------------------------------------------------------------------------
  // Consignes ajoutées par le chef ou par dispatch.mjs : ce n'est pas la demande.
  const BOILERPLATE = [
    /\n\s*-{3,}\s*\n\s*Une fois ta tâche terminée[\s\S]*$/i,
    /\n\s*-{3,}\s*\n\s*RÈGLE DE FIN DE TOUR[\s\S]*$/i,
    /\n\s*RÈGLE DE FIN DE TOUR\s*:[\s\S]*$/i,
  ];
  const PREFIXES = /^\s*(\[(?:CHEF_ANSWER|ANSWER|CALLBACK_WAKE[^\]]*|NEEDS_CHEF_INPUT_FROM:[^\]]*|REPRISE)\]\s*)+/i;

  // A question to the user is the whole text after its sentinel, every line of
  // it (user, 2026-11-05: a question cut on the card could not be answered). Null
  // when the text asks nothing; "" when the sentinel carries no text.
  function questionOf(text) {
    const m = /^NEEDS_USER_INPUT:\s*([\s\S]*)$/m.exec(String(text || ""));
    return m ? m[1].trim() : null;
  }
  // A short form for narrow places: cut between two words, and it says it is cut
  // (`cut`, `total`), so that no surface can pass it off as the whole question.
  function questionExcerpt(text, max = 160) {
    const flat = String(text || "").replace(/\s+/g, " ").trim();
    if (flat.length <= max) return { text: flat, cut: false, total: flat.length };
    const head = flat.slice(0, max);
    const atWord = flat[max] === " " ? head : head.replace(/\s+\S*$/, "");
    return { text: (atWord || head).trimEnd(), cut: true, total: flat.length };
  }
  // The quote opening an answer sent through the chef. It is a reminder for the
  // user: when it is partial it says so, and the chef must not read it as the question.
  function answerPrefix(name, question, max = 160) {
    const x = questionExcerpt(question, max);
    return x.cut
      ? `Réponse pour ${name} à sa question (extrait, ${x.text.length} caractères sur ${x.total} ; question complète dans le journal de ${name}) « ${x.text}… » : `
      : `Réponse pour ${name} à sa question « ${x.text} » : `;
  }

  function oneLine(s, max) {
    const t = String(s || "").replace(/\s+/g, " ").trim();
    if (t.length <= max) return t;
    return t.slice(0, max - 1).replace(/\s+\S*$/, "") + "…";
  }
  // HTML answers (0.105.0) → plain lines for summaries. The server imports this
  // file without html-render.js: crude tag stripping is enough for one-liners.
  function htmlToLines(s) {
    const H = globalThis.HtmlRender;
    if (H) return H.isHtml(s) ? H.toPlain(s) : s;
    if (!/<\/(?:p|li|div|h[1-6]|td|th|tr|ul|ol|table|pre|blockquote|section)\s*>/i.test(s)) return s;
    return s
      .replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/gi, " ")
      .replace(/<br\s*\/?>|<\/?(?:p|li|div|h[1-6]|tr|ul|ol|table|pre|blockquote|section)\b[^>]*>/gi, "\n")
      .replace(/<[^>]*>/g, "")
      .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&");
  }
  function stripMd(s) {
    return htmlToLines(String(s || ""))
      .replace(/```[\s\S]*?```/g, " ")
      .replace(/`([^`]*)`/g, "$1")
      .replace(/\*\*([^*]+)\*\*/g, "$1")
      .replace(/__([^_]+)__/g, "$1")
      .replace(/^\s{0,3}#{1,6}\s+/gm, "")
      .replace(/^\s*[-*•]\s+/gm, "")
      .replace(/^\s*>\s?/gm, "")
      .replace(/\[([^\]]+)\]\((https?:[^)]+)\)/g, "$1")
      // Identifier marks (0.107.0): [[kind:value]] → value.
      .replace(/\[\[(?:(?:todo|t[aâ]che|item|run|ex[ée]cution|queue|attente|pending|commit|sha|version|projet|project|musicien|fichier|file|chemin|path|case|slot)\s*:\s*)?([^\[\]\n]{1,200})\]\]/gi, "$1");
  }

  /** Texte complet d'une demande, sans boilerplate ni préfixe de relais. */
  function cleanPrompt(text) {
    let t = String(text || "");
    for (const re of BOILERPLATE) t = t.replace(re, "");
    return t.replace(PREFIXES, "").trim();
  }

  // Texte complet gardé par tour (plié/déplié du journal, 0.33.0), borné : le
  // serveur garde jusqu'à 200 tours en mémoire par musicien.
  const FULL_MAX = 12000;
  function capped(text) {
    const t = String(text || "").trim();
    return t.length <= FULL_MAX ? { text: t, cut: false } : { text: t.slice(0, FULL_MAX), cut: true };
  }

  /** La demande d'un tour, sans le boilerplate, en une ligne courte. */
  function summarizePrompt(text, max = 160) {
    const t = cleanPrompt(text);
    const lines = stripMd(t).split("\n").map(s => s.trim()).filter(Boolean);
    return oneLine(lines.slice(0, 3).join(" — "), max);
  }

  /** 1 à 3 lignes de ce que le tour a produit, tirées du result. */
  function summarizeResult(text, maxLines = 3, max = 160) {
    const raw = String(text || "").replace(/^\s*NEEDS_(USER|CHEF)_INPUT\s*:.*$/gim, "");
    const lines = stripMd(raw).split("\n").map(s => s.trim())
      .filter(s => s && !/^[-=_*|:\s]+$/.test(s) && !/^\|.*\|$/.test(s));
    return lines.slice(0, maxLines).map(s => oneLine(s, max));
  }

  const URL_RE = /https?:\/\/[^\s)<>\]"'`]+/g;
  const VERSION_RE = /\b(?:v|version\s+|versionName\s*=?\s*"?)(\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)\b/gi;
  // Sortie de `git commit` : « [master 5bf1dde] docs: … ».
  const COMMIT_RE = /^\[([\w./-]+)(?: \(root-commit\))? ([0-9a-f]{7,40})\] (.+)$/gm;

  // « commit 5bf1dde », « committed it as 1f115b8 », « commité en local (e5b0408 ».
  const COMMIT_CITED_RE = /\bcommit(?:t?ed|t?é|s)?\b[^\n]{0,24}?\b(?=[0-9a-f]*\d)([0-9a-f]{7,40})\b/gi;

  function uniq(a) { return [...new Set(a)]; }
  function toolResultText(c) {
    if (typeof c === "string") return c;
    if (Array.isArray(c)) return c.map(x => (x && typeof x.text === "string") ? x.text : "").join("\n");
    return "";
  }

  // --------------------------------------------------------------------------
  // Journal
  // --------------------------------------------------------------------------
  function createJournal(opts = {}) {
    const max = opts.max || 100;
    const turns = [];
    let cur = null;           // tour ouvert
    let pendingPrompt = null; // user_prompt sourcé en attente de son init
    let lastText = "";
    // 0.66.0 — « Je veux qu'il y ait toutes les logs »: dispatch.mjs stamps every
    // line of a turn with `orch_turn`. Two turns of the same musician writing
    // into the same log at once (or a turn's tail written after its result)
    // are then attributed to the right turn instead of a prompt-less one.
    const byId = new Map();
    let lastSys = "";         // last system subtype (failover continuation, old logs)

    function switchTo(t) {
      if (t === cur) return;
      if (cur) cur._last = lastText;
      cur = t;
      lastText = (t && t._last) || "";
    }

    // Lanes (0.101.0): a lane rule written before the turn opened (it waited),
    // and the tasks running in lanes ≥ 1 (their own log, a marker here).
    const pendingSerial = new Map();
    const laneTurns = new Map();
    function open(ev, promptEv) {
      if (cur) cur._last = lastText;
      cur = newTurn(ev, promptEv);
      turns.push(cur);
      if (cur.turnId) byId.set(cur.turnId, cur);
      if (cur.turnId && pendingSerial.has(cur.turnId)) { cur.serial = pendingSerial.get(cur.turnId); pendingSerial.delete(cur.turnId); }
      trim();
      lastText = "";
      pendingPrompt = null;
    }
    function trim() {
      if (turns.length > max) {
        for (const old of turns.splice(0, turns.length - max)) { if (old.turnId) { byId.delete(old.turnId); laneTurns.delete(old.turnId); } }
      }
    }
    function newTurn(ev, promptEv) {
      return {
        turnId: ev.orch_turn || (promptEv && promptEv.orch_turn) || null,
        id: (promptEv && promptEv.timestamp) || ev.timestamp || null,
        start: (promptEv && promptEv.timestamp) || ev.timestamp || null,
        prompt: promptEv ? summarizePrompt(promptEv.text) : "",
        promptFull: promptEv ? capped(cleanPrompt(promptEv.text)) : null,
        resultFull: null,
        source: promptEv ? (promptEv.source || null) : null,
        model: (promptEv && promptEv.model) || null,
        provider: null,
        hasInit: ev.type === "system",
        end: null, outcome: "running", subtype: null,
        summary: [], question: "", durationMs: null, costUsd: null,
        commits: [], pushed: false, versions: [], urls: [],
        stop: null, ack: null, resolved: null, tools: 0,
        test: promptEv ? testInfo(promptEv) : null,
      };
    }
    /** Lane markers: never become `cur` (lane-0 events are never attributed to them). */
    function laneEvent(ev) {
      const id = ev.orch_turn;
      if (ev.subtype === "lane_exclusive") {
        const s = { rule: ev.rule || "", text: ev.text || "", resource: ev.resource || null };
        const tr = id ? (byId.get(id) || laneTurns.get(id)) : null;
        if (tr) tr.serial = s; else if (id) pendingSerial.set(id, s);
        return;
      }
      let lt = id ? laneTurns.get(id) : null;
      if (!lt) {
        lt = newTurn(ev, null);
        lt.prompt = summarizePrompt(ev.title || "");
        lt.hasInit = false;
        lt.lane = { lane: ev.lane, branch: ev.branch || null, task: ev.task || null };
        if (id && pendingSerial.has(id)) { lt.serial = pendingSerial.get(id); pendingSerial.delete(id); }
        turns.push(lt);
        if (id) laneTurns.set(id, lt);
        trim();
      }
      if (ev.state === "running") return;
      lt.end = ev.timestamp || null;
      if (lt.start && lt.end) { const d = Date.parse(lt.end) - Date.parse(lt.start); if (Number.isFinite(d) && d >= 0) lt.durationMs = d; }
      lt.lane.outcome = ev.outcome || ev.state;
      if (ev.state === "input") { lt.outcome = "question"; lt.question = String(ev.question || "").split(/NEEDS_(?:USER|CHEF)_INPUT\s*:/).pop().trim(); }
      else if (ev.state === "paused") { lt.outcome = "error"; lt.subtype = "intégration en pause"; lt.summary = [ev.why || ev.reason || "intégration en pause"]; lt.lane.diff = ev.diff || null; }
      else if (ev.state === "interrupted") { lt.outcome = "interrupted"; lt.summary = [ev.text || ""]; }
      else {
        lt.outcome = "ok";
        lt.summary = [ev.outcome === "nothing" ? "rien à intégrer" : `intégré dans la branche principale${ev.commit ? ` (${ev.commit})` : ""}`];
        if (ev.commit) lt.commits.push({ sha: ev.commit, msg: "intégration du couloir" });
        if (ev.version) lt.versions.push(ev.version);
      }
    }

    // A turn-less event (old logs, before `orch_turn`) with no turn open: the
    // pending sourced prompt starts it (a pipeline run launched by the chef
    // writes no init), otherwise it is the tail of the previous turn.
    function adopt(ev) {
      if (pendingPrompt) { open(ev, pendingPrompt); return; }
      const l = last();
      if (l) { switchTo(l); return; }
      open(ev, null);
    }

    function last() { return turns.length ? turns[turns.length - 1] : null; }

    function push(ev) {
      if (!ev || typeof ev !== "object" || ev.type === "stream_event") return;
      const t = ev.type;
      // Route by turn id: the event belongs to that turn, whatever was written in between.
      let routed = false;
      if (ev.orch_turn && byId.has(ev.orch_turn) && !(t === "user_prompt" && !ev.dual && byId.get(ev.orch_turn).prompt)) {
        switchTo(byId.get(ev.orch_turn));
        routed = true;
      }
      const prevSys = lastSys;
      if (t === "system" && typeof ev.subtype === "string") lastSys = ev.subtype;
      if (t === "user_prompt") {
        if (routed) {
          // The turn's own prompt arriving after its first events: fill it in.
          if (!cur.prompt && ev.text) { cur.prompt = summarizePrompt(ev.text); cur.promptFull = capped(cleanPrompt(ev.text)); cur.source = ev.source || cur.source; }
          return;
        }
        // A sourced prompt written by a dispatch (it carries its turn id) IS the
        // turn start; one written by the server (notification relay) waits for its init.
        if (ev.source && !ev.dual && !ev.orch_turn) { pendingPrompt = ev; return; }
        if (cur && cur.outcome === "running") { cur.outcome = "interrupted"; cur.end = ev.timestamp || null; }
        open(ev, ev);
        // Mode double model (0.44.0) : deux branches puis la relecture, un seul tour.
        if (ev.dual) cur.dual = { run: ev.dual.run, mode: ev.dual.mode, principal: ev.dual.principal, second: ev.dual.second, sameModel: !!ev.dual.sameModel, branches: [], review: null };
        // Pipelines (0.48.0) : la frise des étapes d'une exécution, un seul tour.
        if (ev.pipeline) cur.pipeline = { run: ev.pipeline.run, pipeline: ev.pipeline.pipeline, mode: ev.pipeline.mode, kind: ev.pipeline.kind || null,
          resumed: !!ev.pipeline.resumed, planned: ev.pipeline.steps || [], steps: [], warnings: [], limit: null, loops: 0, status: "running" };
        if (ev.pipelineBypass) cur.bypass = { reason: ev.pipelineBypass.reason || "", by: ev.pipelineBypass.by || "" };
        if (ev.lane) cur.lane = { lane: ev.lane.lane, branch: ev.lane.branch || null, task: ev.lane.task || null, rule: ev.lane.rule || null };
        return;
      }
      if (t === "system" && (ev.subtype === "lane_exclusive" || ev.subtype === "lane_task")) { laneEvent(ev); return; }
      if (t === "system" && typeof ev.subtype === "string" && ev.subtype.startsWith("pipeline_")) {
        const p = (cur && cur.pipeline) || (last() && last().pipeline);
        if (!p) return;
        const q = ev.pipeline || {};
        if (ev.subtype === "pipeline_step_start") {
          p.steps.push({ key: q.key, id: q.step, slot: q.slot, attempt: q.attempt || 1, model: ev.model || null, provider: ev.provider || null,
            second: ev.second || null, source: ev.modelSource || null, status: "running", why: null, durationMs: null, served: null,
            item: q.item || null, itemText: q.itemText || null, slotPrompts: Array.isArray(ev.slotPrompts) && ev.slotPrompts.length ? ev.slotPrompts : null });
        } else if (ev.subtype === "pipeline_escalate") {
          // 0.49.0 : le léger a dépassé son périmètre, l'exécution passe en complet.
          p.mode = "complet"; p.escalated = ev.text || "monté en complet";
        } else if (ev.subtype === "pipeline_limit_extended") {
          p.extended = ev.text || "allocation supplémentaire"; p.limit = null;
        } else if (ev.subtype === "pipeline_item_covered") {
          p.covered = (p.covered || 0) + 1;
        } else if (ev.subtype === "pipeline_item_done") {
          p.items = (p.items || 0) + 1;
        } else if (ev.subtype === "pipeline_step_done") {
          let s = p.steps.find(x => x.key === q.key);
          if (!s) { s = { key: q.key, id: q.step, slot: q.slot, attempt: q.attempt || 1, item: q.item || null }; p.steps.push(s); }
          Object.assign(s, { status: ev.status, why: ev.why || null, durationMs: ev.durationMs ?? null, served: ev.served || null,
            model: ev.model || s.model || null, source: ev.modelSource || s.source || null, costUsd: ev.costUsd ?? null, test: ev.test || null, covered: !!ev.covered });
        } else if (ev.subtype === "pipeline_backoff") {
          // 0.60.0 : attente après des erreurs de lancement, avec les choix offerts.
          p.backoff = { tier: ev.tier ?? null, maxTiers: ev.maxTiers ?? null, waitMs: ev.waitMs ?? null, until: ev.until || null,
            failures: ev.failures ?? null, model: ev.model || null, slot: q.slot || null, text: ev.text || "", stderrLog: ev.stderrLog || null };
        } else if (ev.subtype === "pipeline_backoff_end") {
          p.backoff = null;
        } else if (ev.subtype === "pipeline_model_test") {
          p.modelTest = { status: ev.status || null, ok: ev.ok ?? null, why: ev.why || null, model: ev.model || null,
            logName: ev.logName || null, logFile: ev.logFile || null, text: ev.text || "" };
        } else if (ev.subtype === "pipeline_warning") {
          p.warnings.push(ev.text || "");
        } else if (ev.subtype === "pipeline_loop") {
          p.loops++;
        } else if (ev.subtype === "pipeline_defect") {
          // 0.65.0: every detected defect is reported at once and blocks delivery.
          p.defects = p.defects || [];
          for (const d of ev.defects || []) p.defects.push(`[${d.severity || "?"}] ${String(d.description || "").slice(0, 200)}`);
        } else if (ev.subtype === "pipeline_chef_pause") {
          // 0.133.0: a process pause is settled by the chef, not asked to the user.
          p.chefPause = ev.text || "pause de processus transmise au chef";
        } else if (ev.subtype === "pipeline_chef_decision" || ev.subtype === "pipeline_chef_pause_to_user") {
          p.chefDecisions = p.chefDecisions || [];
          p.chefDecisions.push(ev.text || "");
        } else if (ev.subtype === "pipeline_interface_gate" && ev.delegated) {
          // 0.180.0: the mockup decided in the user's place (delay of the automatic answer rule, or asked) — always visible.
          p.delegated = p.delegated || [];
          p.delegated.push(ev.text || "");
        } else if (ev.subtype === "pipeline_summary") {
          p.backoff = null;
          p.status = (q && q.status) || p.status;
          p.totalMs = ev.totalMs ?? null;
        }
        return;
      }
      if (t === "notification" && ev.subtype === "pipeline_limit") {
        const p = (cur && cur.pipeline) || (last() && last().pipeline);
        if (p) p.limit = { limit: ev.limit, value: ev.value ?? null, text: ev.text || "", why: ev.why || null };
        return;
      }
      if (t === "system" && typeof ev.subtype === "string" && ev.subtype.startsWith("dual_")) {
        const d = (cur && cur.dual) || (last() && last().dual);
        if (!d) return;
        if (ev.subtype === "dual_branch_done") {
          d.branches = d.branches.filter(b => b.role !== (ev.dual && ev.dual.role));
          d.branches.push({ role: ev.dual && ev.dual.role, model: ev.model, served: ev.served || null, provider: ev.provider, status: ev.status, error: ev.error || null, costUsd: ev.costUsd ?? null, durationMs: ev.durationMs ?? null, diffstat: ev.diffstat || null });
        } else if (ev.subtype === "dual_branch_failed") {
          d.secondFailed = ev.error || "échec";
        } else if (ev.subtype === "dual_review_start") {
          d.review = { model: ev.model, provider: ev.provider, status: "running" };
        } else if (ev.subtype === "dual_summary") {
          if (Array.isArray(ev.branches)) d.branches = ev.branches;
          if (ev.review) d.review = ev.review;
          if (ev.dual && ev.dual.paused) d.paused = true;
          d.archive = ev.dual && ev.dual.archive;
          d.totalMs = ev.totalMs ?? null;
        } else if (ev.subtype === "dual_interrupted") {
          d.interrupted = ev.text || "interrompue";
        }
        return;
      }
      // Demandes d'autorisation interactives (0.45.0) : chaque demande et sa
      // décision (une fois, toujours, règle, refus, expiré sans réponse).
      if ((t === "system" && ev.subtype === "permission_request") || (t === "notification" && ev.subtype === "permission_decision")) {
        const tr = cur || last();
        const p = ev.permission || {};
        if (!tr) return;
        if (!tr.permissions) tr.permissions = [];
        let e = p.id ? tr.permissions.find(x => x.id === p.id) : null;
        if (!e) { e = { id: p.id || null, tool: p.tool || "", preview: p.preview || "", decision: null }; tr.permissions.push(e); }
        if (t === "notification") Object.assign(e, { decision: p.decision || null, rule: p.rule || null, message: p.message || null, by: p.by || null });
        return;
      }
      if (t === "system" && ev.subtype === "init") {
        // Un second init dans un tour ouvert (bascule de provider) reste le même
        // tour, sauf si une nouvelle demande sourcée l'a précédé.
        if (routed) { /* the turn's own init (failover leg, resumed provider) */ }
        else if ((!cur || cur.outcome !== "running") && !pendingPrompt && !ev.orch_turn && /^(failover|failover-note|limited-no-failover|fallback_refused|task_notification|task_updated|background_tasks_changed)$/.test(prevSys) && last()) {
          // Old logs: the failover leg of the turn that just hit its limit.
          switchTo(last());
        } else if (!cur || cur.outcome !== "running" || (cur.hasInit && pendingPrompt)) {
          if (cur && cur.outcome === "running") { cur.outcome = "interrupted"; }
          open(ev, pendingPrompt);
        }
        cur.hasInit = true;
        if (ev.model) cur.model = ev.model;
        if (ev.provider) cur.provider = ev.provider;
        if (!cur.start && ev.timestamp) cur.start = ev.timestamp;
        return;
      }
      if (isAcknowledged(ev)) {
        const l = last();
        if (l) l.ack = { ts: ev.timestamp || null, by: ev.by || "", note: ev.note || "" };
        return;
      }
      if (isQuestionResolved(ev)) {
        const l = last();
        if (l) l.resolved = { ts: ev.timestamp || null, note: ev.note || "" };
        return;
      }
      // 0.121.0 — answered in place of the inactive user (Opus 5.5): marked on
      // the turn that asked; written before the answer's own turn starts.
      if (t === "notification" && ev.subtype === "auto_answer") {
        const tr = (cur && cur.outcome === "running") ? cur : last();
        const a = ev.autoAnswer || {};
        if (tr) tr.autoAnswer = { id: a.id || null, status: a.status || null, kind: a.kind || null, answer: a.answer || null, decision: a.decision || null,
          reason: a.reason || null, hits: a.hits || [], recovery: a.recovery || null, text: oneLine(ev.text || "", 300), ts: ev.timestamp || null };
        return;
      }
      // Langue de discussion (0.51.0) : écart détecté, reformulé ou non.
      if (t === "system" && ev.subtype === "language_mismatch") {
        const tr = cur || last();
        if (tr) tr.langIssue = { detected: ev.lang?.detected || null, target: ev.lang?.target || null, reason: ev.lang?.reason || null, reformulated: !!ev.lang?.reformulated, error: ev.lang?.error || null };
        return;
      }
      if (t === "assistant") {
        if (!cur) { if (ev.orch_turn) open(ev, pendingPrompt); else adopt(ev); }
        if (ev.lang && ev.lang.reformulated) cur.lang = { detected: ev.lang.detected, target: ev.lang.target, reason: ev.lang.reason, by: ev.lang.by || null, original: typeof ev.lang.original === "string" ? capped(ev.lang.original) : null };
        const m = ev.message || {};
        if (m.model && m.model !== "<synthetic>") cur.model = m.model;
        for (const b of m.content || []) {
          if (b && b.type === "text" && b.text) lastText = b.text;
          if (b && b.type === "tool_use") {
            cur.tools++;
            const cmd = b.input && typeof b.input.command === "string" ? b.input.command : "";
            if (/\bgit\b[^\n]*\bpush\b/.test(cmd)) cur.pushed = true;
          }
        }
        return;
      }
      if (t === "user" && cur) {
        for (const c of (ev.message && ev.message.content) || []) {
          if (!c || c.type !== "tool_result" || c.is_error) continue;
          const txt = toolResultText(c.content);
          if (!txt || txt.length > 200000) continue;
          let mm; COMMIT_RE.lastIndex = 0;
          while ((mm = COMMIT_RE.exec(txt)) !== null) {
            if (!cur.commits.some(x => x.sha === mm[2])) cur.commits.push({ sha: mm[2].slice(0, 7), branch: mm[1], msg: oneLine(mm[3], 90) });
          }
        }
        return;
      }
      if (t === "result") {
        if (isPhantomResult(ev)) return;
        // Un result qui suit un arrêt du chef dans le même tour (ancien
        // « model indisponible » de dispatch.mjs) ne change rien.
        const l = last();
        if (!routed && (!cur || cur.outcome !== "running") && l && l.outcome === "stopped") return;
        if (routed && cur.outcome === "stopped") return;
        // A result with no turn open: its own turn (by id), the pending sourced
        // prompt, or the tail of the previous turn (a result written by
        // dispatch.mjs after the CLI's own, old logs) — never a prompt-less turn.
        if (!cur) { if (ev.orch_turn) open(ev, pendingPrompt); else adopt(ev); }
        const text = typeof ev.result === "string" ? ev.result : "";
        const needs = questionOf(lastText || text);
        const asksChef = /NEEDS_CHEF_INPUT:/i.test(lastText) || /NEEDS_CHEF_INPUT:/i.test(text);
        cur.subtype = typeof ev.subtype === "string" ? ev.subtype : null;
        if (isConductorStop(ev)) { cur.outcome = "stopped"; cur.stop = stopInfo(ev); }
        else if (isResultError(ev) && ev.synthetic) cur.outcome = "system";
        else if (isResultError(ev)) cur.outcome = "error";
        else if (needs !== null) { cur.outcome = "question"; cur.question = needs; }
        else if (asksChef) cur.outcome = "ask_chef";
        else cur.outcome = "ok";
        cur.durationMs = Number.isFinite(ev.duration_ms) && ev.duration_ms > 0 ? ev.duration_ms : null;
        cur.costUsd = Number.isFinite(ev.total_cost_usd) ? ev.total_cost_usd : null;
        if (ev.model) cur.model = ev.model;
        if (ev.provider) cur.provider = ev.provider;
        cur.end = ev.timestamp || (cur.start && cur.durationMs ? new Date(Date.parse(cur.start) + cur.durationMs).toISOString() : null);
        if (!cur.durationMs && cur.start && ev.timestamp) {
          const d = Date.parse(ev.timestamp) - Date.parse(cur.start);
          if (Number.isFinite(d) && d >= 0) cur.durationMs = d;
        }
        // Un result vide ou laconique (« ok ») : le dernier texte en dit plus.
        const served = text.trim().length >= 20 || !lastText ? (text || lastText) : lastText;
        cur.summary = cur.outcome === "stopped"
          ? [cur.stop.reason || "arrêté par la supervision du chef"]
          : summarizeResult(served);
        cur.resultFull = served.trim() ? capped(served) : null;
        // Commits, versions et URL : dans le result ET dans le dernier texte de
        // l'assistant (le result du CLI ne le reprend pas toujours).
        const body = text === lastText ? text : `${text}\n${lastText}`;
        // `git commit -q` n'affiche rien : le musicien cite souvent le SHA.
        for (const mm of body.matchAll(COMMIT_CITED_RE)) {
          const sha = mm[1].slice(0, 7);
          if (!cur.commits.some(x => x.sha === sha)) cur.commits.push({ sha, branch: "", msg: "" });
        }
        cur.commits = cur.commits.slice(0, 5);
        cur.versions = uniq([...body.matchAll(VERSION_RE)].map(x => x[1])).slice(0, 4);
        cur.urls = uniq((body.match(URL_RE) || []).map(u => u.replace(/[.,;:!?]+$/, ""))).slice(0, 4);
        cur = null;
        lastText = "";
      }
    }

    return {
      push,
      /** Du plus récent au plus ancien. */
      list() { return turns.slice().reverse(); },
      get size() { return turns.length; },
    };
  }

  /**
   * 0.78.1 — « toute tâche qui tourne attachée à un musicien fait que le
   * musicien est En cours […], pas Prêt ». The log ends the turn on its
   * `result`, but the server snapshot (/api/pupitre, `lingering`) says when
   * the turn's process still runs. → {state, held}: `held` is the log state
   * kept aside while the musician is shown `live`, restored when it stops.
   */
  function reconcileBusy(cur, held, lingeringNow) {
    if (lingeringNow && (cur === "idle" || cur === "unread")) return { state: "live", held: cur };
    if (!lingeringNow && held && cur === "live") return { state: held, held: null };
    return { state: cur, held: lingeringNow && cur === "live" ? held : null };
  }

  /**
   * 0.135.0 — « a l'instant je ne vois dans pilotage sur l'application : 1 en
   * cours » / « après avoir relancé l'application je vois bien les 2 tâches en
   * cours ». A live event missed during a stream gap (sleep, hidden tab,
   * reconnect) must not freeze a card until a reload: the /api/pupitre snapshot
   * corrects it. Returns the state to adopt, or null to keep `local`.
   *  - server busy, and it saw a turn opening newer than ours: at once;
   *  - any other disagreement on busy / question / failure: from the second
   *    consecutive snapshot (`streak` = earlier snapshots that disagreed the
   *    same way), the live stream may just be a beat ahead of the snapshot;
   *  - unread vs idle (read marker) and live vs think: never.
   * Same rule in the Android app (data/LiveStateRule.kt).
   */
  function snapshotState(local, server, streak, newerTurn) {
    const busy = s => s === "live" || s === "think";
    if (!server || server === local || (busy(server) && busy(local))) return null;
    if (busy(server) && newerTurn) return server;
    const meaningful = busy(server) || busy(local) || server === "input" || local === "input" || server === "error";
    if (!meaningful) return null;
    return streak >= 1 ? server : null;
  }

  /**
   * 0.134.0 — « [projet] est toujours marqué avec "votre réponse attendue" ».
   * Is a question asked at `askedAt` still waiting for the user? No once it was
   * marked answered after it, or once a turn of the same musician opened after
   * it (the user's reply, the chef's, a pipeline resume — whoever answered, the
   * musician has moved on; a new pause brings a new, newer question).
   * Times: epoch ms or ISO strings; unknown = no evidence.
   */
  function toMs(v) {
    if (typeof v === "number") return Number.isFinite(v) ? v : NaN;
    if (typeof v === "string" && v) return Date.parse(v);
    return NaN;
  }
  function questionOpen({ askedAt, turnStartedAt, resolvedAt } = {}) {
    const asked = toMs(askedAt);
    if (!Number.isFinite(asked)) return true;
    const resolved = toMs(resolvedAt), started = toMs(turnStartedAt);
    if (Number.isFinite(resolved) && resolved >= asked) return false;
    if (Number.isFinite(started) && started > asked) return false;
    return true;
  }

  // --------------------------------------------------------------------------
  // Supervision messages (0.188.0)
  // --------------------------------------------------------------------------
  // User, 2026-11-19: « Je ne pense pas que je devrais voir ce genre de message
  // ([ALERTE n=1] ...) ». What the SERVER sends the chef (alerts, musician
  // questions, wake-ups, pause notices) is never the user's message: the thread
  // shows it as one folded « supervision » line. Recognised by the source the
  // server writes (`supervision`, `wake`) or, for older log lines, by the fixed
  // protocol prefixes the server itself writes — never a guess on free text.
  const SUPERVISION_SOURCE = "supervision";
  // One line the server writes when a musician stops on a usage limit or an
  // unavailable model (scripts/limit-signal.mjs), and when it resumes.
  const LIMIT_PAUSE_SOURCE = "limit-pause";
  // The chef starts its reply with this marker when the user must read it.
  const FOR_USER_MARK = "[POUR_UTILISATEUR]";
  const MACHINE_MARKERS = [
    [/^\[ALERTE n=\d+\]/, "alerte"],
    [/^\[NEEDS_CHEF_INPUT_FROM:\s*([^\]]+)\]/, "question"],
    [/^\[CALLBACK_WAKE[^\]]*\]/, "reveil"],
    [/^\[p-[^\]\s]+ · pause \d+\]/, "pause"],
  ];
  // Kinds whose chef reply is folded with them unless it carries news for the user.
  // 0.222.0 (user, 2026-11-26: « Je ne veux pas voir les messages de service »):
  // every kind that opens a chef turn, the musician questions and wake-ups included.
  const FOLDED_REPLY_KINDS = new Set(["alerte", "pause", "supervision", "question", "reveil"]);
  // Kinds written for information only: no chef turn ever answers them.
  const INFO_KINDS = new Set(["limite"]);
  const opensChefTurn = (kind) => !INFO_KINDS.has(kind);
  const SUPERVISION_LABELS = { alerte: "alerte", question: "question d’un musicien", reveil: "réveil", pause: "réponse à une pause", limite: "pause pour limite", supervision: "supervision" };

  /** The supervision kind and a one-line summary of a chef `user_prompt`, or
   *  null when the user typed it. */
  function machinePrompt(ev) {
    if (!ev || ev.type !== "user_prompt") return null;
    const source = typeof ev.source === "string" ? ev.source : "";
    const text = String(ev.text || "").trim().replace(/^\[REPRISE\]\s*/, "");
    if (source === LIMIT_PAUSE_SOURCE) return { kind: "limite", label: SUPERVISION_LABELS.limite, summary: oneLine(text, 300) || "" };
    if (source && source !== SUPERVISION_SOURCE && source !== "wake") return null;
    let kind = null, from = null;
    for (const [re, k] of MACHINE_MARKERS) {
      const m = re.exec(text);
      if (m) { kind = k; from = m[1] ? m[1].trim() : null; break; }
    }
    if (!kind && source === "wake") kind = "reveil";
    if (!kind && source === SUPERVISION_SOURCE) kind = "supervision";
    if (!kind) return null;
    return { kind, label: SUPERVISION_LABELS[kind], summary: supervisionSummary(text, kind, from) };
  }

  function supervisionSummary(text, kind, from) {
    const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    if (kind === "alerte") {
      const items = lines.map(l => /^\d+\.\s+(.*)$/.exec(l)).filter(Boolean).map(m => m[1]);
      return oneLine(items.join(" ; ") || lines.slice(1).join(" "), 200) || "";
    }
    const body = lines.map(l => l.replace(/^(\[[^\]]*\]\s*)+/, "")).filter(l => l && !/^Le musicien « [^»]+ » te demande une décision/.test(l));
    const head = oneLine(body[0] || "", 180) || "";
    return kind === "question" && from ? `${from} : ${head}` : head;
  }

  /** Does the chef's reply to a supervision message of `kind` belong in the
   *  user's thread? Yes for a question to the user, a reply marked for the user
   *  and a turn that launched tasks (`launched`); a reply to the user's own
   *  message (`kind` null) always. Since 0.222.0 a decision for a musician and a
   *  wake-up report are folded too, unless marked for the user. */
  function chefReplyShown(text, { kind = null, launched = false } = {}) {
    if (!kind || !FOLDED_REPLY_KINDS.has(kind)) return true;
    const t = String(text || "");
    if (questionOf(t) != null) return true;
    if (t.trimStart().startsWith(FOR_USER_MARK)) return true;
    return !!launched;
  }

  /** The reply as shown: without the « for the user » marker. */
  function stripForUserMark(text) {
    const t = String(text || "");
    return t.trimStart().startsWith(FOR_USER_MARK) ? t.trimStart().slice(FOR_USER_MARK.length).trimStart() : t;
  }

  // --------------------------------------------------------------------------
  // Service messages (0.222.0)
  // --------------------------------------------------------------------------
  // User, 2026-11-26: « Je ne veux pas voir les messages de service. Il faut ne
  // pas afficher les messages qui ne m'apportent aucune information, ou qui n'ont
  // pas besoin de moi ». The one rule the server (GET /api/conductor-chat flags
  // `service: true`), the dashboard and the app share. Nothing is deleted: a
  // service message stays in the logs and is shown on demand.
  // The process-pause notices the pipeline engine itself writes (fixed wording of
  // scripts/pipeline-engine.mjs and pipeline-run-view.mjs, never a guess on free text).
  const NO_USER_DECISION_RE = /pause de processus,? (?:transmise au chef|tranchée par le programme)[\s\S]{0,200}?aucune décision/;
  const CODE_DECISION_SOURCE = "pipeline-code-decision";

  /** True for a thread message that brings the user nothing and needs nothing of
   *  him (pure). Accepts the server shape (`machine`) and the dashboard's entries
   *  (`role: "supervision"`, callbacks): a server → chef message (a usage-limit
   *  line excepted: it tells the user why a musician stopped), and a process card
   *  saying no decision of the user is expected. A message the user typed never is. */
  function isServiceMessage(m) {
    if (!m || typeof m !== "object") return false;
    if (m.machine) return m.machine.kind !== "limite";
    if (m.role === "supervision") return m.kind !== "limite";
    const fromProcess = m.role === "callback" || (typeof m.source === "string" && m.source !== "");
    if (!fromProcess) return false;
    if (m.source === CODE_DECISION_SOURCE) return true;
    return NO_USER_DECISION_RE.test(`${m.text || ""}\n${m.summary || ""}`);
  }

  g.TurnCore = {
    isServiceMessage, NO_USER_DECISION_RE,
    isAcknowledged, isQuestionResolved, isConductorStop, isPhantomResult, resultText,
    isResultError, isTurnStart, stateAtTurnStart, stopInfo, stopWord, stopText, testInfo, reconcileBusy, snapshotState, questionOpen, questionOf, questionExcerpt, answerPrefix,
    summarizePrompt, summarizeResult, cleanPrompt, createJournal, FULL_MAX,
    machinePrompt, chefReplyShown, stripForUserMark, SUPERVISION_SOURCE, FOR_USER_MARK,
    opensChefTurn, LIMIT_PAUSE_SOURCE,
  };
})(typeof globalThis !== "undefined" ? globalThis : window);
