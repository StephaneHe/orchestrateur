# Chef routing (Routage): tasks, actions, handoff, pending tasks, requests registry, v3

Page of the orchestrator's development notes, split out of `CLAUDE.md` (2026-11-26). Read it when touching the Routage pipeline, chef turns, routage-pending, the requests registry or chef-turn.mjs. `CLAUDE.md` keeps the rules that apply to every turn and the index of these pages.

The sections below were moved verbatim from `CLAUDE.md`, in their original language and order; each heading keeps the version that introduced it.

## Pipelines obligatoires — phase 6, lot B : Routage, le tour du chef (0.54.0)

- `S.routage` dans `pipeline-catalog.mjs`, avec deux modes : `demande`
  (`lire, comprendre, decomposer, classifier, affecter, dispatcher,
  rapporter` depuis 0.69.0, voir plus bas) et `callback` (`lire, callback,
  rapporter`). Pas de git : `needs.git:false`,
  donc empreinte `walkSnapshot` et restauration à partir du contenu gardé.
- **Branchement** (`dispatch.mjs`, `CHEF_ROUTED`) : un tour du chef ou d'un
  slot, avec `enforcement.chef === true`, sans `--hors-pipeline`, part dans
  `runPipeline({pipeline:'routage', mode, ticket, slot})`.
  - Le mode est `callback` si la source est `wake` ou si le texte commence
    par `[CALLBACK_WAKE`.
  - `--model` est refusé (64).
- **Étapes de code** (`CODE_STEPS` du moteur) :
  - `affecter` relève les models des cases et écrit `affectation.md` ;
  - `dispatcher` lance un `dispatch.mjs` détaché par tâche (`--callback`,
    `--source chef`, `--queue-if-busy`, `--pipeline` seulement si le projet
    est en service) et écrit `dispatch.json`. Il refuse sous
    `DISPATCH_REPORT_ONLY`.
- `validateTasks` : liste blanche, jamais le chef, pas de Routage délégué,
  6 tâches au plus.
- `conversationExcerpt` : la fin du log du chef.
- `skipIf` : saute une étape d'après le JSON d'une étape précédente.
- `jsonEnum`. Pour une `question`, le texte de la question est obligatoire.
- **Mise en service** : `node scripts/pipeline-enforce.mjs on --chef`
  (désactivé par défaut ; décision de l'utilisateur, comme la phase 7).
- Fake claude : `FAKE_PIPE_JSON='{"<étape>":{…}}'` et `ATTENDU_ENUM`.
- Recettes : `_test_pipeline_routage.mjs`, HTTP `pipeline-routage`.

## Routeur : les lignes « TODO: » vont dans la TODO list, par le code (0.84.0)

Demande utilisateur (2026-10-13) : « Dans ma requete, si je commence par
TODO: , alors ce qui suit doit etre ajoute dans la todo list. Ce doit etre une
fonctionalite codee dans le routeur. »

- `dispatch.mjs`, à l'entrée du tour du chef, **avant** le Routage et sans
  model (`scripts/todo-capture.mjs`) : seulement un message de l'utilisateur
  (pas de `--source` : ni callback, ni relais, ni réveil, ni musicien).
- Chaque ligne qui commence par `TODO:` (aussi `TODO :`, toute casse) devient
  un item du `TODO_LIST.md` **du chef** (celui du panneau TODO, lu par
  `routingContext`) : format de `todo.mjs`, daté, texte verbatim, même verrou
  et écriture atomique. Trace : `system/todo_capture`.
- Message fait seulement de lignes TODO : le tour se termine aussitôt
  (réponse synthétique « 📝 Ajouté… », result `todo_capture: true`), aucun
  model, aucune exécution du Routage. Message mixte : le reste est routé avec
  une note `[Routeur]`. Écriture impossible : le message entier part au chef,
  avec la raison (rien n'est perdu).
- Recette : `_test_todo_capture.mjs`.

## Comptes rendus jamais coupés en silence (0.93.0)

Demande utilisateur (2026-10-14) : « c'est problematique. S'il n'y a pas de
taches existantes qui investigue et corrige ce probleme, il faut en creer une ».

- `conversationExcerpt` (conversation.md des étapes du Routage) : messages
  entiers jusqu'à `EXCERPT_MESSAGE_MAX` (8 000) ; au-delà, avis « ⚠ [tronqué
  par l'orchestrateur : N sur M — texte complet : …] » et texte complet dans
  `<run>/conversation/message-NN.md` ; la fenêtre de 30 000 caractères écarte
  des messages entiers et le dit.
- `clipText` pour toute coupe du contexte du chef ; `summarizeResult`
  (réveil, server.js) signale sa coupe.
- Un message d'un musicien est étiqueté « message de <musicien> », jamais
  « utilisateur » (`userSaid` ne fait confiance qu'à l'utilisateur).
- Recette : `_test_report_truncation.mjs`.
- **Compte rendu de fin de tour entier** (0.100.3, TODO t-a7f8ca, « pourquoi
  certains comptes rendus sont coupes ? ») : `scripts/turn-report.mjs`.
  `summarizeResult` (dernier paragraphe, 280 caractères) n'est plus que la
  ligne de carte ; le chef lit `fullReport` (result entier, avis au-delà de
  8 000) : champ `report` de la notification `musician_done` /
  `musician_question` (lu par `conversationExcerpt`) et de chaque élément du
  réveil (`wakeItemBody`). Redémarrage nécessaire. Recettes :
  `_test_turn_report.mjs`, HTTP `report-full`.

## Routage : contexte, « suite », lacunes tardives (0.57.0)

- **`routingContext`** (moteur) écrit `contexte.md` avant Lire. Il contient :
  - la dernière réponse du chef et ses questions ;
  - les questions en attente des musiciens ;
  - les entrées « EN ATTENTE » du `TODO_LIST.md` du chef ;
  - les tâches en attente.
- **Classifier** : `suite | taches | reponse | question | lacune`.
  `skipIf.unless` accepte une liste : Décomposer, Affecter et Dispatcher
  tournent pour `taches` et `suite`.
- **Tâches ordonnées** : un champ `apres` (n° d'une tâche précédente) fait
  attendre la tâche dans `logs/routage-pending.json`. Le mode réveil passe
  par l'étape **Relancer** (code), qui la lance après un result réel de la
  tâche attendue.
- **Lacunes** : aucune n'est jamais signalée à l'observation (0.66.0). Le
  Routage la signale (`emitRoutingGap`) si le Classifier conclut à « lacune »,
  avec la raison du model pour proposition. La porte de `dispatch.mjs` la
  signale quand le model de classement renvoie `lacune`.
- Rejet avec motif : `decideGap(…, {reason})`.
- Recette : `_test_pipeline_routage.mjs`, sections 8 et 9.

## Routage : comprendre, découper, PUIS classer chaque tâche (0.69.0)

Demande utilisateur (2026-10-10) : « le routeur ne doit pas classer une demande
entiere alors qu'elle est deja decoupee […] le model essaie de trouver le sens
global - si besoin decouper en taches plus petites - trouver un sens et router
les taches ainsi trouvees une par une ».

- **Comprendre** (`sens.json`, case `routage.lire`) : `suite | taches |
  reponse | question` et le sens global. Aucun pipeline n'est choisi, et la
  « lacune » sur le message entier n'existe plus (refusée par `jsonEnum`).
- **Découper** (`taches.json`, `validateUnitTasks`) : des tâches unitaires,
  chacune avec un projet et une seule nature de travail, sans pipeline. Seul un
  préfixe de l'utilisateur s'impose (`impose: {pipeline, mode}`). Si le
  découpage est impossible : `taches: []` et une `question`.
- **Classer** : étape de **code** `classer`, qui appelle `classifyTask` de
  `pipeline-classify.mjs` une fois par tâche. Chaque appel ne voit que sa
  tâche (`routingTaskPrompt`, `[CLASSIFY] ROUTING TASK`). Résultat par tâche
  dans `classement.json`, avec `route` à true ou false.
  - Une tâche ambiguë (`question`) ou dont le classement échoue (`failed`)
    n'est pas lancée : sa question finit le tour (`NEEDS_USER_INPUT`, plusieurs
    questions numérotées).
  - Une lacune porte sur une tâche seulement (`emitRoutingGap(…, {task,
    projet})`, texte de la tâche).
  - Une tâche « apres » une tâche non lancée ne part pas.
  - La nature d'un développement part en `--kind` (`launchTask`).
- Affecter et Dispatcher ne lancent que les tâches `route`. Une exécution en
  pause d'un moteur antérieur (sans `state.tasks`) relit l'ancien
  `taches.json`.
- Faux claude : `FAKE_CLAUDE_CLASSIFY_MAP` (`{"<extrait de la tâche>":
  <réponse>}`).
- Recettes : `_test_routage_split.mjs` (permanente, exigence utilisateur) et
  `_test_pipeline_routage.mjs` (section 9 réécrite).

## Routage : actions du chef et décomposition vide justifiée (0.70.0)

Suivi `docs/ROUTAGE-PROBLEMES.md`, n° 7 et 9 (« on commence par s'attaquer a
ca »).

- **Nature `action`** à l'étape Comprendre : une action directe du chef, seule
  ou avec des tâches. Découper, Classer, Affecter et Dispatcher tournent.
- **`taches.json`** peut porter :
  - `actions` : `[{action, projet?, raison?, note?}]`, liste blanche
    `CHEF_ACTIONS` (`restart-orchestrateur`, `kill-stalled`,
    `resolve-question`, `copy-build`), validées par `validateChefActions` ;
  - `aucun_dispatch` : la raison d'une liste vide.

  Une liste vide sans `aucun_dispatch`, `actions` ni `question` est refusée.
- **Exécution par le code** (Dispatcher, `runChefActions`) : jamais un
  dispatch, argv construit (`chefActionArgs`). `restart-orchestrateur` est
  lancé par `Win32_Process Create` → `scripts/chef-action-deferred.mjs
  --wait-pid <tour du chef>` : hors de l'arbre du serveur, après la fin du
  tour, journal `logs/chef-actions.log`. Trace : `system/chef_action`,
  `dispatch.json.actions` et une ligne du rapport écrite par le code.
- **Tests** : `ORCH_CHEF_ACTION_RUNNER=<script>` remplace chaque script. Sous
  `DISPATCH_ROOT_FOR_TESTS`, sans cette doublure, l'action est `refused` : un
  test ne redémarre jamais la prod.
- Recette : `_test_chef_actions.mjs`.

## Routage : une action du chef n'est jamais dispatchée (0.71.0)

Suivi `docs/ROUTAGE-PROBLEMES.md`, n° 8. Feu vert : « 3. J'ai lu et
j'accepte ».

- `classifyTask` peut rendre `{chef: <action>|"autre"}`
  (`parseTaskClassification`). Dans `CODE_STEPS.classer` :
  - une action de la liste blanche passe dans `state.extraActions` (même
    validation que `actions`), puis est exécutée par le Dispatcher avec les
    `actions` de `taches.json` ;
  - sinon, la tâche devient une question.

  La tâche porte `chefAction`, `route: false`.
- `ne_pas_dispatcher: true` (étape Découper) : la tâche n'est pas classée et
  devient une question (`noDispatch`).
- Une action du chef avec `apres` n'est pas exécutée : une question est posée.
- Le Dispatcher saute `route === false`, `ne_pas_dispatcher`, `chefAction`
  et `noDispatch`.
- Recette : `_test_no_dispatch_chef.mjs`.

## Routage : réponse à une pause du chef, clôture par commande (0.117.0)

Refonte du Routage, phase 0 b (`docs/ROUTAGE-SYNTHESE.md`, décisions de
l'utilisateur du 2026-10-19).

- `dispatch.mjs`, AVANT la branche du Routage (qui lance toujours une
  exécution neuve) : une réponse de pause du chef (« continuer », « accepter »,
  « abandonner », « simplifier », « changer / tester le model », SEULE,
  éventuellement avec l’identifiant ; « Arrête le tour de Q… » est une demande ;
  pas « oui » ni « go ») va à l'exécution du Routage citée dans la réponse, à
  `--pipeline-resume <run>`, ou à la dernière exécution du Routage du chef si
  elle est en pause (`chefPausedRun` ; une exécution plus récente remplace
  une ancienne pause : jamais deviné entre plusieurs).
- **Clore une exécution en pause** : `node scripts/close-run.mjs <run>
  [--reason "…"] [--by utilisateur|chef]` — `abandoned`, résumé et
  `question_resolved` dans le log, aucun result ; exécution vivante refusée
  (3), orpheline mise en pause puis close, couloir k ≥ 1 refusé (64, répondre
  « abandonner » avec `--lane k`), déjà terminée (2). Rien n'est annulé dans
  le projet.
- Les 4 pauses mortes du chef en prod ne sont PAS closes (point 7 en attente
  de l'utilisateur).
- Recette : `_test_chef_pause_reply.mjs`.

## Routage v3, phase 1 : registre des demandes et secours (0.128.0)

Décision « vas y » (2026-10-21) ; `docs/ROUTAGE-SYNTHESE.md` §3.4 et §3.9,
décisions 1 (registre en fichiers) et 8 (actions du chef par commande, inscrites
au registre). Branché sur le chef **actuel** (`off` en prod, ou `routage`) sans
rien changer à son comportement : le registre n'est qu'écrit et lu ; retirer
`logs/requests/` ne change rien d'autre.

- **`scripts/requests.mjs`, propriétaire unique** de `logs/requests/<r-…>.json`
  (verrou par demande, écriture atomique). **Ne jamais éditer ces fichiers à la
  main.** États `reçue | en_cours | attend_utilisateur | garée | à_traiter |
  suivie | terminée | abandonnée` ; tâches `en_attente_de | lancée | en_file |
  en_cours | réussie | à_traiter | annulée`. `EXITS` : pour chaque état non
  terminal, sa sortie par le chat (en phase 1 : le chef lance la commande), par
  commande, par bouton (phase 3) ou par un événement avec échéance.
- CLI : `list [--all] | show <id>[#n] | answer <id> "<texte>" | close <id> |
  retry <id>[#n] | fix <id>#<n> [--pipeline|--mode|--projet|--after] |
  cancel <id>#<n> | drop <id> | replay <id> | reconcile`. Rien n'est annulé ni
  abandonné pendant un tour vivant (code 3).
- **`dispatch.mjs`** : un tour du chef = une demande (créée, ou continuée par
  `ORCH_REQUEST_ID` pour `answer` / `retry`), issue relevée à la fin du tour
  (question, panne d'infra ou erreur ⇒ `garée`). `ORCH_REQUEST_ID` est posé
  dans l'environnement du tour du chef : ses dispatches (outil Bash, Routage)
  sont ses tâches ; jamais hérité par le tour d'un musicien, ni par une tâche
  libérée (`releaseReady`) ou une relance d'infra.
- **Accusé** : `--task-id r-…#n` (`.k` pour le k-ième lancement) écrit `taskId`
  sur le `user_prompt` ; la file le garde (`POST /api/dispatch`, drain). Second
  lancement du même identifiant (journal ou file) : refusé (65). Arrêt avant
  d'écrire la demande : tâche `à_traiter` aussitôt.
- **Réconciliation** (balayage de 60 s du serveur, `ORCH_REQUESTS_SWEEP_MS`) :
  tour du chef mort ⇒ son résultat ou `garée` ; accusés et résultats relus dans
  les journaux et la file (`dependencyResult` : une pause ne vaut jamais
  « réussie ») ; sans accusé 2 min après un lancement ⇒ `à_traiter`, jamais de
  relance à l'aveugle ; demande muette depuis 2 h signalée une fois (console et
  `server-debug.log`) ; dépendances posées par `fix --after`.
- Redémarrage nécessaire pour le balayage et le `taskId` de la file ;
  `dispatch.mjs` est actif tout de suite.
- Recette : `_test_requests_registry.mjs` (périmètre `routage`).
- **Tâche lancée avec `--pipeline`** (0.132.0, signalement « l'interface montre
  toujours la question de psyProfile, alors que je crois y avoir répondu ») :
  le moteur écrit le `user_prompt` de l'exécution avec l'accusé (`eventTag` de
  `runPipeline` / `answerPausedRun`, fourni par `taskTag` de `dispatch.mjs`) ;
  **toute nouvelle écriture d'un `user_prompt` hors de `musicianLog` doit
  passer par lui**. Accusé manqué (`sans-accusé`, `lancement`) : rattrapé par la
  réconciliation (`recoverAck`, empreinte du texte). Demande abandonnée à tort :
  `requests.mjs recheck <id> [--by chef]`. Le dashboard n'affiche pas le
  registre. Recette : `_test_requests_pipeline_ack.mjs`.

## Routage v3, phase 2 : tour unique du chef, en OMBRE (0.130.0)

Décision « vas y » (2026-10-22) ; `docs/ROUTAGE-SYNTHESE.md` §3.9, table §3.3,
décisions 2 (claude-sonnet-5-5, case `routage.chef`), 3 (classement par tâche,
en parallèle) et 8 (actions typées). **Le chef réel ne change pas** :
`chefMode` reste `off` en prod ; la bascule (`v3`) est la phase 4, décision de
l'utilisateur (`pipeline-enforce.mjs chef-mode v3` refuse, 64).

- `scripts/chef-turn.mjs` (`runChefTurn`) : chemins directs par le code, 0 appel
  (`directPath` : `TODO:`, `/chef-discussion`, mot de menu seul avec l'exécution
  citée ou la seule en pause, `/abandonne p-…`) ; sinon contexte compact
  (`compactContext` : projets, `routingContext`, demandes ouvertes du registre,
  files, conversation sans coupe silencieuse), UN appel (stdin stream-json, sans
  outil d'écriture, dossier temporaire), bloc ```plan obligatoire (`{}` = rien),
  UN nouvel essai, classement de chaque tâche en parallèle (`classifyItems`,
  `logsDir: null` : aucun journal de classement), bloc de faits écrit par le
  code. Pannes (§3.7) : OAuth et limite garées sans essai, refus = un essai en
  session neuve, sortie sans résultat = essais à 30 s et 2 min.
- `scripts/plan-repair.mjs` (`extractPlan`, `repairPlan`) : la table §3.3. Une
  contrainte n'est **jamais** retirée (une dépendance fausse reste, la tâche
  passe `à_traiter`) ; reprise seulement par `reprises[]`.
- Actions typées du chef : entrées `scope: 'chef'` du registre UNIQUE
  `scripts/typed-operations.mjs` (`CHEF_OPERATIONS`, `CHEF_OPERATION_IDS`) :
  `cancel_run`, `stop_turn`, `resolve_question`, `restart` (différé ; pid de
  `/api/version`), `todo_add`, `copy_build` partagée. `OPERATION_IDS` (pipeline
  Opérations d'un musicien) ne les contient jamais. **Ne pas créer de seconde
  liste.**
- **Ombre** : `node scripts/pipeline-enforce.mjs chef-shadow on|off`
  (`model-routing.json` → `chefV3`, `pipeline-tuning.mjs`, relu à chaque tour
  du chef ; `off --all` la coupe). À chaque nouveau message de l'utilisateur au
  chef, `dispatch.mjs` lance `chef-turn.mjs shadow` détaché ; il n'écrit que
  `logs/chef-shadow/` (`<id>.json`, `journal.ndjson`). Lecture :
  `node scripts/chef-turn.mjs list | show <id>`. Aucun redémarrage nécessaire.
- Corpus réel anonymisé `tests/routage-corpus/` (59 cas) :
  `node scripts/chef-turn.mjs corpus [--live]` (`--live` = banc contre le vrai
  model, hors non-régression).
- Limite de la phase 1 levée : une tâche « apres » du Routage est une tâche de
  la demande d'origine dès sa décision (`en_attente_de`, `waitsFor`), lancée à
  la libération avec son `--task-id` (`markReleased` avant la réécriture du
  fichier d'attente).
- Recettes : `_test_plan_repair.mjs`, `_test_chef_turn_calls.mjs`,
  `_test_routage_corpus.mjs`, `_test_chef_typed_actions.mjs`,
  `_test_requests_pending_link.mjs` (périmètre `routage`).

## Routage : renvoi au chef, qui agit lui-même (0.88.0)

Demande utilisateur (2026-10-14) : « IL faut que le routage puisse renvoyer au
chef pour qu'il agisse lui meme ».

- **Découper** : une tâche peut porter `renvoi_chef: {raison}` (projet : le
  chef ou le projet concerné). Sans lui, une tâche au chef reste refusée
  (« le chef ne se délègue pas de tâche »). Exclusif avec `apres`,
  `impose`, `hors_pipeline`, `reprise`, `ne_pas_dispatcher` ; aucune
  tâche ne peut attendre une tâche renvoyée.
- **Classer** : le model doit répondre `chef`. S'il voit un pipeline (travail
  de projet : code, git, build), le renvoi est refusé et devient une question.
  Action de la liste blanche : exécutée par le code, comme avant ; `chef:
  "autre"` : renvoyée au chef (ce n'est plus une question).
- **Dispatcher** : UN tour du chef pour toutes les tâches renvoyées, lancé
  détaché par `chef-action-deferred.mjs --handoff logs/runs/<run>/handoff.json`
  après la fin du tour du Routage, hors Routage : `dispatch.mjs <chef>
  --chef-handoff <run>#<n,…>` signé par `ORCH_HANDOFF_TOKEN`
  (`handoffToken` / `verifyHandoff`). Sans le bon jeton : 65 ; vers un
  musicien : 64.
- **Traces** : `system/chef_handoff`, `dispatch.json.handoff`,
  `user_prompt.chefHandoff`, ligne du rapport écrite par le code. Le relevé
  de mise en service ne le compte pas comme contournement. Racine de test :
  aucun tour réel sans `ORCH_CHEF_HANDOFF_TEST=1`.
- **Jeton vérifié avant la garde P0-B** (0.100.1, t-dd3d21, « 1. oui / 2. A ») :
  le lanceur hérite de `DISPATCH_SLOT` du tour du chef ; seul `--chef-handoff`
  avec un jeton valide pour SA référence passe, tout autre chef → chef reste
  en 65. Le renvoi a sa session (`logs/runs/<run>/handoff.session`, jamais
  `logs/chef.session`) et ne tamponne aucun slot/ticket.
- **Renvoi refusé ou en échec = carte dans le fil du chef** (0.100.2,
  « 3. oui ») : `chef-action-deferred.mjs` ajoute au log du chef une
  `notification/musician_done` `outcome: failed` (`handoff {ref, run, tasks,
  code, why}`) : référence, titre, code, raison. `logs/chef-actions.log`
  garde « exited with N: <raison> » (lu par la vue Requêtes). Recette :
  `_test_chef_handoff_failed.mjs`.
- Recettes : `_test_chef_handoff.mjs`, `_test_chef_handoff_slot.mjs`, `_test_chef_handoff_failed.mjs`
  (`DISPATCH_SLOT` gardé, comme en prod), section 5 de `_test_no_dispatch_chef.mjs`.

## Routage : session neuve par le vrai drapeau (0.95.0)

Demande utilisateur (2026-10-14) : « demande à orchestrateur-dev de faire
passer --new-session par le Routage. »

- **Découper** : `"session_neuve": true` sur une tâche (session neuve demandée,
  ou session devenue trop longue). Booléen seulement ; exclusif avec
  `reprise` et `renvoi_chef`. Écrire « --new-session » dans la demande n'a
  aucun effet.
- Le champ suit la tâche (`sessionNeuve`) ; `launchTask` ajoute
  `--new-session` (tour ordinaire, hors pipeline, tâche en attente libérée) ;
  un musicien occupé reçoit l'entrée de file avec `newSession`. codex :
  ignoré par `dispatch.mjs`.
- Recette : `_test_routage_new_session.mjs`.

## Dossier du chef : rien n'est annulé pendant le Routage (0.71.1)

Suivi `docs/ROUTAGE-PROBLEMES.md`, n° 18.

- Dans un dossier hors git (`walkSnapshot`, `isWalkSnapshot`), un changement
  constaté pendant une étape de jugement ne la fait plus refuser
  (`checkCatalogCriteria`, champ `externalChanges`), et `restoreFiles` ne
  touche jamais à ce dossier.
- Signalement : `system/pipeline_external_change {files}`,
  `state.externalChanges`, et une ligne du rapport du Routage.
- Les projets git gardent la règle stricte (refus et annulation).
- **Écrire dans `I:\Dev\Chef` n'est plus perdu**, même pendant une exécution
  du chef.
- Recette : `_test_chef_folder_writes.mjs`.

## Routage : tâche hors pipeline autorisée par l'utilisateur (0.71.2)

Suivi `docs/ROUTAGE-PROBLEMES.md`, n° 10.

- Une tâche de l'étape Découper peut porter `hors_pipeline: {raison,
  autorisation}` (`validateUnitTasks` : exclusif avec `impose`).
- **Vérification de l'autorisation** (`userSaid` du moteur) : les mots cités
  doivent figurer dans `demande.md` ou dans une ligne `**utilisateur**` de
  `conversation.md`. Une demande ou une ligne relayée (`[NEEDS_CHEF_INPUT_FROM:`,
  `[CALLBACK_WAKE`) ne compte jamais : un musicien ne s'autorise pas
  lui-même.
- Si l'autorisation est retrouvée :
  - la tâche n'est pas classée (`horsPipeline`, `classifier: 'hors-pipeline'`) ;
  - `launchTask` passe `--hors-pipeline <raison>` ;
  - le tour est signalé par `system/pipeline_hors_pipeline` et dans le
    rapport ;
  - les tâches en attente (`addPending`) gardent `horsPipeline`.
- Si elle est introuvable : la tâche devient une question.
- Recette : `_test_hors_pipeline_task.mjs`.

## Tâches du Routage en attente : jamais bloquées (0.58.0)

**Titre court obligatoire** (0.87.0, tâche 1/4 de « Lances les taches », après
la confusion par le chef de deux tâches nées de la même demande) : l'étape
Découper donne à chaque tâche un `titre` (3 à 60 caractères,
`titleProblem` de `routage-pending.mjs`, appelé par `validateUnitTasks`) ;
sans lui, `taches.json` est refusé. Le titre suit la tâche (classement,
`dispatch.json`, `routage-pending.json`) et s'affiche `id « titre »`
(`pendingLabel`) partout : `list` / `--json`, `release`, `drop`,
contexte du chef, rapport du Routage, réveils, `/api/version`. Une entrée
plus ancienne reçoit à l'affichage un titre de repli tiré de `rattache`
(`titleOf`, « titre de repli »), sans réécriture. Recette :
`_test_routage_titles.mjs`.

**Titres ambigus refusés** (0.90.0, tâche 2/4) : `ambiguityProblem` de
`routage-pending.mjs`, appelé par `validateUnitTasks`, refuse dans une même
exécution deux tâches au même titre (casse, espaces, accents ignorés) ou au
même début affiché (`displayedHead`, `DISPLAY_HEAD` = 140, la coupe de
`list`), en nommant chaque paire en conflit. Recette :
`_test_routage_ambiguous.mjs`.

**Ce qui diffère est affiché** (0.91.0, tâche 3/4) : `distinctExcerpts` de
`routage-pending.mjs` donne, pour chaque entrée dont le début affiché est
partagé, l'extrait qui commence où elle s'écarte de son jumeau le plus proche ;
`list` (« ce qui la distingue », « rattachée à »), `--json` (`distinct`) et le
contexte du chef l'affichent. Affichage seul. Recette :
`_test_routage_distinct.mjs`.

**Contrôle de la réponse du chef par le code** (0.92.0, tâche 4/4) :
`checkReportIds` de `scripts/report-check.mjs`, appliqué au rapport du
Routage (demande et réveil) avant l'envoi : identifiant connu complété par son
titre, inconnu signalé, identifiant suivi du libellé d'une autre entrée signalé
comme contradictoire (avec le bon identifiant) ; `q-…` et `p-…` inconnus
signalés ; rien n'est retiré ; événement `system/report_check`. Règle
`ID_METHOD_RULE` dans les consignes des étapes qui écrivent. Recette :
`_test_report_check.mjs`.


Signalement utilisateur : « A nouveau, orchestrateur est termine, et plus rien
ne se passe. Il faut corriger la situation ».

- **Propriétaire unique** : `scripts/routage-pending.mjs`, pour
  `logs/routage-pending.json` (verrou, écriture atomique, identifiants).
  - CLI : `list [--json]`, `release [<id>…] [--force]`,
    `drop <id>… | --run <routage> [--projet <p>] | --all`.
  - **Ne jamais éditer le fichier à la main.**
- **Libération mécanique** (`releaseReady`) :
  - à la fin de CHAQUE tour, par le crochet `process.exit` de `dispatch.mjs` ;
  - par l'étape Relancer ;
  - par le balayage serveur de 60 s (après redémarrage).
  - Pas de LLM, ni de réveil du chef nécessaire.
- **Dépendance** : `after: {projet, offset, key}`, c'est-à-dire la position
  dans le log de la tâche attendue au lancement, puis le texte de sa demande.
  Un `result` fantôme ou celui d'un autre tour ne comptent pas.
- **Reprise** : une tâche `reprise: <run>` part en `--pipeline-resume`.
  **Seul ce champ reprend** (0.116.0, phase 0 c, décision 4 de l'utilisateur) :
  un identifiant d'exécution cité dans une demande n'est qu'une référence,
  jamais une reprise (`detectReprise` ne lit plus le texte). Recette :
  `_test_resume_explicit_only.mjs`.
- **Doublons** (0.67.1, `identities`) : refusés sur une identité explicite,
  **jamais sur un début de texte** :
  - même tâche du même Routage (`run#n`) ;
  - reprise de la même exécution ;
  - même contenu (SHA-256 du texte complet + projet + pipeline + mode + projet
    attendu).

  Chaque doublon écarté est journalisé (`logs/routage-pending-duplicates.ndjson`),
  listé dans `dispatch.json.duplicates` et signalé au chef
  (`routage-duplicate`). `dispatch.json.waiting` ne liste que ce qui est
  vraiment en file. La tâche attendue est reconnue à `after.hash` (texte
  complet). Recette : `_test_routage_dedupe.mjs`.
- **Une pause ne libère pas** (0.115.1, phase 0 d de la refonte du Routage) :
  une exécution en pause (`pipeline_paused`) ou un tour fini sur une question
  garde la tâche qui l'attend (`releaseReady` → `held`, avec la raison) ;
  libération au résultat final de cette exécution, au tour qui répond ou à
  « Marquer comme répondue » ; exécution close sans livraison ⇒ bloquée.
  Recette : `_test_paused_dependency.mjs`.
- **Tous les `result` sont horodatés** par `dispatch.mjs`.
- **Actif tout de suite** (`dispatch.mjs`, moteur, catalogue) : reprise,
  libération en fin de tour, dépendance, dédoublonnage, CLI.
- **Après redémarrage** (`server.js`, `public/app.js`) :
  - réveil du chef pour ses tâches (le pump lit `callback` d'un prompt
    sourcé) ;
  - balayage avec signalement des attentes de plus de 2 h ;
  - `restartRequired` dans `/api/version` et `/api/pupitre`, et dans le pied
    de page.
- Recettes : `_test_routage_pending.mjs`, HTTP `routage-pending`.

## Registre des demandes : ce qui n'intéresse plus le chef sort ; balayages hors de la boucle (0.195.0)

Demandes utilisateur (2026-11-22) : « Commences par nettoyer ce qui n'a pas lieu d'être lu à chaque
fois par le chef. Puis détermine un process pour que ce qui n'est plus interessant pour le chef soit
sortie », « ouvrir une fiche de musicien est très long. Comme le journal d'activite par exemple a mis
je crois 1 minute », « N'espace les vérifications, mais rend le système plus intelligent pour qu'il ne
soit plus pollué ». Constat : 1 956 demandes dont 258 ouvertes, boucle du serveur bloquée 50 à 228 s
par la réconciliation, 10 redémarrages du gardien dans la journée.

- **Sortie automatique** (`scripts/requests.mjs`, `autoClose`, au balayage) : demande sans activité
  depuis 24 h (`AUTO_CLOSE_MS`) en `à_traiter`, `garée`, `attend_utilisateur` (ou `suivie` dont toutes
  les tâches attendent une pause ou une question) et qui n'attend rien d'un musicien vivant ⇒
  `abandonnée`, `autoClosed {from, why}` ; tâche `en_cours` (sans pause ni question) dont le musicien
  n'a ni tour vivant (`logs/<p>.pid`, couloirs) ni entrée de file pour elle depuis 6 h
  (`STUCK_TASK_MS`) ⇒ `annulée`, `autoClosed`. **Rouvrir** : `requests.mjs retry <id>` (dans l'état
  quitté ; une garée est relancée), `retry <id>#n` (tâche relancée). Journal
  `logs/requests/auto-closed.ndjson` ; **un seul récapitulatif par jour** au chef (`dailyRecap`,
  `[RÉCAP REGISTRE]`, source `supervision`, classe `point`), jamais un ticket par demande.
- **Messages système** (`SYSTEM_KINDS` : réveil, question relayée, alerte ou avis du serveur, compte
  rendu d'un musicien) : clos dès la fin de leur tour (`closeSystemRequest`, `systemClosed`) ; tour en
  échec ⇒ `abandonnée` rouvrable par `retry`. Leurs tâches restent inscrites, plus suivies.
- **Archivage** (`archiveFinished`) : demande terminée depuis 24 h ⇒ `logs/requests/archive/<AAAA-MM>/`.
  `listRequests` ne lit plus que les ouvertes et les récentes ; `readRequest` (show, retry, recheck) et
  les étiquettes du fil (`chat-tags.mjs`) lisent aussi l'archive ; une demande rouverte revient dans
  le registre. **Ne jamais déplacer ces fichiers à la main.**
- **Contexte du chef** (`compactContext`) : `openRequests`, ouvertes seulement, la plus récente
  d'abord, `CONTEXT_REQUESTS` (10) au plus.
- **Aucun balayage sur la boucle du serveur** (`scripts/sweep-worker.mjs`, `createSweepRunner`) : la
  réconciliation, les réponses du chef non appliquées et la partie « fichiers » des alertes du chef
  tournent dans des fils de travail persistants (caches incrémentaux gardés entre deux passages).
  **Mêmes fréquences** (60 s, 30 s, 30 s) ; passage encore en cours ⇒ le suivant est sauté ; plus de
  10 min ⇒ travailleur arrêté puis refait. Un passage de réconciliation a une limite de temps
  (`PASS_TIME_MS`, 5 s) : le reste passe en tête au passage suivant ; lectures du résultat d'un tour
  mort et d'`offsetAtTime` imputées au budget. **Tout nouveau balayage qui lit des journaux, des
  `run.json` ou le registre passe par le travailleur**, jamais par la boucle.
- **Journal d'activité** (`scripts/journal-cache.mjs`) : fenêtre de 4 à 64 Mio lue une seule fois
  (jamais deux fois les mêmes octets), analysée par tranches qui laissent tourner la boucle, puis
  tenue à jour en arrière-plan pour chaque musicien (`warm`, toutes les 60 s,
  `ORCH_JOURNAL_WARM_MS`) : ouvrir une fiche ne lit que ce qui a été ajouté depuis. `/events` lit sa
  fin de journal en asynchrone.
- Redémarrage nécessaire (balayages, route du journal) ; `requests.mjs` (commandes, tours du chef)
  est actif tout de suite.
- Recettes : `_test_registry_hygiene.mjs` (dont la mesure : boucle jamais bloquée plus de ~1 s
  avec 2 000 demandes et un journal de 100 Mo), `_test_requests_registry.mjs`,
  `_test_reconcile_incremental.mjs`, `_test_loop_lag.mjs`.

## État automatique du chef : questions, promesses, éléments disparus (0.248.0)

Demande de l'utilisateur (2026-12-03) : ne rien perdre quand le chef est compressé ou repart à neuf. Propriétaire : `scripts/chef-state.mjs` (voir aussi « Sessions neuves au lieu de sessions interminables » dans [dispatch.md](dispatch.md) : renouvellement du chef, paquet de reprise).

- **Questions ouvertes** : la sentinelle `NEEDS_USER_INPUT` et les questions posées en prose (classement par le modèle de la case `routage.classifier`, jamais par mot-clé). Une question est fermée quand un message de l'utilisateur lui répond ; le classifieur dit à laquelle, et seule celle-là est fermée (ni une invite machine, ni un message sans rapport, ni le seul `answeredAt`, ni la clôture à 24 h). UN seul appel au classifieur pour tous les messages qui suivent la première question (`answeredQuestionsInThread` : paires question/message, un message antérieur à la question est rejeté), jamais un appel par message.
- **Promesses** (« je te préviens quand… ») : tour d'un musicien lancé avec `--callback chef`, entrée de file, vérification (`--wake chef`), exécution de pipeline, tâche détachée. Deux états : « en cours » et « résultat à transmettre » (fini, mais non communiqué dans une réponse du chef : jugé par le classifieur). Une promesse communiquée ou résolue sort du bloc. Les réponses du chef sont lues des plus récentes aux plus anciennes, en au plus 3 appels de 8 000 caractères (`replyChunksNewestFirst`) : une longue réponse ancienne ne cache jamais la récente qui a communiqué le résultat.
- **Éléments disparus** : chaque question, promesse (avec son état) et puce du fichier manuel vue est mémorisée. Un élément qui quitte sa source sans preuve (résolution explicite, acquittement, entrée de file devenue tour) lève UNE alerte, injectée en tête du tour du chef à chaque tour jusqu'à acquittement ou résolution. Une source illisible retient ses éléments (« collecte incomplète ») ; un texte que le classifieur n'a pas pu analyser est gardé (« analyse à compléter »). Ne sont PAS des disparitions (plus suivis, sans alerte) : une promesse vue « résultat à transmettre » dont le propriétaire purge la fiche (`KEEP_DONE` de verify-job, `KEEP_CLOSED` de bg-processes) ; un tour `--callback chef` plus ancien que la fenêtre de 256 Ko du journal du musicien et suivi d'un résultat (sans résultat : toujours suivi, sans alerte) ; une question sortie de la fenêtre du journal du chef (l'état du suivi ne grossit pas sans limite).
- **Fichiers** (propriété du module, jamais modifiés à la main) : `logs/<chef>.chef-watch.json` (avec sa copie `.bak` et les copies `.unreadable-<horodatage>` d'un état illisible) et `logs/<chef>.promises-resolved.json`.
- **Commandes** : `node scripts/chef-state.mjs show` (alertes actives), `ack <id>` (acquitter une alerte), `resolve <id>` (résoudre une promesse).
- Tests : `_test_chef_state.mjs`, `_test_chef_state_answers.mjs`, `_test_chef_state_promises.mjs`, `_test_chef_state_watch.mjs`.
