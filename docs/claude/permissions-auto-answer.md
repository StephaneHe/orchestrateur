# Interactive permission requests and automatic answers while the user is away

Page of the orchestrator's development notes, split out of `CLAUDE.md` (2026-11-26). Read it when touching permission-mcp/permission-store, permission rules or auto-answer.mjs. `CLAUDE.md` keeps the rules that apply to every turn and the index of these pages.

The sections below were moved verbatim from `CLAUDE.md`, in their original language and order; each heading keeps the version that introduced it.

## Demandes d'autorisation interactives (0.45.0)

Demande utilisateur : « Je n'ai pas vu de moyen d'autoriser (1 fois, pour
toujours) … En clickant dessus je dois voir un overlay avec tous les details.
Il faut donc attendre ma reponse pendant au moins 5 minutes avant de passer. »

- **Mécanisme** (vérifié sur CLI 2.1.283). `dispatch.mjs` (`runClaude`, tous
  les tours claude : musiciens, chef, slots, branches du mode double) passe :
  - `--mcp-config` (un seul serveur, `scripts/permission-mcp.mjs`) ;
  - `--permission-prompt-tool mcp__orch__approve` ;
  - `--disallowed-tools mcp__orch__approve` (le model ne voit pas l'outil ; le
    CLI l'appelle quand même).

  Le CLI appelle `approve {tool_name, input, tool_use_id}` et attend
  `{behavior:'allow', updatedInput}` ou `{behavior:'deny', message}`. Une
  attente de 5,5 min a été vérifiée ; `MCP_TOOL_TIMEOUT` est posé à
  délai + 5 min.
- **Délai** : `permissionTimeoutMin` du projet, puis de `defaults` (5 par
  défaut). `ORCH_PERM_TIMEOUT_MS` sert aux tests. Désactivable par
  `"permissionPrompts": false` (projet ou `defaults`) ou `ORCH_PERM_DISABLE=1`,
  ce qui ramène l'ancien refus immédiat.
- **Serveur** : `scripts/permission-store.mjs` (`createPermissionStore`,
  `mountPermissionRoutes`, montées aussi par la suite de tests).
  - Les demandes sont gardées en mémoire. Le MCP repose la même demande si le
    serveur redémarre (404), avec la même échéance.
  - Événements écrits dans le log du musicien : `system/permission_request`,
    `notification/permission_decision` (`allow_once | allow_always | rule |
    deny | expired`).
  - Décision et règles : `sameOriginOnly`.
  - **Serveur antérieur à 0.45.0** (route absente) : le MCP refuse aussitôt,
    comme avant, en le disant. `dispatch.mjs` peut donc être actif avant le
    redémarrage.
- **Règles « toujours »** : `permission-rules.json` (racine, non versionné ;
  jamais config.json).
  - C'est l'orchestrateur qui les applique (`ruleMatches` de
    `public/permission-core.js`), et non `.claude/settings.json`. Elles
    marchent donc aussi pour les refus de l'analyse de sécurité du CLI
    (commandes composites).
  - Une règle de préfixe `Bash(x:*)` ne couvre **jamais** une commande
    composite.
- **Supervision** : l'état reste `live`, avec l'attribut `awaitingPermission`
  (`deriveState`/`scanProject`).
  - Jamais `stalled`.
  - `fleet-status` garde `LIVE` (les `restart-when-idle*.ps1` du chef y
    lisent « occupé ») et ajoute « ATTEND AUTORISATION — ne pas tuer ».
  - `kill-stalled.mjs` sort en 3 sans rien tuer, sauf avec `--force`.
- **Interface** : `public/permissions.js` + `permissions.css`.
  - `#perm-band` : les cartes.
  - `#perm-overlay` : les détails, la portée, le motif ; le menu ⋮ donne les
    « Autorisations permanentes ».
  - Les anciennes cartes de refus gardent « ✓ Vu » et gagnent « Toujours
    autoriser à l'avenir ».
  - Android 0.9.0 : `PermissionBand.kt`.
- **Codex** : pas d'équivalent propre aujourd'hui.
  - `codex exec` n'a aucun canal d'approbation externe. Le dispatch utilise
    `--approve-for-me`, une revue automatique dans le bac à sable
    workspace-write : ce qui sort du bac à sable est refusé par codex, sans
    attente.
  - Seul `codex app-server` (marqué *experimental* dans 0.154.0) envoie des
    demandes d'approbation à un client. Le brancher remplacerait tout le
    runner codex : à reprendre quand ce protocole sera stable.
- **Limite connue** : les musiciens tournent sous le même compte Windows, et le
  token gate est coupé. Un musicien qui a déjà Bash pourrait forger une
  requête HTTP de décision : la protection est celle des clés API
  (`sameOriginOnly`), pas une barrière absolue.
- Recettes :
  - `_test_permission_prompt.mjs` (faux claude `FAKE_CLAUDE_PERM`, qui lance
    le vrai MCP) ;
  - HTTP `permission-prompt` ;
  - navigateur `permission-card`, `permission-deny` et `permission-mobile`.
- **Explication de chaque demande** (0.78.0, demande « une demande
  d'autorisation donne la commande à autiriser. Il faut aussi donner une
  explication de celle-ci ») : `PermissionCore.explain(tool, input,
  {lastText})` → `{what, said, reason, text}`. `what` est écrit **par le code
  à partir de la commande** (étape par étape, en français, déterministe, aucun
  model), `said` est la `description` de l'appel donnée par le musicien,
  `reason` la fin de son dernier message ; secrets masqués. Champ
  `explanation` de la demande : carte (`.pc-explain`), overlay
  (`.po-explain`, en tête), log `system/permission_request`, notification de
  bureau et message `[AUTORISATION EN ATTENTE]` au chef (« Explication : … »).
  `dispatch.mjs` (`permissionExplainRule`) demande aux musiciens de remplir la
  `description` de leurs appels Bash, PowerShell et Monitor dans la langue de
  discussion. **L'app Android n'affiche pas encore l'explication** (champ
  ignoré jusqu'à une mise à jour de l'app). Recettes :
  `_test_permission_prompt.mjs` §9, HTTP `permission-prompt`, navigateur
  `permission-explain`.

## Réponse automatique quand l'utilisateur est inactif (0.121.0)

Règle utilisateur (2026-10-20) : « si aucune activite de ma part depuis plus de
15 minutes, et qu'un process attend quelque chose de moi, et que je ne reponds
pas dans les 5 minutes, opus 5.5 est charge et autorise a repondre a ma place.
Un point de retours est cree si possible. Sinon il faut avancer ». Garde-fous
confirmés : « Ces gardes fous sont tres importants, garde les ».

- Module `scripts/auto-answer.mjs` ; balayage du serveur toutes les 30 s
  (`ORCH_AUTO_ANSWER_SWEEP_MS`), une attente à la fois.
- **Activité** (`logs/user-activity.json`) : un POST de `ACTIVITY_ROUTES`
  (message du composer ou de l'app, décision d'autorisation, de pause, de
  question, de lacune, geste sur la file, `/api/user-activity`) venu d'un
  navigateur ou de l'app (`activityOf`), jamais d'un script ni d'une décision
  automatique. Inconnue = depuis le démarrage du serveur.
- **Attentes** : questions `NEEDS_USER_INPUT` (musiciens, couloirs, chef),
  pauses de pipeline, demandes d'autorisation (répondues à échéance − 90 s,
  « une fois », jamais « toujours »), lacunes proposées. Pas pendant un tour.
- **Réponse** : `claude-opus-5-5` explicite, model servi vérifié, aucun repli,
  outils Read/Grep/Glob ; il suit d'abord la recommandation donnée et les
  décisions prises (CLAUDE.md, registres, synthèses, TODO, mémoire). Puis un
  tour de vérification indépendant contre les garde-fous ; c'est
  `enforceGuardrails` (code) qui décide. Plafonds : 3 par projet, 20 par
  absence. Utilisateur revenu pendant le tour ⇒ rien n'est appliqué.
- **Garde-fous obligatoires** (`data/auto-answer-guardrails.json` + code,
  `MANDATORY_GUARDRAILS`) : argent ; secret ; envoi ou signature au nom de
  l'utilisateur ; suppression sans retour ; publication d'un dépôt privé.
  Toujours actifs, indépendants de l'interrupteur, **aucune route ni bouton ne
  les modifie** ; les changer demande une nouvelle décision explicite de
  l'utilisateur. Touchés ⇒ l'option non engageante (autorisation ⇒ refus),
  sinon rien n'est envoyé et le point est soumis à l'utilisateur (carte dans le
  fil du chef).
- **Point de retour** avant d'appliquer : tag `auto-answer/<id>` (avec le
  travail non commité, `git stash create`), copie de `run.json` ou de
  `model-routing.json` ; sinon noté, et on avance. « Annuler » : état courant
  gardé dans `auto-answer-undo/<id>`, puis retour au point.
- **Traces** : `logs/auto-answers.json` ; `notification/auto_answer` dans le
  log du processus (journal, ligne du musicien), carte `musician_done` /
  `musician_question` dans le fil du chef, marque « 🤖 réponse automatique
  (Opus 5.5, utilisateur inactif) ».
- **Interface** : pill `#btn-auto` (interrupteur global), overlay
  `#auto-overlay` (délais, garde-fous en lecture seule, décisions), bandeau
  `#auto-band` au retour (« Annuler », « ✓ Vu »).
- Réglages à chaud : `auto-answer-settings.json` (racine, non versionné ;
  `enabled`, `idleMin`, `waitMin`, `maxPerProject`, `maxTotal`,
  `permissionLeadSec`, `projects`). Routes `GET /api/auto-answer`, `POST
  /api/auto-answer/settings|seen|:id/undo`, `POST /api/user-activity`.
  Redémarrage nécessaire (routes, balayage, crochet d'activité).
- Instance de test : règle coupée par défaut, délais courts permis
  (`ORCH_AUTO_ANSWER_TESTING`), faux Opus (`ORCH_AUTO_ANSWER_CHILD_ENV`,
  `FAKE_CLAUDE_AUTO_ANSWER` / `FAKE_CLAUDE_AUTO_VERIFY`).
- Recettes : `_test_auto_answer.mjs`, HTTP et navigateur `auto-answer`.
  L'app Android n'affiche pas encore l'interrupteur ni le résumé.
- **Incident du 2026-10-20 (0.123.0)** : des lacunes de 10 jours, invisibles
  hors de la page Models, rejetées pendant que l'utilisateur lisait.
  - **Présence** : le dashboard (`public/auto-answer.js`) et l'app (0.13.0)
    envoient `POST /api/user-activity {kind: "présence"}` (1/min au plus) tant
    que l'onglet est visible, focalisé et utilisé depuis moins de 10 min.
    `user-activity.json` garde `presentSince` (début de la période de
    présence) et le dernier vrai geste.
  - **Arriéré** (`classifyWaits`) : seule une attente née après
    `activatedAt` (réglages ; datée à l'activation ou au premier balayage) ET
    après le dernier retour (`presentSince`), et pour une lacune seulement si
    elle a été présentée (`POST /api/auto-answer/presented`, envoyé par la page
    Models ; délai compté depuis la présentation), est traitée. Le reste :
    `backlog` de `GET /api/auto-answer`, « 📥 Arriéré » du menu.
  - **Notification** : quoi (`decisionWhat`), sur quel élément (lien,
    `decisionTarget`), pourquoi inactif (`inactivityText`).
  - **Écarter** : `POST /api/auto-answer/dismiss {ids | handled: true,
    confirm?}` ; traitée ou obsolète (`decisionPhase`, `targetOpen`) ⇒ hors de
    la vue, gardée (`history`) ; en attente ⇒ 409 sans `confirm`.
  - **Zone compacte** `#notif-dock` (`public/notif-dock.js`) : bandeaux des
    autorisations et des réponses automatiques, hauteur bornée, défilement
    interne, jamais par-dessus la page, repli mémorisé (`notif.collapsed`),
    « Tout réduire ». **Tout nouveau bandeau de demandes va dans `.nd-body`
    et publie `data-nd-count`.**
  - Garde-fous du menu : une ligne repliée « 🔒 5 garde-fous actifs »
    (affichage seul).
  - Recettes : `_test_auto_answer.mjs` §9, HTTP `auto-answer-presence`,
    navigateur `notif-dock` et `auto-answer-dismiss`.
- **Limite de pipeline** (0.126.0, décision « applique la recommandation »,
  synthèse KG décision 6) : la limite reste une pause (décision 14 des
  Pipelines tenue, le moteur ne la franchit jamais seul). En absence, Opus peut
  y répondre (`LIMIT_PAUSES` = limites de budget `items`, `review`,
  `duration`, `item_tests`, `items_blocked` ; `green` / `criteria` restent à la
  règle des choix intelligents, extension à décider par l'utilisateur) :
  **une fois par exécution**
  (`limitAnswered` sur le registre ; ensuite arriéré `limite-deja-repondue`),
  **tag git obligatoire** (sinon `submitted`), réponse suffixée « 🤖 auto »
  (`LIMIT_MARK`), seulement les options du menu de la cause **sans** effet
  `abandon` ni `model` (`limitOptions` ; menu vide ⇒ `limite-sans-choix`).
  Recette : `_test_auto_answer.mjs` §10.
