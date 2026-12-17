# Parallel lanes of one musician, swarms, lane integration

Page of the orchestrator's development notes, split out of `CLAUDE.md` (2026-11-26). Read it when touching lanes.mjs, lane-rules, lane capacity, swarms or lane integration. `CLAUDE.md` keeps the rules that apply to every turn and the index of these pages.

The sections below were moved verbatim from `CLAUDE.md`, in their original language and order; each heading keeps the version that introduced it.

## Tâches parallèles d'un même musicien : couloirs (0.101.0)

Demande utilisateur (2026-10-15) : « Il faut que ce soit assez fin (d'ou la
question sur git) pour que les taches d'un meme musicien puissent s'activer en
parallele. Sauf pour certains cas particuliers sont detectes, ils doivent alors
etre justifies et documentes. » Conception, état livré (§7) et règles (§3) :
`docs/PLAN-parallel-tasks-same-musician.md`.

- **Limite par projet** : `maxParallel` (entrée du projet, puis
  `defaults`) ; **défaut 2** depuis 0.103.0 (décision Q1 « Q1: defaut a 2, et
  on monitore pour verifier si on peut passer a 3 », `DEFAULT_MAX_PARALLEL`
  de `lanes.mjs`) ; 1 explicite = le chemin 0.67.0 intact ; plafond 4 ; les
  règles d'exception restent actives. Surveillance 2 → 3 : TODO séparée.
  Retour arrière : `"defaults": {"maxParallel": 1}`, sans redémarrage.
  Recette : `_test_maxparallel_default.mjs`.
- **La dev d'abord, la prod à la mise à jour suivante** (0.104.0, décision
  « il ne faudra passer d'abord que orchestrateur-dev, on ne passera
  orchestrateur qu'a la maj suivante ») : un projet désigné par le `devOf`
  d'un autre garde 1 (chemin 0.67.0, aucun couloir) sauf `maxParallel` dans
  sa propre entrée ; `defaults.maxParallel` ne l'atteint pas
  (`maxParallelInfo`, `DEV_PILOT_FIRST`). Lever à la mise à jour suivante.
  Recette : `_test_dev_pilot_first.mjs`.
- **Couloir** (`scripts/lanes.mjs`) : 0 = la copie du musicien, fichiers
  d'aujourd'hui ; k ≥ 1 = worktree git persistant `lanes/<p>/<k>`
  (gitignoré), fichiers `logs/lanes/<p>/<k>.*`, une branche
  `lane/<k>/<tâche>` par tâche. Fin de tâche : intégration (fusion, version
  tirée du fragment `changelog.d/`, avance rapide, jamais poussée) ; conflit
  ⇒ pause, branche gardée, chef prévenu, rien d'écrasé. Question ⇒ couloir
  gardé, réponse par `--lane k`.
- **Branches de tâches terminées** (0.101.1, décisions Q2 « On peut eliminer
  les branches de taches une fois terminees, apres 1 semaine. » et Q3
  « Fusion par merge ») : jamais de tag ; gardées une semaine
  (`logs/lanes/<p>/retained-branches.json`), puis supprimées par
  `pruneRetainedBranches` (départ d'une tâche de couloir, balayage horaire du
  serveur, `lanes.mjs prune <p> [--dry-run]`) ; jamais avant, jamais une
  branche en pause ni une branche modifiée depuis. Intégration = merge, jamais
  squash. Q1 de la conception reste ouverte.
- **Version et CHANGELOG d'une tâche de couloir** (0.102.0, décision Q4
  « Question 4 : ok, je valide tout ») : la tâche n'y touche pas, elle écrit
  `changelog.d/<tâche>.md` (`bump: patch|minor|major` + sections) ;
  l'intégrateur (`enforceChangelogRule`, `applyFragments` de `lanes.mjs`) fait
  une release par tâche dans l'ordre d'intégration. Modification directe en
  tête ou sous `[Unreleased]` ⇒ convertie en fragment ; autre modification du
  CHANGELOG ⇒ pause `lane-version-edited` ; hausse invalide ⇒
  `lane-fragment-invalid` ; pas de fragment ⇒ fragment patch généré. Le commit
  de release passe par les hooks (jamais `--no-verify`) après
  `lanes.releaseCheck` (`.orchestrateur/pipeline.json`) sur l'arbre exact de la
  release ; rouge ⇒ pause `release-check` / `release-commit`.
- **Pilote = orchestrateur-dev** (décision Q5 « Non, orchestrateur-dev, a nous
  de faire en sorte qu'il ne se trompe pas ») : son `.orchestrateur/pipeline.json`
  provisionne un couloir (`config.json`, `.orchestrateur-instance.json`,
  `.token`, lien `node_modules`) et lance `regression.mjs --targeted --since
  {base}` avant chaque release, vérifiée par le hook de livraison. Garde-fous
  et conditions de mise en service : §9 du document de conception. Recette :
  `_test_lane_changelog_rule.mjs`.
- **Exceptions** (`scripts/lane-rules.mjs`) : toute règle a un id, une portée
  et une ligne dans le §3 du document (vérifié par `_test_lane_rules.mjs`).
  Détectée par le code ou déclarée par le Routage (`--ressources`, liste
  fermée), jamais par mots-clés. Tâche retenue : `system/lane_exclusive` dans
  le log, entrée de file avec `exclusive`, « ⛓ En série » au journal. **Toute
  nouvelle règle : registre + ligne du §3 + cas dans `_test_lane_rules.mjs`.**
- Lecture : `GET /api/lanes/:projet`, `node scripts/lanes.mjs status <p>`.
- **Jamais « livrée » sans être sur la branche d'intégration** (0.189.0, signalement
  « Le tab artifact ne contient pas le lien vers le site de gestion des livres de
  [projet]. Je croyais que le correctif était passé sur orchestrateur » : deux tâches
  du couloir 1 en pause sur un conflit de `docs/TESTS.md`, jamais sur dev ni en prod).
  Les fichiers que l'intégrateur régénère (`REGENERATED_ON_INTEGRATION` : la liste des
  tests) fusionnent sans conflit, reprennent la version de la branche d'intégration puis
  sont régénérés sur l'arbre de la release ; **tout autre conflit met toujours en pause**.
  Toute intégration en pause est inscrite (`logs/lanes/<p>/unintegrated.json`) jusqu'à ce
  que sa branche soit sur la branche d'intégration (`pendingUnintegrated`,
  `lanesStatus().unintegrated`, « ⚠ NON INTÉGRÉE » de `lanes.mjs status`) ; le chef reçoit
  « NON INTÉGRÉE — pas livré ni en prod » (pause) ou `[INTÉGRÉE]` (commit, version) ; la
  consigne du couloir fait écrire « prêt à intégrer », jamais « livré ». **Tout fichier
  réécrit à chaque release va dans `REGENERATED_ON_INTEGRATION`.** Recette :
  `_test_lane_integration_lands.mjs`.
- **Copie principale modifiée : attendre, sans tests ni verrou** (0.216.0, défaut constaté par le chef :
  contrôle de release relancé ~35 min à chaque essai, verrou des tests tenu, la vérification de la copie
  principale bloquée derrière lui). `waitMainClean` (`lanes.mjs`) : avant le contrôle de release,
  l'intégration attend (jusqu'à `waitMs`) qu'aucun fichier que l'avance rapide écrirait n'ait de
  modification locale dans la copie principale (`mainBlockingFiles`) ; branche d'intégration avancée
  pendant l'attente ⇒ nouvelle fusion ; délai ⇒ pause `main-dirty`, contrôle jamais lancé.
  **Attente signalée** (0.231.1, interblocage du 2026-11-24 : un couloir a attendu 70 min une copie
  principale tenue par une exécution EN PAUSE dont la reprise attendait ce couloir) : après
  `ORCH_LANE_HELD_SIGNAL_MS` (3 min par défaut), PENDANT l'attente et une seule fois, `finishTask` écrit
  `system/lane_main_held` `{run, files, waitedMs, text}` (`run` = l'exécution en pause du couloir 0,
  `mainHolderRun`, par `run-index.mjs`) ; `mainHeldText` donne la sortie (`--pipeline-resume <run>`
  « continuer » ou « abandonner », ou commiter les modifications). `dispatch.mjs` (`laneLog`) le met dans la
  file des notifications au chef (`spoolNotify`, source `lane-integration`) : l'attente étant synchrone,
  le serveur le livre au plus tard 30 s après. Test : `_test_chef_pause_deadlocks.mjs`.
  `memoizedReleaseCheck` : un contrôle VERT est gardé (`logs/lanes/<p>/<task>.release-check.json`) et
  réutilisé tant que l'arbre de la release (donc branche et dev) et la commande sont les mêmes ; jamais
  un rouge ; commit de version refusé après réutilisation ⇒ relancé une fois pour de bon.
  Recette : `_test_lane_release_check_wait.mjs`.
- **dev qui avance pendant l'intégration : refaire sur la nouvelle tête, avec une limite** (2026-11-27,
  tâche t-20261127T125645-f29edd61 en pause « branche d'intégration en mouvement constant » : le
  couloir 0 commitait pendant chaque contrôle de release, la boucle abandonnait au 3ᵉ essai et la prod
  restait bloquée). `finishTask` : une branche d'intégration qui a bougé (avance rapide refusée ou
  attente de copie propre) n'est pas un échec : nouvelle fusion sur sa tête, après la fin du tour en
  cours du couloir 0 (`waitLane0Idle`, au plus `waitMs`), tracée `lane_integration_moved` ; au plus
  `integrateMaxMoves()` fois (10, `ORCH_LANE_INTEGRATE_MAX_MOVES`), puis pause `retries` qui le dit.
  Les attentes « copie principale modifiée » ont leur propre compte (3). Recette :
  `_test_lane_integration_moving.mjs`.
- **Essais épuisés : l'intégration passe devant le couloir 0** (tâche du chef t-fccd4b, 2026-11-27).
  Le DERNIER essai autorisé (le `integrateMaxMoves()`ᵉ) ne se contente pas d'attendre la fin du tour
  du couloir 0 : `takeLane0Front` prend le verrou de tour du couloir 0 (`<projet>.turnlock`, info
  `{ integration, lane }`) à son prochain intervalle libre, au plus `waitMs`. Tant qu'il est tenu,
  aucun tour du couloir 0 ne démarre (un dispatch attend ou se met en file, une tâche prend un autre
  couloir, dont l'intégration attend le verrou d'intégration) : la tête ne bouge plus sous le contrôle
  de release. Tracé `lane_integration_front` (`held`, `waitedMs`), rendu dans le `finally` (seul notre
  propre verrou est retiré). Pause `retries` seulement si la tête bouge encore (un autre processus que
  les tours du couloir 0 a commité, la raison le dit) ou si le couloir 0 n'a laissé aucun intervalle
  libre en `waitMs` (la raison le dit, son verrou n'est jamais touché). Recette : cas 2, 4 et 5 de
  `_test_lane_integration_moving.mjs`.
- **Tâche de couloir au processus disparu : close d'elle-même** (0.200.0, question
  « Pourquoi [projet] a toujours un processus perdu d'affiché ? » : tâche tuée par
  le chef, restée « running » jusqu'à la reprise de CE couloir, alerte à chaque tour).
  `reapDeadLanes` (`lanes.mjs`) : tâche `running` dont le dispatch est mort (ou pid
  réutilisé, `laneTaskAlive`) ⇒ `recoverLane` (travail sur sa branche, tour clos dans le
  journal du couloir) + `lane_task` `interrupted` avec `cause` dans le journal principal ;
  jamais un couloir tenu par un autre processus vivant, rien n'est tué. Appelé à chaque
  tour du musicien (`dispatch.mjs`) et par le balayage du serveur (60 s,
  `ORCH_LANE_REAP_SWEEP_MS`, lecture seule sur la boucle, clôture dans `lanes.mjs reap
  <p>`). **Arrêter UNE tâche de couloir : `kill-stalled.mjs <p> --lane <n> [--reason …]`**
  (jamais `taskkill` à la main) : arbre tué, tâche close « arrêtée par le chef ».
  Recette : `_test_lane_dead_task_closed.mjs`. Redémarrage nécessaire pour le balayage
  seulement.
- Recettes : `_test_parallel_lanes.mjs` (série), `_test_lane_rules.mjs`, HTTP
  `lanes-queue` et `lanes-api`.
- **Pipelines dans un couloir** (0.115.0, P9, demande « Lances-led ») :
  détail au §12 du document de conception.
  - Une exécution **neuve** prend un couloir ≥ 1 libre, la copie principale
    en dernier et seulement propre (mode `pipeline` de `decide`) ; la règle
    `pipeline-engine` ne garde plus que la reprise d'une exécution commencée
    dans la copie principale.
  - Une réponse à une pause va au couloir de l'exécution
    (`pausedPipelineRuns`, avant le choix du couloir) ; plusieurs candidates
    sans `--lane` ⇒ 64.
  - Le moteur reçoit `cwd`, journal et `.pid` du couloir (`run.json.lane`) ;
    chaque étape recalcule le dossier du couloir. Livrer y écrit
    `changelog.d/<tâche>.md` (`FRAGMENT=`), jamais la version ni le
    CHANGELOG ; l'intégrateur fait la release.
  - Pause ⇒ couloir gardé, travail non commité ; « abandonner » ⇒ rien
    d'intégré, travail sur sa branche, couloir libéré.
  - Couloir d'un pipeline : `node_modules`, `.venv`, `venv` liés,
    `local.properties` copié (`provisionPipelineLane`) ; le reste par
    `lanes.copy` / `lanes.link`.
  - Registre des exigences fusionné par union à l'intégration seulement
    (`unionMergeArgs`). La tâche y écrit « à l'intégration » comme version
    (consigne `laneRule`) ; `applyFragments` y met la version attribuée
    (`fillRequirementVersions` : seule une dernière cellule qui nomme
    l'intégration sans X.Y.Z), sinon `_test_user_requirements.mjs` rougit
    toute intégration (constat du chef, 2026-11-28). Avant l'intégration
    (2026-12-17), ce même test lancé dans le couloir juge les lignes par
    `requirementRowsAsReleased` : tant qu'un fragment `changelog.d/` est en
    attente, « à l'intégration » est admis ; sans fragment (branche
    d'intégration, arbre de release) il est refusé. Recette :
    `_test_lane_changelog_rule.mjs` § 12. Dépendances du Routage : marqueur `lane_task`
    (`promptHash`, `turnEnd`).
  - Recette : `_test_lane_pipeline.mjs` (série).
- **orchestrateur-dev d'abord** (0.115.0, demande « orchestrateur-dev : il
  faut activer P9 ») : seule une instance de dev (`devOf`) fait tourner ses
  pipelines en couloir (`pipelineLanesInfo`, `PIPELINE_LANES_PILOT_ONLY`) ;
  tout autre projet garde ses exécutions de pipeline en série dans la copie
  principale (règle `pipeline-pilot`) sauf `"pipelineLanes": true` (entrée ou
  `defaults`, relu à chaque dispatch). Retour arrière : `"pipelineLanes":
  false` sur la dev. La prod reste à `maxParallel` 1. Recette :
  `_test_dev_pipeline_lanes.mjs` (série).

## Livraison : ligne de référence du CHANGELOG, tests sur l'arbre final (0.164.1)

Demande utilisateur (2026-11-05) : « corrige le problème de l'orchestrateur »
(un projet rougi deux fois par la livraison elle-même : en-tête `## [X.Y.Z]`
sans sa ligne `[X.Y.Z]: ./`, assemblage après les tests de la tâche).

- `scripts/changelog-links.mjs` (pur) : `withVersionLink`. **Tout code qui écrit
  un en-tête de version passe par lui** (`insertChangelogEntry`,
  `applyFragments`) : ligne au format de la dernière référence, à la place que
  donne l'ordre du fichier ; aucune si le projet n'a pas de référence de version.
  Livrer par le model : consigne et critère (`missingVersionLink`).
- `scripts/release-tree-check.mjs` : les tests dont le texte cite un fichier écrit
  par la release, le CHANGELOG, un fichier de version ou `package.json` tournent
  sur l'arbre final, avant le commit, sous le verrou de suite ; aucun lecteur =
  rien ne tourne. Rouge : pas de commit, fichiers de release remis, travail gardé
  (`deliverRelease`, option `treeCheck`) ; couloir : pause `release-check`, travail
  sur la branche. `lanes.releaseCheck` déclaré garde la priorité sur ce contrôle.
- Recette : `_test_release_tree_check.mjs`. Redémarrage inutile.

## File d'un musicien : tout couloir libre sert ; essaims (0.178.0)

Demande utilisateur (2026-11-13) : « Il faudrait que fable 5.2 se penche sur la
mise en parallele des process au sein d'un meme musicien, s'il peut l'ameliorer,
et introduire la notion d'essaim d'agents si ce n'est pas deja le cas. Il faut
toujours garder les pipelines, et les modeles assignes, et les respecter, tout
comme les prompts a toutes les étapes. » Étude, constats et décisions demandées :
`docs/PLAN-parallel-tasks-same-musician.md` §13.

- **File** (`scripts/lane-capacity.mjs`, `laneRoom` de `server.js`) : un musicien
  à couloirs n'est « occupé » que si AUCUN couloir ne peut prendre la tête de sa
  file (`laneCapacity`, `headRoom` : affinité, exécution en pause, pipelines hors
  couloirs, tâche seule, couloir qui attend une réponse). La fin d'une tâche de
  couloir (`system/lane_task` avec `turnEnd`) draine la file ; plusieurs couloirs
  libres ⇒ plusieurs têtes lancées (`ORCH_LANE_CHAIN_MS`,
  `ORCH_LANE_LAUNCH_GRACE_MS`). Sans couloirs (pas de git, `maxParallel` 1, chef) :
  règle d'avant, inchangée. **Toute nouvelle décision « ce musicien est-il libre
  pour sa file ? » passe par `laneRoom`**, jamais par `dispatchPidAlive` seul.
- **Une tête bloquée ne retient plus la file** (défaut du 2026-11-27 : couloir 1 libéré, la tête attendait
  le couloir 0 occupé (`--lane 0`), q-1795783626432-79ca sans couloir imposé ne partait pas ; relance à la
  main) : `nextRunnable` (pure) prend la première entrée qui n'impose rien (`canOvertake` : ni couloir, ni
  même tâche ou session, ni reprise d'exécution, ni retenue, ni tâche seule, ni mode double) et qu'un couloir
  libre peut prendre, quand la tête attend un couloir occupé ou est retenue. `overtakerIndex` de `server.js`
  (capacité lue une fois) l'applique dans `drainQueue`, `drainAttempt` et `sweepQueues`. Une tâche de couloir
  **interrompue** (`interruptedMarker` : récupération, libération) draine aussi (`isLaneEnd`).
- `dispatch.mjs` sans couloir libre et sans règle poste `noLane: true` : mise en
  file, jamais relancée aussitôt par le serveur.
- **Essaim** (`scripts/swarm.mjs`, seul écrivain de `logs/swarms/<e-…>.json`,
  **jamais édité à la main**) : les tâches d'UNE demande pour UN musicien, suivies
  en groupe (état de chaque membre, UN compte rendu final au chef, `source:
  swarm`). Un membre est une tâche ordinaire lancée par `launchTask`
  (`dispatch.mjs`) : pipeline de son projet, model de chaque case, prompt de
  chaque emplacement. **`swarm.mjs` ne construit jamais de drapeau de model, de
  fournisseur, de pipeline ni « hors pipeline »** ; un membre qui porte un champ
  de `FORBIDDEN_FIELDS` est refusé (64). Ne pas y ajouter d'appel à un model.
  - Entrées : Dispatcher du Routage (`registerFromRoutage`, `system/swarm_start`,
    `dispatch.json.swarms`) ; `node scripts/swarm.mjs launch <projet> --file
    <taches.json>` (`[{titre, demande, ressources?}]`, 2 à 8), `list`, `show`,
    `sweep`, `close`. Clôture : `swarm.mjs sweep` détaché à la fin de chaque tour
    (`dispatch.mjs`), et balayage du serveur (`ORCH_SWARM_SWEEP_MS`).
  - Interrupteur : levier `swarm` (`pipeline-enforce.mjs tuning swarm on
    [<projet>]`), coupé par défaut ; coupé = rien d'enregistré, consigne de
    Découper inchangée, `launch` refusé (64).
  - `GET /api/swarms` (lecture seule). Aucun affichage dans le dashboard ni
    l'app pour l'instant.
- **Ressources déclarées** : l'étape Découper peut rendre `ressources` (liste
  fermée `DECLARED_RESOURCES` de `lane-rules.mjs`), validée par
  `validateUnitTasks`, portée par `launchTask --ressources`.
- **Contrôle de release des couloirs de ce dépôt** : `--timeout-min 55` dans
  `lanes.releaseCheck` (le défaut de 25 min de la ciblée arrêtait chaque
  intégration qui touchait `server.js`).
- **État réel en prod (2026-11-13)** : les pipelines ne tournent en couloir que
  pour la dev (`pipeline-pilot`) ; un essaim sur un autre projet en service
  avance donc un membre à la fois tant que `pipelineLanes` n'y est pas posé
  (décision de l'utilisateur, D1 du §13.4).
- Redémarrage nécessaire (file, `/api/swarms`) ; `dispatch.mjs`, le moteur et
  `swarm.mjs` sont actifs tout de suite.
- Recettes : `_test_lane_queue_drain.mjs` (instance privée, série),
  `_test_swarm.mjs` (série), HTTP `swarms-api`.

## Tâche de couloir terminée sans intégration : le chef est réveillé (0.205.0)

Décision utilisateur (2026-11-24) : « oui » (deux lots disparus sans prévenir personne : l'un en échec
au contrôle de release, seulement inscrit dans `unintegrated.json` ; l'autre coupé par un redémarrage).

- Le résultat d'un tour de couloir est dans le journal du couloir, que le serveur ne lit pas : seul le
  marqueur `system/lane_task` du journal principal signale la fin. `scripts/lane-end-wake.mjs` (pur) en
  fait un réveil du chef (`scheduleConductorWake`, lecture des journaux de `server.js`) quand la tâche
  finit SANS intégration : intégration en pause (contrôle de release, commit de version, conflit, copie
  principale modifiée, tour en échec…), tour coupé ou interrompu (processus disparu, redémarrage), tour
  en échec sans modification. Réveil ✕ : cause, branche et diff conservés, commande de reprise
  (`dispatch.mjs <projet> "Reprends la tâche …" --source chef --callback chef`). Toute tâche de couloir,
  avec ou sans `--callback` ; jamais un arrêt volontaire (`stopped_by`), jamais une fin intégrée, une
  question ou « rien à intégrer » après un tour réussi. Clé stable : un marqueur relu ne réveille pas
  deux fois. La carte « [INTÉGRATION EN PAUSE] » reste.
- **Tout marqueur de fin de couloir passe par `laneEndMarker` / `interruptedMarker` de `lanes.mjs`**
  (titre, branche d'intégration, diff, chaîne de réveils `wakeGen` gardée dans la tâche).
- Hors champ : un tour de la copie principale (couloir 0) mort sans `result`.
- 0.219.0 : la fin du TOUR (avant l'intégration) réveille déjà le chef qui attend la tâche, avec le compte
  rendu (`system/lane_turn_end`, `laneTurnEndMarker`, `scripts/report-wake.mjs`) : voir
  [turns-queue.md](turns-queue.md), « Un compte rendu ne reste jamais silencieux ».
- Redémarrage nécessaire (lecture des journaux du serveur) ; les marqueurs sont écrits tout de suite.
- Recette : `_test_lane_end_wake.mjs`.
