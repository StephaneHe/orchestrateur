# Dispatch: providers, models, sessions, context, language, code principles, new projects

Page of the orchestrator's development notes, split out of `CLAUDE.md` (2026-11-26). Read it when touching dispatch.mjs options, provider/model choice, sessions, language rule, injected rules or new-project.mjs. `CLAUDE.md` keeps the rules that apply to every turn and the index of these pages.

The sections below were moved verbatim from `CLAUDE.md`, in their original language and order; each heading keeps the version that introduced it.

## Provider et model d'un dispatch (`dispatch.mjs`)

- `--provider claude|codex` et `--model <id>` choisissent le provider et le
  model pour un seul dispatch, sans écrire `config.json`. Un chef n'écrit
  jamais ce fichier.
- **codex, hors failover** (0.25.1) : le model est choisi dans cet ordre :
  1. `--model` ;
  2. `codexModel` du projet ;
  3. `defaults.codexModel` ;
  4. sinon, aucun `--model` n'est passé et codex applique son propre
     `~/.codex/config.toml` (`CODEX_HOME` respecté).

  Le `'gpt-4o'` codé en dur a disparu. Models vus dans le models_cache de
  codex : `gpt-6-astra`, `gpt-reserve`, `gpt-5.6-sol`, `gpt-5.6-terra`,
  `gpt-5.6-luna`, `gpt-5.5`.
- **Leg de failover codex** (limite Claude) : inchangé. C'est le `codexModel`
  configuré, sinon `FAILOVER_CODEX_MODEL`. Le `--model` d'un dispatch Claude
  qui bascule n'atteint jamais codex.
- **Refus avant toute écriture (exit 64)** : un model Claude
  (`claude|opus|sonnet|haiku|fable…`) avec `--provider codex`, et un model
  OpenAI (`gpt|o<n>|codex…`) sans lui.
- **Traçabilité** : le `system/init` et le `result` codex du log portent
  `model`, c'est-à-dire le model passé, ou celui que désigne `config.toml`
  quand on laisse codex choisir. Le `system/init` porte en plus `modelSource`
  (`flag|project|defaults|codex-config|failover`).
- **Model explicite = aucun fallback** (0.26.0, règle utilisateur : « si un
  modèle est précisément demandé, aucun fallback n'est toléré »). Un model est
  explicite dès qu'il arrive par `--model`, y compris via la file, le pool ou
  l'API, qui repassent `--model` tel quel. Le tour tourne alors sur ce model
  et seulement lui :
  - pas de failover NVIDIA, pas de repli codex, pas de défaut projet ou flotte ;
  - vérification du model réellement servi :
    - claude : `system/init.model`, puis chaque `assistant.message.model`
      (`<synthetic>` exclu). Pas `modelUsage`, qui est cumulé sur la session
      et inclut des appels annexes. Un écart arrête le tour dès l'`init`,
      avant tout travail. Un message d'un **sous-agent** (outil Agent,
      `parent_tool_use_id` renseigné) n'est jamais jugé : il tourne sur le
      model de l'agent (0.182.0, faux arrêts du 2026-11-15).
    - codex : la rollout `~/.codex/sessions/…-<thread_id>.jsonl`, relue après
      le tour. Si elle est introuvable, `system/model_unverified` est
      journalisé sans faire échouer le tour.
  - Si le model est indisponible (limite, substitution, CLI mort sans
    result), le tour échoue : `system/fallback_refused` suivi d'un `result`
    `is_error`, `subtype: error_model_unavailable`, cause
    « model demandé X indisponible : … — aucun fallback (règle utilisateur) ».
    Ce result n'est **pas** synthétique : le chef reçoit le ✕ et son réveil.
  - Le drapeau de limite de flotte est tout de même posé : les dispatches
    sans model explicite continuent de basculer.
  - Le serveur trace `[fallback-refusé]` et ne draine pas la file
    immédiatement derrière ; le balayage de secours s'en charge, jamais sous
    limite.

  Sans `--model`, rien ne change. Recette de bout en bout, isolée par
  `DISPATCH_ROOT_FOR_TESTS` (le drapeau de limite est à l'échelle de la
  flotte) : `node scripts/_test_explicit_model.mjs`.
- **`--new-session`** (0.27.0) démarre le tour **sans `--resume`**.
  L'ancienne session n'est pas effacée : `logs/<p>.session` est renommé en
  `.session.bak-<horodatage ISO>`, puis le `session_id` du nouveau tour
  devient le courant. Usages : études indépendantes par des models
  différents sur un même musicien, ou repartir d'un contexte court quand une
  session est devenue trop longue.
  - L'archivage a lieu **après** la décision de file : une demande mise en
    file n'archive rien. Le flag voyage avec l'entrée (`newSession`), le
    drain le repasse en `--new-session`, et `queue.mjs` affiche « SESSION
    NEUVE ».
  - API : `POST /api/dispatch {…, newSession: true}`.
  - Claude uniquement : avec `--provider codex`, le flag est ignoré et le dit,
    pour ne pas faire repartir à zéro le tour claude suivant.
  - Traçabilité : le `user_prompt` porte `newSession: true` et
    `archivedSession`.
- **Web et lecture pour tous les projets** (0.28.0). Règle utilisateur :
  « tous les projets doivent avoir droit au web et à la lecture ».
  - `defaults.allowedTools` vaut
    `Read,Edit,Write,Bash,WebFetch,WebSearch,Grep,Glob`. Les replis codés en
    dur (`dispatch.mjs`, `FALLBACK_TOOLS` de `server.js`, `new-project.mjs`)
    ont la même liste.
  - Chaque override `tools` a été complété, sans jamais rien retirer : aucun
    projet n'a moins que le défaut.
  - `new-project.mjs` fait hériter le défaut ; `--tools` ne sert qu'à ajouter
    (par exemple `Agent`), et `--web` est obsolète, accepté sans effet.
  - Pas d'autre outil de lecture : `Read` couvre fichiers, images, PDF et
    notebooks, `Grep`/`Glob` la recherche. L'ancien `LS` n'existe plus.
  - Vérifier : `node scripts/_test_tools_resolution.mjs` évalue la vraie
    résolution de `dispatch.mjs` et de `server.js` sur le vrai `config.json`.
- **Web pour codex** (codex-cli 0.154.0) : `codex exec` n'a pas de `--search`
  (drapeau de la TUI uniquement). C'est la clé `web_search`
  (`disabled|cached|indexed|live`) qui l'active. `dispatch.mjs` passe
  `-c web_search=live` quand les `tools` du projet accordent le web, et ne
  passe rien sinon.
  - C'est un outil côté serveur OpenAI : aucune clé transmise, pas bloqué par
    le bac à sable.
  - Vérifier : `system/init.webSearch` dans le log du musicien, puis des
    `tool_use` nommés `web_search` pendant le tour.

## Codex run in the user's session when session 0 fails (interim, 2026-12-17)

User request: « Utilises codex sur ma session pour passer les tests en attendant. » The codex
Windows sandbox fails in session 0 (`timed out after 15000ms connecting runner pipe-in`) and works
in the user's interactive session. `scripts/codex-session.mjs`:

- Before each codex turn `dispatch.mjs` probes `codex sandbox cmd /c ver` here (`codexSpawnSpec`).
  Healthy: codex is spawned directly, as before. Down: the script stands in for codex (same stdin,
  stdout, stderr, exit code) and journals `system/codex_user_session`. A down probe adds ~15 s.
- The stand-in registers a throw-away scheduled task (`orchestrateur-codex-bridge-*`,
  InteractiveToken, limited rights, `conhost --headless`), deleted as soon as it runs. I/O goes
  through `logs/codex-bridge/<id>/`, removed afterwards. The environment travels in `job.json`,
  deleted on read; the task command line holds no secret; `ANTHROPIC_API_KEY` never travels.
- A stopped or killed turn stops codex in the user's session too.
- Limits: the user must be logged on (locked screen or disconnected session accepted), else
  `CODEX_NO_USER_SESSION`; `CODEX_BRIDGE_NO_START` / `CODEX_BRIDGE_LOST` otherwise. Never another
  model. An explicit `CODEX_BIN` or a `.cmd` shim is always run directly. Tool-less one-shot calls
  (classification) are not bridged. The health probe still reports the session-0 outage.
- Test: `scripts/_test_codex_session_bridge.mjs` (doubles only).

## Principe d'immuabilité dans les tours qui écrivent du code (0.164.0)

Demande utilisateur (2026-11-03) : « Il faut suivre ceci: Always Prefer Immutability
— écrire des fonctions pures, sans modifier les entrées (dataclasses figées,
tuples). Si ca a du sens evidemment ».

- **Source unique** : `data/code-principles.md` (règle, puis section `## review`),
  lue par `scripts/code-principles.mjs`. Aucune copie dans un prompt.
- **Injection** (`dispatch.mjs`, `CODE_PRINCIPLES`), tous fournisseurs : tours
  ordinaires des musiciens et étapes de `CODE_WRITING_STEPS`. Double model d'action :
  posé par le parent, donc les deux branches et la relecture l'ont une fois ; double
  model de jugement : jamais. Jamais le chef ni ses slots.
- **Revue** : `reviewCriterion()` dans le prompt de l'étape `revue`, sur le diff seul.
- **Toute nouvelle étape qui écrit du code** va dans `CODE_WRITING_STEPS` (le groupe
  `code` du catalogue est vérifié par le test).
- Recette : `_test_code_principles.mjs`.

## Contexte calibré par requête (0.99.0)

Demande utilisateur (TODO t-182fa2, précisée le 2026-10-14) : le contexte de
chaque requête doit contenir ce dont le model a besoin, « mais pas
fiorcement l'historique […] de tous les developpements differents. Sauf
peut-etre si ces developpements font parti de la meme tache initiale ».
Module `scripts/context-policy.mjs`.

- **Tour ordinaire d'un musicien** (`dispatch.mjs`, `sessionDecision`) : la
  session (`--resume`) n'est reprise que pour la **même tâche** :
  - réponse à sa question (état `input`) ou réponse du chef (`[CHEF_ANSWER]`,
    `awaitingChef`) ;
  - tâche marquée `"meme_tache": true` par l'étape Découper du Routage
    (`--meme-tache`, exclusif avec `session_neuve`) ;
  - dialogue direct de l'utilisateur (pas de `--source`) ;
  - `--resume-session` (forçage).

  Toute autre demande (nouvelle tâche du chef, file…) part en **session
  neuve** : l'ancienne est archivée en `.session.bak-<horodatage>`, jamais
  effacée. Hors champ : le chef, les slots, les étapes, le mode double, codex
  (pour la taille et l'inactivité, voir « Sessions neuves » ci-dessous, 0.249.0).
- **Session trop longue** : si la dernière requête dépassait
  `ORCH_CONTEXT_MAX_TOKENS` (150 000, `usage` du dernier `assistant`), même
  pour la même tâche, le tour part en session neuve avec le contexte de la
  tâche régénéré depuis le log (`taskBrief` : les trois derniers échanges,
  coupes annoncées), envoyé au model mais pas affiché dans le fil.
- Trace : `user_prompt.context {resume, reason, regenerated?}`.
- **Pipelines** : `stepSessionGroup` (une session par item pour 4a/4b/4c, par
  groupe relu pour la Revue, la sienne pour Livrer) ; `stepRules` (les étapes
  du Développement et de la Discussion ne reçoivent que les consignes utiles,
  les autres pipelines les gardent toutes).
- La file transporte `sameTask` / `resumeSession`. Le Routage du chef était
  déjà calibré (0.93.0) et n'est pas touché.
- Recette : `_test_context_calibration.mjs`.

## Sessions neuves au lieu de sessions interminables (0.249.0)

Demande utilisateur (2026-12-03) : « Oui » à « des sessions neuves au lieu de sessions
interminables, pour toute la flotte et pour la session du chef », sans rien perdre.
Module `scripts/context-policy.mjs` (décision), `scripts/session-handoff.mjs` (paquet de
reprise), `scripts/chef-state.mjs` (restauration du chef).

- **Seuils** (défauts) : une continuation repart à neuf si sa taille dépasse 150 000 tokens
  (`maxTokens`), ou si elle fait au moins 80 000 tokens (`idleMinTokens`) et que son dernier
  appel modèle principal date de plus de 3 600 s (`maxIdleSeconds` : cache expiré). Horodatage
  absent, invalide ou futur : âge inconnu, pas de rotation par l'âge. `--new-session` l'emporte
  toujours ; `--resume-session` dispense de la règle d'inactivité (exception tracée), pas du
  plafond. Si les deux sont dépassés, la taille est le motif.
- **Périmètre** : musiciens et couloirs, étapes de pipeline (session du groupe), chef et ses
  slots (le chef est une conversation continue : seuls taille et âge le renouvellent). Hors
  champ : renvois au chef (leur session), branches doubles, codex.
- **Chef principal** (sans slot ou slot 1) renouvelé : bloc de restauration de l'état courant
  (questions ouvertes, dont celles sorties de la fenêtre du journal sans preuve de réponse —
  gardées dans `aged` du suivi, au plus 30, jamais une question classée répondue —, promesses,
  exécutions, files, `ETAT_COURANT.md` octet pour octet) plus une section « Derniers échanges ».
  Un slot secondaire reçoit seulement le résumé de sa propre conversation.
- **Paquet de reprise** : avant d'archiver la session (`.session.bak-<horodatage>`), le résumé
  est écrit atomiquement dans `<session>.handoff.json`. Tant qu'aucun tour n'a réussi avec lui,
  chaque tour le réinjecte (même s'il existe déjà un nouvel identifiant de session), sans
  l'écraser ; seul un tour réussi l'acquitte (`delivered: true`). Paquet impossible à écrire :
  renouvellement différé (session reprise, `deferred` dans la trace). Archivage impossible :
  tour annulé, code 66, CLI non lancé.
- **Réglages sans redémarrage** : `session-policy.json` à la racine (local, ignoré par git),
  relu à chaque lancement. `node scripts/context-policy.mjs settings` (valeurs effectives et
  origine : défaut, fichier, `ORCH_CONTEXT_MAX_TOKENS`) ; `… settings set <clé> <valeur>`
  (`enabled`, `maxIdleSeconds` ≥ 60, `idleMinTokens` ≥ 1000, `maxTokens` ≥ 1000 ; une valeur
  invalide est refusée, code 65, rien n'est écrit). `ORCH_CONTEXT_MAX_TOKENS` reste prioritaire
  sur le plafond. Fichier absent ou endommagé : défauts, avec la trace. `enabled: false` : les
  règles antérieures (pas de règle d'inactivité, chef hors seuils, plafond des musiciens gardé).
- **Trace** `user_prompt.context` : `resume`, `reason`, `cause` (`size` | `idle`), `exception`,
  `contextTokens`, `lastCallAt`, `idleSeconds`, `thresholds`, `thresholdsOrigin`,
  `settingsFile`, `settingsProblem`, `handoff` ; `restore` pour le chef.
- **Bilan à une semaine** : `node scripts/session-usage-report.mjs --activation <ISO de la mise
  en prod> [--logs <dir>] [--now <ISO>] [--out rapport.json]` — lecture seule des journaux, deux
  fenêtres UTC de 7 jours disjointes (avant / après), par projet, chef à part (avec ses slots),
  flotte ; reprises / neuves / inconnues, motifs, tokens, contexte du premier appel, coût estimé
  (grille datée, jamais `total_cost_usd`), tours en double comptés une fois, modèle inconnu non
  chiffré, fenêtre incomplète « provisoire ». À relancer à J+7 de la mise en prod.
- Recettes : `_test_session_thresholds.mjs`, `_test_session_restart_paths.mjs`,
  `_test_chef_session_restart.mjs`, `_test_session_handoff.mjs`, `_test_session_settings.mjs`,
  `_test_session_usage_report.mjs`.

## Projet prêt à tourner dès sa création (0.30.0)

Règle utilisateur : « les autorisations auraient dû être données à la
création ». Sans confiance du workspace, `claude -p` **ignore** toutes les
règles `permissions.allow` du `.claude/settings.json` du projet (« this
workspace has not been trusted »). Une autorisation accordée depuis le
dashboard ne servait alors à rien.

- `new-project.mjs` écrit `.claude/settings.json` (outils du projet +
  `PowerShell`) et pose `hasTrustDialogAccepted: true` dans `~/.claude.json`
  pour la clé `I:/Dev/X` (la forme lue par le CLI) et sa forme antislash si
  elle existe.
- `~/.claude.json` est partagé par tous les claude en cours : on ne l'écrit
  qu'à travers `scripts/workspace-trust.mjs` (sauvegarde `.orchestrateur-bak`,
  temp + rename, relecture de contrôle, seule l'entrée du projet change).
  Pour supprimer un projet : `forgetWorkspace()`.
- Rétroactif / contrôle : `node scripts/trust-projects.mjs [--dry-run]`.
- `add-tool` (server) pose aussi la confiance.
- Recette : `node scripts/_test_workspace_trust.mjs` (faux `~/.claude.json`,
  `ORCH_CLAUDE_JSON`).
- **En service dans les pipelines dès la création** (0.109.0, règle « Tout
  nouveau musicien est sensé en être ») : `new-project.mjs` appelle
  `serviceNewProject` (`pipeline-onboard.mjs`). Dossier neuf : `git init` +
  `.gitignore` ; sans commande de test déclarée ni autre pile : suite Node
  minimale (`package.json` `"test": "node --test"`, `tests/smoke.test.mjs`) ;
  commit de ce que la création a écrit, et seulement cela ; suite lancée,
  verte exigée ; `pipeline.json` commité ; `enforcement.projects`. Impossible
  (dossier existant sans git, autre pile sans test, suite rouge, arbre sale,
  tour en cours) ⇒ « ⚠ HORS SERVICE » + raison, **code 67**, jamais en
  silence. Relance idempotente ; le chef reste au Routage. Recette :
  `_test_new_project_service.mjs`.

## Langue de discussion (0.51.0)

Demande utilisateur : « La langue de la discussion doit pouvoir etre fixee et
tu dois t'y tenir. Seul le code et les documents qui s'y attachent doivent etre
en anglais » — y compris pour les musiciens, « si la langue choisie n'est pas un
probleme pour le model utilise ».

- **Réglage** : `language-settings.json`, non versionné, écrit par le serveur
  seulement.
  - Contenu : `default`, `projects` (exceptions), `models` (overrides),
    `reformulateModel` et `check`.
  - Module : `scripts/language.mjs`.
  - Routes : `/api/language`, `/api/language/project/:name`,
    `/api/model-languages` et `POST /api/model-languages/test`, toutes en
    `sameOriginOnly` pour les écritures.
  - Interface : panneau ⚙ (`public/langue.js`), page Models (« 🌐 Langues des
    models ») et app Android (Réglages).
- **Injection** (`dispatch.mjs`) : `languageRule(target, working)` est ajoutée
  à la fin de CHAQUE prompt, chef compris.
  - `working` vaut `en` quand le model ne maîtrise pas la cible
    (`reliableLanguages` : override, puis règle de `data/model-languages.json`,
    puis anglais par défaut).
  - Traçabilité : `user_prompt.lang`.
- **Portier** (`gateFinalText`) : il agit sur les tours destinés à
  l'utilisateur, c'est-à-dire ni les branches du mode double ni les tours
  d'étape.
  - Claude : la ligne `result` est retenue jusqu'à la fin du flux
    (`releaseHeldResult`).
  - codex : `finishCodex` est asynchrone, et le portier passe avant le result.
  - Moteur : le résultat final passe par le portier ; les messages de
    l'orchestrateur passent par `localize`.
  - En cas d'écart : `system/language_mismatch` et un message assistant
    synthétique `lang` (avec `original`), puis le result reformulé
    (`result.lang`).
- **Détection** (`detectLanguage`) : part des mots-outils sur la prose, après
  avoir retiré le code, les chemins, les URL et les identifiants.
  - Moins de 12 mots, ou un écart insuffisant : `unknown`, pas de jugement.
  - Reformulation : `oneShotClaude` (CLI, cwd temporaire, aucun outil, aucune
    clé).
- **Lecture** : le fil du chef (`app.js` en direct, `/api/conductor-chat`
  après redémarrage) et le journal (`turn-core.js`, `activite.js`) affichent
  le badge « ⚠ langue » et « voir l'original ».
- Fake claude : `FAKE_CLAUDE_DUMP_PROMPT`, `FAKE_CLAUDE_REPLY`,
  `FAKE_CLAUDE_TRANSLATION` et `FAKE_PIPE_LANG=en`.
- Recettes :
  - `_test_language.mjs` (48 contrôles, vrai dispatch) ;
  - HTTP `language-settings` ;
  - navigateur `lang-settings`, `lang-badge` et `models-langs`.
- **Nouveaux fichiers de code : commentaires en anglais.** Un fichier existant
  garde sa langue tant que l'utilisateur n'a pas décidé (liste fournie le
  2026-10-09).
