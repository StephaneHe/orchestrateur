# Turns, logs, queue, questions, callbacks, Claude limit

Page of the orchestrator's development notes, split out of `CLAUDE.md` (2026-11-26). Read it when touching dispatch.mjs turn lifecycle, logs, the per-musician queue, questions or callbacks. `CLAUDE.md` keeps the rules that apply to every turn and the index of these pages.

The sections below were moved verbatim from `CLAUDE.md`, in their original language and order; each heading keeps the version that introduced it.

## Toutes les logs : identifiant de tour, stderr, un tour à la fois (0.67.0)

Demande utilisateur : « Je veux qu'il y ai toutes les logs » (entrées « Demande
non visible » du journal d'activité).

- **`orch_turn`** : `dispatch.mjs` (`TURN_ID`, `tagTurnLines`, `musicianLog`)
  pose le même identifiant sur chaque ligne d'un tour. Le moteur de pipeline et
  `dual-run.mjs` le lisent dans `process.env.ORCH_TURN_ID`. La relecture du
  mode double hérite de celui du parent. Tout autre dispatch, y compris lancé
  depuis l'outil Bash d'un tour, a le sien.
- **Journal** (`turn-core.js`, `createJournal`) : il route chaque ligne vers
  son tour (`byId`). Pour les anciens logs : `adopt()` (demande sourcée en
  attente, sinon suite du tour précédent), et continuation après
  `failover` / `task_notification`. Le serveur charge ce fichier au démarrage :
  redémarrage nécessaire.
- **stderr** : `stderrSink` le transforme en `system/stderr {origin, text}`,
  pour claude comme pour codex. Plus jamais d'octets bruts dans le JSONL.
- **Verrou de tour** `logs/<p>.turnlock` (création exclusive, libéré à la
  sortie, repris si le PID est mort) :
  - un seul tour par musicien, le chef excepté (pool) ;
  - un dispatch qui le trouve tenu attend, ou se met en file avec
    `--queue-if-busy` ;
  - `ORCH_TURN_LOCK_WAIT_MS` (4 h par défaut, puis départ avec un
    avertissement) et `ORCH_TURN_LOCK_POLL_MS`.
- Recette : `_test_turn_logs.mjs`.

## Limite Claude enregistrée : vérifiée avant de bloquer (0.177.0)

Incident (2026-11-12) : « Tu etais bloque a cause de
I:\orchestrateur\logs\claude-limited.until, alors que j'avais reinitialise le
quota. Tu refusais mes messages en les laissant en queue. Trouves un moyen pour
que ca n'arrive plus ».

- `scripts/claude-limit.mjs`, **seul module** qui lit, lève et vérifie le
  marqueur (`readLimit`, `clearLimit`, `verifyLimit`, `detectClaudeLimit`).
  Avant que le marqueur refuse, mette en file ou fasse basculer quoi que ce soit,
  UN appel minimal (`[LIMIT_PROBE]`, `--max-turns 1`) vérifie le compte, au plus
  une fois par 5 min pour toute la machine (`ORCH_CLAUDE_PROBE_MS`, état
  `logs/claude-limit.json` + verrou). Quota disponible ⇒ levé ; message de limite
  ⇒ gardé ; réponse douteuse ⇒ gardé (jamais levé sur un doute).
- Appelants : `dispatch.mjs` (au départ du tour, avec le model du tour) ; le
  balayage du serveur (`sweepClaudeLimit`, 30 s, `ORCH_CLAUDE_LIMIT_SWEEP_MS`,
  seulement si quelque chose attend : file du chef, réveil, file d'un musicien).
  Tout tour Claude réussi lève aussi le marqueur.
- Levée, d'où qu'elle vienne (vérification, tour réussi, bouton) : le serveur
  relance aussitôt file du chef, réveil, files des musiciens libres
  (`onClaudeLimitLifted`) ; les exécutions retenues sur une limite repartent
  (`infra-retry.mjs`, `lastLiftAt`). Journal `logs/claude-limit.ndjson`.
- « ✓ Quota rétabli » : bandeau système du dashboard (`salle.js`) et de l'app
  (1.9.0), `POST /api/claude-limit/clear` (`sameOriginOnly`), `GET
  /api/claude-limit`, `/api/pupitre.claudeLimit`. Redémarrage nécessaire
  (balayage, routes) ; `dispatch.mjs` est actif tout de suite.
- Recettes : `_test_claude_limit_lift.mjs`, `_test_explicit_model.mjs`, HTTP
  `claude-limit`.

## Fin de tour, file par musicien, results fantômes (0.24.1)

- **Un tour `claude -p` s'arrête à son `result`, et ses tâches d'arrière-plan
  meurent avec lui** (`system/task_notification` status `stopped`).
  `dispatch.mjs` ajoute donc à tout prompt de musicien (pas au chef) une
  « RÈGLE DE FIN DE TOUR » : ne jamais finir un tour en comptant sur un process
  d'arrière-plan. Il faut soit l'exécuter en avant-plan, soit le lancer
  réellement détaché (`Win32_Process Create`) avec un `notify.mjs` vers le chef
  à la fin. La consigne va dans le prompt envoyé à claude, pas dans
  `promptForLog` : le fil ne l'affiche pas.
- **Result fantôme.** Au `--resume` suivant, le CLI rejoue la notification de
  la tâche tuée sous forme d'un mini-tour vide, au milieu du nouveau tour :
  `result` avec `num_turns: 0`, `duration_api_ms: 0`, `stop_reason: null` et le
  même coût. `isPhantomResult()` (`scripts/fleet-status-core.mjs`) le reconnaît
  partout où un result est interprété :
  - le pump (aucun réveil, aucune notification, aucun drain, le ticket du chef
    n'est pas clos, et l'attente `--callback` du tour n'est pas consommée) ;
  - `scanProjectState`, `fleet-status` et `/api/pupitre` ;
  - `/api/conductor-chat` et `/api/project/:name/events` ;
  - le relais `NEEDS_CHEF_INPUT` ;
  - le client.

  Chaque fantôme ignoré est journalisé dans `logs/server-debug.log`
  (`[result-fantôme]`).
- **File par musicien.** Le drain part au `result`, mais attend que le
  processus du tour qui finit soit mort avant de lancer la tête avec
  `--no-queue-if-busy`. Sans cette attente, le fils voyait encore le PID et se
  re-postait en fin de file, sans fin. Le drain a lieu aussi quand le tour
  finit en `input` : la question reste affichée. Un balayage toutes les 30 s
  draine une file non vide devant un musicien libre, sans processus, depuis
  au moins 60 s (après un redémarrage, un result manqué…), jamais sous limite
  Claude. Il est journalisé `[queue-sweep]`. La file se gère avec
  `scripts/queue.mjs`, jamais en éditant `logs/queue/*.json`.
- **Tâche de file jamais perdue au lancement** (0.144.0, défaut vu en prod :
  deux tâches refusées « modifications non commitées » pendant la pause d'une
  exécution, disparues de la file). `scripts/queue-requeue.mjs` : une nouvelle
  exécution lancée par la file (ou `--queue-if-busy`) dans une copie qu'une
  exécution en pause a laissée non propre revient **en tête** de file
  (`heldBy {kind: 'paused-run', run}`), avant toute écriture dans le journal
  (sauf `notification/queue_entry_held`) et avant le classement ; le serveur
  ne lance pas une tête retenue tant que l'exécution est en pause (fin ou
  `close-run.mjs` = libérée). Copie non propre sans exécution en pause :
  `dirty`, durable, alerte `queue` de chefAlerts ; aucun couloir libre :
  `capacity`. Nouvel essai sur un result ou après le délai
  (`ORCH_QUEUE_HELD_RETRY_MS`). Une réponse à la pause n'est jamais retenue.
  Redémarrage nécessaire (route, drain, alertes) ; `dispatch.mjs` est actif
  tout de suite. Recette : `_test_queue_requeue.mjs`.
  **Retenue `dirty` libérée dès que la copie est propre** (0.235.1, défaut vu
  par le chef le 2026-11-30 : tâche de courrier retenue pour
  `gmail-ro.prototype.mjs`, fichier supprimé, musicien libre, tâche jamais
  repartie). Chaque drain et chaque balayage (30 s) relit la copie du couloir
  de la retenue (`heldVerdict` de `server.js` → `heldBlocks({dirtyNow})`,
  `treeDirt` de `queue-requeue.mjs`, `git status` au plus toutes les 15 s par
  dossier, fichiers locaux à la machine exclus) : propre ⇒ libérée, et le
  balayage la draine aussitôt, sans nouvelle période d'attente. git sans
  réponse ⇒ jamais « propre », la règle du délai reste. `dispatch.mjs` note le
  couloir de la retenue. Recette : `_test_queue_dirty_release.mjs`.
  **`TODO_LIST.md` n'est jamais une saleté** (0.247.5, vu sur agent-local et
  jellyfin le 2026-12-02) : le fichier de notes du musicien, tenu à jour à chaque
  tour (règle de flotte), exclu comme les fichiers locaux — `isFleetNotes` de
  `pipeline-engine.mjs`, racine seulement (`docs/TODO_LIST.md` compte).
  S'applique à `treeDirt` et à `uncommittedFiles` : la retenue `dirty`, le refus
  de démarrage `needs.clean`, le blocage d'une exécution en pause
  (`dispatch.mjs`, `verify-job.mjs`) et la liste « pending » de `rebaseOnResume`
  ne le voient plus. Recette : `_test_todo_list_not_dirt.mjs`.
  **Copie propre comprise, réponses de pause prioritaires** (0.148.0, défaut
  vu en prod sur [projet] : pause de processus avec le dernier item commité,
  copie propre, tête de file lancée par-dessus, réponse du chef mise en fin de
  file) : une exécution en pause retient la file de son couloir même copie
  propre ; une réponse à une pause mise en file (`pauseReply` : relais du chef,
  `--pipeline-resume`, mot du menu) passe après les réponses déjà en attente,
  avant une tête retenue et les tâches ordinaires (`queueInsertIndex`). Jamais
  pour une tâche ordinaire ni une réponse du chef à une question ordinaire.
  Redémarrage nécessaire (file du serveur). Recette : `_test_queue_requeue.mjs` §7.
  **Copie principale en vérification** (0.232.0, point 9 de la série du chef, défaut du
  29/11 : la suite 4de969 lancée par la file pendant la vérification détachée de la 0.226.0,
  vérification périmée ; puis le renommage « video » et p-45b163 entre deux livraisons) :
  une tâche de la file (ou `--queue-if-busy`) ne prend jamais la copie principale tant
  qu'une vérification détachée (`verify-job.mjs`, en file, en attente du verrou ou en
  cours, lanceur vivant) l'utilise, ni pendant `DELIVERY_WAKE_GRACE_MS` (2 min) après une
  livraison commitée (le réveil du musicien passe d'abord). `holdsMainCopy` /
  `verifyBlocker` de `queue-requeue.mjs` décident ; `dispatch.mjs` (`loadVerifyHold`)
  retire le couloir 0 des candidats : un couloir libre (worktree) prend la tâche, sinon
  elle revient en file, retenue `verifying` avec la vérification nommée (`heldBy.job`),
  libérée à la fin de la vérification seulement (jamais sur un simple result). Jamais
  retenus : réponse à une pause, `[CHEF_ANSWER]`, avis de fin (`--pending-notices-only`),
  vérification d'un couloir. Le panneau de la file affiche « ⏸ retenue : vérification
  v-… » et la raison dans le détail. Redémarrage nécessaire (drain). Recette :
  `_test_queue_verify_hold.mjs`.
- **Détail d'une entrée de file** (0.80.0, demande « Les éléments de la file
  d'attente doivent être clickable pour voir leurs détails ») : dans le volet
  d'un musicien, chaque `.dq-item` (clic, Entrée, Espace) ouvre
  `#queue-overlay`, en lecture seule, avec l'entrée complète (`text` intégral
  de `GET /api/queue/:projet`, champs, position suivie en direct). Fermeture
  par ✕, Échap (capture : le volet reste ouvert), clic hors zone. L'édition et
  le glisser-déposer s'ajouteront par `Salle.registerQueueAction({id, label,
  when?, run(entry, {project, close, reload})})`. Recettes : HTTP
  `queue-detail`, navigateur `queue-item-detail`.
- **Glisser-déposer de la file** (0.86.0, demande « il faut pouvoir drag &
  drop les éléments de la file d'attente, et que celà ai un impacte sur
  l'ordre de traitement ») : souris sur la ligne (seuil 6 px), doigt sur la
  poignée `.dq-grip` (44 px sur mobile), Alt+↑/↓. `POST
  /api/queue/:projet/order {ids}` (`sameOriginOnly`) réordonne la file en
  **mémoire** puis réécrit le fichier : le drain lance la tête, donc l'ordre
  déposé **est** l'ordre d'exécution. Concurrence (`reorderQueue` de
  `scripts/queue-order.mjs`) : un élément parti est ignoré (`missing`), un
  arrivé reste après (`appended`), sans perte ni doublon. Délais du balayage
  réglables pour les tests seulement (`ORCH_QUEUE_SWEEP_MS`,
  `ORCH_QUEUE_STALL_MS`). Recettes : `_test_queue_order.mjs` (instance
  privée : les tours partent dans l'ordre déposé ; suite en série), HTTP
  `queue-order`, navigateur `queue-drag`.
- **Modifier une entrée en attente** (0.89.0, même demande, « tant qu'ils ne
  sont pas traités ils sont éditables ») : « Modifier la demande… » dans le
  détail (Enregistrer / Ctrl+Entrée, Annuler / Échap). `POST
  /api/queue/:projet/:id {text}` (`sameOriginOnly`, `editQueueEntry` de
  `scripts/queue-order.mjs`) remplace le **texte seul** dans la file en
  mémoire puis réécrit le fichier ; c'est ce texte qui est lancé. Le drain
  retire la tête de façon synchrone : une entrée partie ou retirée donne
  **409** (`alreadyStarted`), l'interface la montre non modifiable et garde le
  texte saisi. Recettes : `_test_queue_edit.mjs` (instance privée, suite en
  série), HTTP `queue-edit`, navigateur `queue-edit`.

## Questions acquittées sans relancer le musicien (0.25.0)

L'état `input` (question `NEEDS_USER_INPUT` du dernier tour) ne s'efface
normalement qu'au tour suivant du musicien. Quand l'utilisateur répond via le
chef, ou que la question devient sans objet, on l'**acquitte** sans rien
relancer :

- `POST /api/question/:project/resolve {note?, by?}` (token-gated) ajoute au
  log du musicien un événement `notification/question_resolved` (question,
  note, auteur, horodatage). La route renvoie 409 si aucune question n'est
  ouverte, avec `alreadyHandled: true` et l'état réel : le client masque alors
  la carte, sans erreur. Depuis 0.57.1, un tour en cours ne bloque plus
  l'acquittement.
- CLI : `node scripts/resolve-question.mjs <projet> [--note "…"]`. Codes de
  sortie : 0 acquittée, 2 rien à acquitter, 3 serveur < 0.25.0.
- UI : bouton « ✓ Marquer comme répondue » sur la bulle de question du fil, la
  ligne de la bande d'attention et l'état du panneau. Une bulle acquittée est
  grisée « ✓ marquée répondue » avec la note.

Pourquoi un événement de log et pas un sidecar : tous les réducteurs
(`reduceMusician`, `scanProjectState`, `deriveState` via `isQuestionResolved`,
le client) lisent déjà le log dans l'ordre. La règle est unique : seul `input`
passe à `idle`. Un nouveau tour qui démarre reprend donc naturellement la
main, l'acquittement survit au redémarrage, part au dashboard par le SSE et
reste lisible dans le journal du panneau. `scanProject` ne remonte plus
`needsInput` hors de l'état `input` (fleet-status n'affiche plus « needs: … »
pour une question acquittée ou dépassée).

**Ouverture de tour : une seule règle (0.57.1).** Elle est définie dans
`TurnCore.isTurnStart` et `TurnCore.stateAtTurnStart`, utilisées par les quatre
réducteurs.
- Un tour s'ouvre sur un `user_prompt` sans source, un `system/init`, un
  `system/pipeline_start` ou un `system/dual_start`. Une exécution de pipeline
  lancée par le chef n'écrit qu'un `user_prompt` sourcé, sans `init`.
- À l'ouverture, `idle`, `unread`, `input` et `error` passent à `live`, et le
  dernier texte assistant est oublié : un `result` sans texte assistant ne
  relit jamais la question du tour précédent.
- Recette : `scripts/_test_examine_after_chef.mjs`.

**Processus vivant après le `result` = « En cours », jamais « Prêt » (0.78.1).**
Signalement : « toute tâche qui tourne attachée à un musicien fait que le
musicien est En cours, ou en Reflexion, en tout cas,pas Prêt ». Le CLI garde
le processus du tour vivant après son `result` tant qu'une tâche qu'il a
lancée en arrière-plan tourne ; le serveur retient alors la file
(`dispatchPidAlive`). Même signal pour l'affichage :
- `scanProject` (`/api/pupitre`, fleet-status, app Android) : `state: 'live'`
  si le log dit idle/unread et que `logs/<p>.pid` (moins de 12 h) vit ;
  `logState` = ce que dit le log seul ; `lingering {pid, sinceMs,
  background}` (tâches `system/task_started` en arrière-plan sans
  `task_notification`) ; activité « ⏳ tour terminé, processus encore actif… ».
  Pas de `stalled`, aucune alarme, rien n'est tué.
- `/api/config` : `currentState: 'live'` + `heldState`.
- Client : `TurnCore.reconcileBusy(state, held, lingering)` appliqué à chaque
  instantané `/api/pupitre` (`applyPupitreToCards`) ; l'état du log revient
  quand le processus s'arrête. Une question ou un échec gardent leur état.
- Recettes : `_test_busy_never_ready.mjs`, HTTP et navigateur `busy-not-ready`.
- **File retenue** (0.82.0, partie 2/2) : ce processus retient aussi la file
  (à raison). `scripts/queue-hold.mjs` : `scanProject` pose `queueHeld {pid,
  sinceMs, queueLength, background}` si la file sur disque n'est pas vide ;
  pastille « ⏸ n retenue » du cadre, bandeau de la file, note `FILE RETENUE`
  de fleet-status et `--held` (exit 2). Le balayage `sweepQueueHolds`
  (30 s) écrit `notification/queue_held` dans le log du musicien et un
  message `queue-held` au chef après `queueHoldAlertMin` (projet, puis
  `defaults`, 5 min), rappel tous les `queueHoldRepeatMin` (30, 0 = jamais),
  puis `queue_hold_released`. **Rien n'est tué automatiquement** ; actions
  proposées : attendre, `kill-stalled.mjs <p> --by utilisateur`, retirer.
  Tests : `ORCH_QUEUE_HOLD_SWEEP_MS`, `ORCH_QUEUE_HOLD_ALERT_MS`,
  `ORCH_QUEUE_HOLD_REPEAT_MS`. Recettes : `_test_queue_held.mjs`, HTTP et
  navigateur `queue-held`.
- **Couloirs** (0.162.2, « Rien ne tourne. orchestrateur-dev fait ce que tu lui demandes ? ») :
  `scanLanes` (`fleet-status-core.mjs`) lit `logs/lanes/<p>/<k>.jsonl` et `<k>.pid`
  (k ≥ 1). Un couloir qui tourne (pid vivant, ou log en cours sans pid mort) rend
  le musicien `live` même si la copie principale est inactive ; `lanes
  [{lane, state, stalled, silentMs, sinceMs, activity}]` dans `scanProject`,
  activité « couloir 1 · étape … · depuis 4m00 », `stalled` si un couloir est muet
  depuis `STALL_SILENCE_MS` (donc `fleet-status --stalled`), sauf attente
  d'autorisation (la demande d'un couloir est écrite dans le log PRINCIPAL) ou
  battement de fournisseur frais, comme pour la copie principale ; processus
  mort sous un log en cours ⇒ `deadInFlight` (projet et couloir). `silentMs` du
  projet reste celui de la copie principale : le silence d'un couloir est dans
  `lanes[].silentMs` (le texte de l'alerte `chef-alerts` n'en tient pas compte :
  limite connue). Client : `reconcileBusy` reçoit aussi `lanes.length > 0`
  (dashboard) ; l'app Android adopte `live` via `snapshotState` au 2ᵉ relevé
  consécutif, pas aussitôt. Recette :
  `_test_lane_busy_state.mjs`. Redémarrage nécessaire (`/api/pupitre`).

## Une question à l'utilisateur : entière, et compréhensible seule (0.165.0)

Remarque utilisateur (2026-11-05) sur une question affichée sur une carte : « Ta
question n'est pas claire et incomplete, corrige la, et fais attention pour les
suivantes ».

- **Lecture unique** : `TurnCore.questionOf` (`public/turn-core.js`), tout le texte
  après la sentinelle, toutes les lignes. **Jamais de regex à une ligne ni de
  `slice` sur une question** (`needsInput`, `lastLine` en état `input`, journal,
  registre) : l'affichage décide de la longueur, pas la donnée.
- **Affichage** : `Salle.questionHtml(texte, {name, max})` donne l'extrait arrêté
  entre deux mots et « lire la suite » (`[data-q-more]`, écouteur en capture : le
  cadre ou la ligne qui le contient ne s'ouvre pas) → `#question-overlay` (✕, Échap
  en capture, clic hors zone, « Répondre via le chef »). Résumé sur une ligne :
  `Salle.questionShort` (avec « … »). **Toute nouvelle surface passe par eux.**
- **Citation** : `TurnCore.answerPrefix` ; partielle, elle dit « extrait, n
  caractères sur N ». Le chef lit la question complète dans le journal du musicien.
- **Règle injectée** : `data/question-rule.md` (source unique), `questionRule()` de
  `scripts/question-rule.mjs`, ajoutée par `dispatch.mjs` hors de `stepRules` : tours
  des musiciens, étapes de pipeline, branches et relecture du mode double, tous
  fournisseurs ; jamais le chef ni ses slots.
- **L'app Android** (1.10.0) applique la même règle : `data/QuestionText.kt`.
- Redémarrage nécessaire (`server.js`, `turn-core.js` servi).
- Recettes : `_test_question_full.mjs`, HTTP et navigateur `question-full`.

## Callback par fichier, résumés longs (0.37.2)

(Voir aussi « Un compte rendu ne reste jamais silencieux (0.219.0) » ci-dessous : notify.mjs réveille
désormais le chef.)

- **Consigne de callback** (`dispatch.mjs`, bloc `if (callbackProject)`) :
  1. le musicien écrit son résumé avec l'outil **Write** dans
     `<projet>/.orchestrateur-callback.md` (dans son dossier, donc toujours
     autorisé) ;
  2. il lance `node "<orchestrateur>/scripts/notify.mjs" chef --file
     "<ce fichier>" --source <projet>`.

  notify.mjs supprime le fichier après l'envoi (`--keep` pour le garder).
  L'ancienne forme (`RESUME="…"` multi-ligne puis `printf | node notify.mjs
  --stdin`) était refusée par l'analyse de sécurité du CLI. `--stdin` et le
  texte en argument restent acceptés.
- **Erreurs 500 de notify** : `/api/notify` limitait le corps à **2 Ko**
  (`express.json({limit:'2kb'})`). « entity too large » tombait dans le
  gestionnaire d'erreurs global, qui renvoyait 500. La limite est maintenant
  `NOTIFY_MAX_BODY = '512kb'`, et le gestionnaire global renvoie **413** pour
  un corps trop gros et **400** pour un JSON illisible.
- Repli côté notify.mjs (serveur pas encore redémarré) : sur 413 ou 500 avec
  un corps de plus de 1 900 octets, le texte est envoyé en parties numérotées
  « [partie i/n] », coupées aux paragraphes.
- Recettes : `_test_user_requirements.mjs` (section 1b : consigne réellement
  injectée avec `--callback`) et parcours HTTP `notify-long` : 20 Ko
  accentué avec tableau livré en un envoi, texte intact, fichier supprimé ;
  600 Ko → 413.

## Un compte rendu ne reste jamais silencieux (0.219.0)

Plainte de l'utilisateur (2026-11-27) : « Tu ne me l'as pas dit donc j'attendais. Il faut corriger ce
problème de communication ». Une tâche du couloir 1 avait fini son tour à 09:41 avec des étapes à faire
par l'utilisateur ; le chef n'a été réveillé qu'à la fin de l'INTÉGRATION (contrôle de release, 20–60
min), et le compte rendu du musicien, passé par notify.mjs, ne réveillait personne.

Règles (pures) dans `scripts/report-wake.mjs`, appliquées par `server.js` (`scheduleConductorWake`) :
- **Fin du TOUR d'un couloir** : `dispatch.mjs` `finishLane` écrit `system/lane_turn_end`
  (`lanes.mjs` `laneTurnEndMarker` : compte rendu du tour, rappel attendu, couloir) dans le journal
  principal AVANT `finishTask` (intégration). Le serveur en fait aussitôt un réveil du chef qui attend la
  tâche (`--callback`, `laneTurnWakeItem`) ; pas de réveil pour une tâche que personne n'attend ni pour
  un tour retenu par une limite. L'intégration garde son propre avis de fin (registre des processus de
  fond, 0.217.0) et, sans intégration, le réveil de 0.205.0 : deux avis séparés.
- **Compte rendu par notify.mjs** (`deliverNotify`, donc route `/api/notify` et file d'attente) : un
  message d'un musicien de la flotte au chef réveille le chef (`notifyWakeItem`), SAUF quand la fin du
  tour qui l'envoie le fera déjà : tour de couloir attendu, ou tour de la copie principale attendu qui
  ne demande rien à l'utilisateur. notify.mjs transmet `turnCallback` (`ORCH_TURN_CALLBACK`) et `lane`
  (`ORCH_TURN_LANE`, posé par dispatch.mjs pour un couloir ≥ 1). Un processus détaché (lancé par
  `Win32_Process Create`, sans ces variables) réveille donc le chef, de même que `verify-job --wake chef`.
  Les avis système (source qui n'est pas un projet de la flotte) et le chef lui-même ne réveillent pas.
- **Action attendue de l'utilisateur** (`userActionOf`) : `NEEDS_USER_INPUT:` (lu par
  `TurnCore.questionOf`) ou une ligne `ACTION_UTILISATEUR: <étape>` (sentinelle, annoncée dans la
  consigne de callback ; jamais devinée à partir des mots). Le réveil porte « ⚠ ACTION ATTENDUE DE
  L'UTILISATEUR … dis-le-lui explicitement » et la ligne du lot « ⚠ action attendue de l'utilisateur ».
- Redémarrage nécessaire (server.js) ; dispatch.mjs et notify.mjs sont actifs tout de suite.
- Recette : `_test_report_wake.mjs` (vrai tour en couloir 1 avec un contrôle de release qui constate que
  la fin du tour est déjà écrite pendant l'intégration).

## Réveils du chef : un événement, un élément ; récapitulatif sans réveil (2026-11-28)

Décision utilisateur (2026-11-28, « oui » à la proposition du chef de réduire le coût de ses réveils ;
mesure cc-usage des 26-27/11 : le chef ≈ 16 % des jetons de la flotte, dont une bonne part en réveils
inutiles). Règles (pures) dans `scripts/chef-wake-triage.mjs`, appliquées par `server.js`
(`scheduleConductorWake`, `tryFireWake`, `tryFireDigest`) :
- **Un événement = un élément du lot.** Chaque élément nomme son événement dans `events` (clés
  structurées posées par le producteur, jamais lues dans les mots) : `turn:<orch_turn>` (résultat d'un tour
  attendu, fin de tour de couloir, avis de fin d'une exécution de pipeline = le tour dispatch qui l'a
  portée), `verify:<v-…>` (avis du registre ET message `--wake chef` de verify-job, champ `event` de
  `/api/notify`), `release:<tag>` (mise en prod automatique et redémarrage de la prod), `idle:<id>`,
  `bg:<b-…>`. Deux éléments d'un même événement sont **fusionnés** (`mergeItems` : tous les comptes
  rendus gardés, l'issue la plus grave l'emporte, « N avis du même événement, fusionnés »). Un compte rendu
  par notify.mjs nomme son tour (`turnId`, de `ORCH_TURN_ID`) en clé **`mergeOnly`** : il fusionne dans le
  lot mais n'est jamais un doublon tardif (un processus détaché qui a hérité de l'identifiant poste APRÈS
  la fin du tour, et sa nouvelle doit réveiller).
- **Doublon tardif** : un élément dont l'événement a déjà fait partie d'un réveil tiré (mémoire
  `firedEvents`, 6 h, dans `chef.wake.json`) et qui n'est pas plus grave va au récapitulatif (« doublon »).
  Un avis de fin en pause est `ask_chef` (et non plus « échec »), un avis abandonné/arrêté est « fait » :
  ils ne sont plus « plus graves » que le résultat du tour qui a dit la même chose.
- **Pas de réveil pour ce qui n'appelle aucune décision** (`digest`, seules catégories de
  `DIGEST_CATEGORIES`) : vérification verte que le chef n'a pas à poursuivre (`verifyClosure` :
  `chefDigest` sauf `--wake chef`), complète d'inactivité verte, mise en prod réussie (le récapitulatif
  replie les releases en une ligne et garde la **version servie finale**), alerte de non-régression déjà
  prise en charge par un musicien en tour (`handledByTurn` de `chef-alerts.mjs`, dépendance `digest` de
  `sweepAlerts`). Le **récapitulatif** (`wake.digest`, persistant, survit au redémarrage, jamais vidé par
  un message de l'utilisateur) part avec le prochain réveil utile, sinon seul (`[RÉCAPITULATIF n=…]`)
  quand son plus ancien avis attend depuis une heure, au plus une fois par heure, sous le même budget.
- **Réveil immédiat**, comme avant : échec ou refus, pause ou question, action attendue de l'utilisateur,
  et tout résultat sans catégorie de récapitulatif (livraison d'une demande, compte rendu, intégration).
- **Mesure** : `chef.wake-log.ndjson` (par tir : `lot`, `merged`, `digest` ; lignes `merged`, `digested`,
  `digest-fired`) et `node scripts/chef-wake-stats.mjs [--logs <dir>] [--since AAAA-MM-JJ] [--json]` :
  réveils du chef par jour (tickets non-utilisateur de `chef.pool-log.ndjson`), fusions, mises au
  récapitulatif. Avant (prod) : 68 / 98 / 96 réveils les 26 / 27 / 28-11.
- Limite connue : une confirmation « rien à faire » écrite par un musicien n'est pas reconnue (ce serait
  du routage par mots-clés) ; elle réveille toujours.
- Redémarrage nécessaire (server.js) ; notify.mjs, verify-job, le moteur et le registre écrivent tout de suite.
- Recette : `_test_chef_wake_triage.mjs` (bloc réel du réveil de server.js en bac à sable).

## Vérifications longues détachées : pas de boucle d'attente (0.204.0)

Décision utilisateur (2026-11-24) : « je retiens tout sauf le changement de modèle. a moins preuve du
contraire je ne crois pas que d'autres modèles fassent du aussi bon travail » (étude de la lenteur :
638 min de boucles sleep/Monitor en deux jours chez orchestrateur-dev). Lot 1 « Ne plus attendre en boucle ».

- `scripts/verify-job.mjs`, **seul écrivain** de `logs/verify-jobs/<v-…>.json` (et `.log`) : `launch
  <projet> [--label] [--commit "msg"] [--wake musician|chef|none] [--callback p] [--full] [--timeout-min N]
  -- <commande>` inscrit la tâche, lance le lanceur détaché (`Win32_Process Create`) et rend la main : le
  tour se termine. Projet de config.json seulement, sa copie ou un de ses couloirs ; jamais le chef.
  **Tour d'un couloir ≥ 1** (`ORCH_TURN_LANE` du même projet, défaut du 2026-11-27 : deux vérifications du
  couloir 1 ont testé la copie principale, donc le travail du couloir 0) : sans `--cwd`, le dossier est celui
  du couloir (`turnLaneDir`) ; un `--cwd` vers un autre dossier est refusé (64).
- Lanceur (`run <id>`, jamais à la main) : verrou de suite du projet (une vérification lourde à la fois ;
  `--full` prend aussi un créneau global), commande par `test-process.mjs`, puis :
  - verte + `--commit`, contenu inchangé depuis le lancement (`contentFingerprint`), copie principale ⇒
    `git add -A` + `git commit` (hooks, jamais `--no-verify`) ; **jamais dans un couloir** (la fin du tour
    intègre la branche : `--commit` y est refusé, 64) ;
  - réveil : le musicien (`dispatch.mjs --source verification --resume-session --queue-if-busy`, rappel du
    tour lanceur, `--hors-pipeline` seulement si le projet est en service), ou le chef (`/api/notify`, mis
    en attente si le serveur est arrêté), ou personne.
- **Contenu testé = celui du départ réel** (0.216.0, défaut du 2026-11-26 : v0.215.0 verte refusée « périmée »
  après 95 min d'attente du verrou, la liste des tests régénérée entre-temps) : l'empreinte comparée est prise
  quand la commande démarre (`fingerprintAtStart`), pas au lancement. Verte mais commit refusé ⇒ le musicien est
  AUSSI réveillé (`wakeTargets`, `commitStuck`) avec la cause : sa copie modifiée retient la file. Une liste des
  tests régénérée PENDANT la commande périme encore le résultat (le hook de livraison refuserait l'arbre).
- **Exécution en pause dans la copie principale** (défaut du 2026-11-27 : le test Rouge volontaire de
  p-20261127T160005-692c51, non commité, a fait échouer la vérification de 0.219.5) : une vérification de la
  copie principale alors que sa dernière exécution y est en pause avec des fichiers non commités est
  **refusée** avec cette raison (`pausedRunRefusal`, `loadPausedCheck` : `pausedPipelineRuns` + fichiers non
  commités), au lancement (code 75) et au départ réel de la commande (issue `refused`, commande jamais lancée,
  rien de commité, avis « refusée » qui dit que ce n'est pas un échec du travail). Jamais un faux rouge.
  Couloirs non concernés.
- **Relance d'office** (défaut du 2026-11-27 : le redémarrage de prod de 08:15 a tué v-20261127T072114-1909ed,
  6 s après le début de sa commande, et rien ne l'a relancée) : un lanceur mort sans bilan (tué, redémarrage,
  plantage) est relancé, même identifiant, au plus `MAX_RELAUNCHES` (2) fois (`relaunchDecision`,
  `recoverInterrupted`). Le registre des processus de fond le demande pour les types `recover` de `KINDS`
  (`loadRecover`) : `bg-run.mjs` à la sortie sans compte rendu, et le gardien (`sweepProcesses({recover})`,
  travailleur de balayage) pour un superviseur mort. L'ancienne inscription est close sans bruit (« relancée
  d'office ») ; la relance rend compte elle-même. Lanceur encore vivant : aucune seconde exécution.
- **Annulation** (proposition du chef retenue le 2026-11-29) : `node scripts/verify-job.mjs cancel <id>
  [--reason "…"]` (utilisable par le chef depuis la prod) passe une tâche active à `done`, issue
  `cancelled`, avec `cancel: {at, by, reason, state, killed}` (`by` = `ORCH_TURN_PROJECT` du tour appelant) ;
  tue le lanceur et ce qui en descend (`killProvenTree`, borné par `runnerSince`, l'heure où le pid était
  le nôtre) seulement s'il est vivant. La tâche est écrite AVANT l'arrêt (le superviseur interroge
  `recoverInterrupted` dès la mort du lanceur) et réécrite après. `recoverInterrupted` / `relaunchDecision` ne
  relancent jamais une tâche annulée : l'inscription du registre se clôt sans bruit (« annulée ») ;
  `runJob` refuse une tâche qui n'est plus `queued`. Aucun code d'échec ; bande : « annulée · raison ».
  Codes de sortie : 64 argv, 2 inconnue, 3 déjà terminée.
- **Relecture des tests d'une livraison directe** (0.223.0, tâche du chef du 2026-11-28 après le refus de
  v0.222.0 : `_test_parallel_suites.mjs` périmé par le nouveau format du rapport, vu seulement au contrôle de
  mise en prod) : une vérification `--commit` de la copie principale (tâche hors pipeline) passe d'abord par
  la MÊME étape que les pipelines (`scripts/delivery-stale-review.mjs`), dans le verrou, avant la commande :
  portée sans IA (`staleScope` contre HEAD + lecteurs des modules modifiés, `readerLinks`), relecture IA en
  lecture seule (case `dev.relecture-tests`, vide ⇒ Sonnet, mêmes consignes `REVIEW_ROLE` / `REVIEW_JSON` ;
  CLI claude isolé, outils Read/Grep/Glob seulement, message par l'entrée standard), puis essai par le
  programme des tests signalés et des lecteurs (`targetedCommand` du projet). Essai rouge ⇒ vérification
  ROUGE aussitôt, commande jamais lancée, rien de commité, avis de fin qui nomme les tests à corriger (le
  musicien est sa propre passe de correction). Relecture impossible (fournisseur autre que Claude, limite,
  délai, réponse non conforme) : dite dans la sortie, jamais bloquante. Bilan en tête de la sortie,
  `staleReview` dans la tâche. Sans `testGlobs` dans `.orchestrateur/pipeline.json` : rien à relire. Chargée
  par le lanceur seulement (import à la demande : le serveur, qui importe `verify-job.mjs` pour sa file, ne
  la charge jamais). Recette : `_test_reader_tests.mjs`.
- File visible : `queueView` (par projet : en cours, puis en attente par arrivée ; début / fin prévus
  enchaînés depuis la médiane des 5 dernières durées de la même commande, sinon « inconnue ») ; `GET
  /api/verify-jobs[?project=]` (lecture seule), bande `#verify-band` (`public/verify-queue.js`),
  `verify-job.mjs list`. Lanceur mort sans bilan : affiché interrompu. 40 tâches finies gardées.
- **Consigne des musiciens** (`backgroundRule` de `dispatch.mjs`) : jamais de boucle d'attente ; une
  vérification longue passe par `verify-job.mjs`, puis fin du tour.
- L'app Android ne montre pas encore la file (le réveil, lui, y arrive comme un tour).
- Redémarrage nécessaire (route, bande servie) ; `verify-job.mjs` et la consigne sont actifs tout de suite.
- Recettes : `_test_verify_jobs.mjs`, HTTP `verify-jobs`.

## Rapprochement du matin : tâches du chef sans compte rendu ni livraison (0.206.0)

Même décision (2026-11-24, « oui ») : filet de sécurité quotidien derrière le réveil de 0.205.0.

- `scripts/task-reconcile.mjs` (lecture seule, aucun model), appelé par la maintenance quotidienne
  (`fleet-maintenance.mjs`, désormais **une fois par jour local à partir de 6 h**, `MORNING_HOUR`) :
  chaque tâche du registre des demandes (archive comprise) lancée avec `--callback chef` il y a 12 h à
  7 jours (`DELAY_MS`, `LOOKBACK_MS`) est jugée sur les faits (`judgeTask`) :
  - **livrée** : résultat du tour lu (réussite ou échec, « abandonner » compris ; relu dans les journaux,
    le registre ne suit plus les tâches d'une demande close), ou tâche de couloir intégrée (marqueur avec
    commit) — sauf si le couloir dit le contraire (`unintegrated.json`, marqueur interrompu ou en pause) ;
  - **compte rendu** : message du projet dans le journal du chef APRÈS le problème (fin du couloir, sinon
    lancement) ; un compte rendu n'étant lié à aucune tâche, **chacun ne vaut que pour UNE tâche**, dans
    l'ordre des lancements (limite connue : il peut couvrir une autre tâche du même projet) ;
  - écartées : annulée volontairement, en attente d'une pause ou d'une question, encore en cours (tour
    vivant), arrêtée volontairement (`stopped_by`), déjà signalée (`logs/task-reconcile.json`).
- Le reste va dans le rapport de la maintenance au chef (liste courte, 20 au plus) : projet, extrait,
  dernier état connu, branche et diff s'il y en a, commits du projet depuis le lancement.
- Seul : `node scripts/task-reconcile.mjs --dry-run [--json]`. Redémarrage inutile (la maintenance est
  lancée détachée ; le serveur vérifie déjà `isDue` toutes les heures).
- Recette : `_test_task_reconcile.mjs`.

## Tout processus de fond finit par un avis de fin : passage obligé (0.217.0)

Demande utilisateur (2026-11-26) : « Il faut absoluement que tout pipeline qui se termine prévienne le
musicien et l'utilisateur. […] Il faut que ce soit une structure de l'orchestrateur qui le force, pas
seulement une revue du code actuel. Il faut que ce soit un passage obligé ».

- **`scripts/bg-processes.mjs`, registre unique** (`logs/bg-processes/<b-…>.json`, historique
  `ledger.ndjson` ; ce module seul les écrit, **jamais à la main**). `KINDS` : vérification détachée,
  exécution de pipeline (chaque segment : départ ou réponse à une pause), intégration de couloir, mise en
  prod automatique, redémarrage de la prod, non-régression d'inactivité, action différée du chef.
- **Un seul lancement** : `launchDetached` (inscrit, puis `scripts/bg-run.mjs` en Win32_Process Create,
  qui lance le script, attache son pid et clôt l'inscription quoi qu'il arrive). Dans le tour même :
  `withRecordedProcess` (pipelines) ou `registerProcess` / `closeProcess` (intégration de couloir).
- **Une seule clôture, un seul avis** : `closeProcess` → `endNotice` (issue, cause en une phrase, reste à
  faire). Le script la précise par `reportEnd` (seul son enfant direct peut l'écrire) ; sinon le code de
  sortie (« terminé sans compte rendu »).
- **Livraison par le serveur seul** (`deliverNotices`, balayage 30 s, `ORCH_BG_SWEEP_MS`) : carte dans le
  fil de l'utilisateur, **réveil** du chef (`scheduleConductorWake`), musicien (tour de réveil si son tour
  lanceur est fini, sinon ligne dans son journal). Silencieux, par décision : arrêt prévu, attente
  silencieuse d'une limite, Routage du chef, renvoi au chef réussi.
- **Jamais en file** (défaut du 2026-11-27 : des avis de fin mis en file derrière les tâches d'un musicien
  occupé y ont été retrouvés périmés) : l'avis est d'abord inscrit dans `scripts/pending-notices.mjs`
  (`logs/pending-notices/<projet>/<id>.json`, ce module seul les écrit, **jamais à la main** ; une prise
  réclame chaque fichier par renommage). Le **prochain tour de la session principale** (couloir 0, hors étape
  de pipeline) le reçoit à la fin de son texte (`takeNotices`, `noticesBlock` dans `dispatch.mjs`, visible
  dans le fil). Le serveur ne lance un tour de réveil (`musicianWakeArgs` : `--resume-session --lane 0
  --pending-notices-only`, jamais `--queue-if-busy`) que si la session principale est libre
  (`mainSessionFree`), sinon une ligne « avis transmis à son prochain tour » ; le balayage `bg` (liste lue par
  le travailleur, `noticeProjects`) réveille un musicien redevenu libre (90 s entre deux réveils). Ce tour de
  réveil ne lance rien si un autre tour a déjà pris l'avis (déjà traité) ni si un tour est en cours. Même
  règle pour le réveil direct de `verify-job.mjs` (`wakeArgs`). Recette : `_test_pending_notices.mjs`.
- **Gardien** (travail `bg` du travailleur de balayage) : inscrit mort, jamais démarré (3 min) ou en
  retard ⇒ clôture synthétique, même diffusion ; rien n'est tué.
- **Garde statique** (`_test_bg_registry_static.mjs`) : un script de `KINDS` lancé hors de
  `launchDetached`, ou un NOUVEAU `detached: true` / Win32_Process Create absent de `NOT_RECORDED` (avec
  sa raison), fait échouer la suite. **Tout nouveau processus de fond passe par `launchDetached`.**
- Hors registre : les tours ordinaires (leur fin est lue par la lecture de fond), la réponse automatique.
- Redémarrage nécessaire (livraison, gardien) ; les lanceurs et `dispatch.mjs` écrivent tout de suite.
- Recettes : `_test_bg_processes.mjs`, `_test_bg_registry_static.mjs`.
