# Mandatory pipelines: observation, harness, engine, entries, full Development, rollout, no keyword routing

Page of the orchestrator's development notes, split out of `CLAUDE.md` (2026-11-26). Read it when touching pipeline-engine.mjs, the gate in dispatch.mjs, classification or the TDD Development pipeline. `CLAUDE.md` keeps the rules that apply to every turn and the index of these pages.

The sections below were moved verbatim from `CLAUDE.md`, in their original language and order; each heading keeps the version that introduced it.

## Pipelines — phase 1 : observation (0.41.0)

Demande utilisateur : « Il faut que toute entree dans l'orchestrateur passe par
les pipelines decides dans la page Models ». Plan et décisions :
`docs/PLAN-pipeline-enforcement.md`.

- **Rien n'est imposé** pour l'instant. Chaque entrée est journalisée dans
  `logs/pipeline-observe.ndjson` par `scripts/pipeline-observe.mjs`. Depuis
  0.66.0, le journal ne garde que le **choix explicite** (`explicitChoice` :
  préfixe, entrée système). Il n'y a plus aucun classifieur à règles ; le reste
  est « à classer » par le model (voir « Aucun routage par mots-clés »).
  - Les entrées : `/api/dispatch` (dashboard ou Android × chef, @mention,
    musicien), `dispatch.mjs` hors serveur (`dispatch-cli`, appelant déduit du
    cwd), réveil, relais dans les deux sens, notify, session neuve, **terminal
    interactif** (une ligne validée = une entrée), et un filet de sécurité dans
    `spawnDirectDispatch`.
  - **Inclassable = Discussion** (règle utilisateur) : c'est une consigne du
    model de classement depuis 0.66.0.
- **Une entrée n'est comptée qu'une fois** : l'identifiant d'observation voyage
  dans la file, le pool et le corps du POST de `dispatch.mjs` (`obsId`), puis
  jusqu'au tour (`ORCH_OBS_ID`). `dispatch.mjs` le retire de son environnement :
  sinon l'outil Bash du chef en hériterait et ses dispatches ne seraient plus
  observés.
- **L'observation ne bloque jamais un dispatch** : import dynamique et try/catch
  dans `dispatch.mjs`, `observeEntry()` qui avale ses erreurs côté serveur.
- Lecture : `GET /api/pipeline-observe?n=`, et le panneau « Observation » de la
  page Models.
- **Étapes action / jugement** (`JUDGE_STEPS`, `scripts/model-pipelines.mjs`).
  - NVIDIA et OpenRouter n'ont pas encore de harnais d'agent
    (`AGENT_HARNESS = false`). Ils restent visibles, mais grisés « 🔧 outillage
    en construction » sur une étape d'action, et le serveur répond 409.
  - Passer `AGENT_HARNESS` à `true` seulement quand la phase « Outillage » est
    livrée (codex et OpenRouter, passerelle Responses → chat pour NVIDIA ;
    voir le plan §2.7).
- Projet pilote dédié : `pipelineLab` (`I:\Dev\pipelineLab`, `npm test`), le
  seul projet où les phases suivantes seront mises en service d'abord.
- **Décision Q9 (0.42.0)** : quand la classification hésite entre léger et
  complet pour du développement, le mode est **léger**. Depuis 0.66.0, c'est une
  consigne du model de classement (`classificationPrompt`).
- **Lacunes (0.42.0)**. Règle utilisateur : « si il manque des taches, ou une
  etape ne peut pas etre classee en une tache precise, il faut remonter
  l'information en proposant une solution ».
  - **Détection (0.66.0) : par le model, jamais par mots.** `detectGap()`
    n'existe plus.
    - Le model de classement renvoie `lacune` (une phrase de proposition) pour
      une demande d'action qu'aucun pipeline ne couvre. `dispatch.mjs`
      l'enregistre (`entry: 'signalement'`, clé `model:<hash>`).
    - Le Routage du chef (Classifier « lacune ») le fait par
      `emitRoutingGap`.
    - Un signalement explicite passe par `POST /api/pipeline-gaps`.
    - Une lacune acceptée complète la **description** des pipelines lue par le
      model (`classifierChoices`). Elle n'apprend plus aucun mot-clé
      (`classifierExtras` supprimé).
  - **Lecture et décisions** :
    - `GET /api/pipeline-gaps` regroupe les signalements par clé ;
    - les décisions vont dans `model-routing.json` (`gapDecisions`) ;
    - **Accepter** écrit l'ajout dans `custom` (pipelines, steps, variants,
      attach), appliqué par `applyCustom()` de `model-pipelines.mjs`. Le
      fichier versionné n'est jamais touché.
  - **Notification** : une seule fois par lacune au chef (`source:
    'pipeline-gap'`), par `observeEntry` ou par un balayage toutes les 60 s
    pour celles vues par `dispatch.mjs`. Au démarrage, ce qui est déjà connu
    n'est pas re-signalé.
  - **Signalement explicite** : `POST /api/pipeline-gaps`, proposition
    validée (`kind`, identifiants en slug).
  - Recettes : `_test_pipeline_gaps.mjs`, HTTP `pipeline-gaps`, navigateur
    `gaps-view`.
- Recettes :
  - `_test_pipeline_observe.mjs` : vraies demandes du fleet, terminal, câblage
    de chaque entrée, vrai `dispatch.mjs` ;
  - HTTP `pipeline-observe` ;
  - navigateur `observe-view` et `models-harness`.

## Pipelines obligatoires — phase 2 : outillage NVIDIA / OpenRouter (0.47.0)

Demande utilisateur (2026-10-09) : « est-ce que l'on utilise les pipeline
specifies plutot ? Sinon, il faut faire en sorte que ces pipelines soient
obligatoirement utlises. » Les phases 2 à 7 de `docs/PLAN-pipeline-enforcement.md`
sont lancées dans l'ordre. Ce paragraphe décrit la phase 2. L'état et la phase
suivante sont tenus dans le plan.

- **codex = harnais unique hors Claude.** Usage : `dispatch.mjs <p> "<demande>"
  --provider nvidia|openrouter --model <éditeur/model>`.
  - Le model est toujours explicite : sans lui, exit 64, sauf
    `nvidiaModel` / `openrouterModel` dans le projet.
  - Erreur d'API → `fallback_refused` + `error_model_unavailable` (pause,
    décision n° 8), aucun repli.
- **OpenRouter** : en direct, en Responses.
  - La clé (`.env`) va seulement à ce fils, via `env_key`.
  - `ORCH_OPENROUTER_BASE_URL` sert aux tests.
- **NVIDIA** : passerelle `scripts/responses-gateway.mjs`
  (`mountGatewayRoutes`, routes `/api/llm-gateway/nvidia[-web]/v1/…`).
  - Boucle locale seulement ; jeton `derivedToken(root, 'gateway')`
    (`scripts/local-secret.mjs`, secret `.orchestrateur-secret`, gitignoré).
  - Clé NVIDIA côté serveur seulement.
  - **NVIDIA est appelé sans flux** : en flux, kimi-k3 laissait fuir ses jetons
    de modèle.
  - **NVIDIA est appelé avec le « thinking » coupé** (0.47.1,
    `extraBody: {chat_template_kwargs: {thinking: false}, temperature: 0.6,
    top_p: 0.95}`) : sinon kimi-k3 dégénère dès le deuxième tour d'outils.
  - Messages assistant consécutifs fusionnés ; outils « namespace » et
    `web_search` natif retirés ; `web_fetch` servi par la passerelle si le
    projet a droit au web.
  - `ORCH_GATEWAY_UPSTREAM_NVIDIA` sert aux tests.
- Clé et jeton exclus des commandes du model : motifs par défaut de codex, plus
  `shell_environment_policy.exclude`.
- Bac à sable selon les `allowed-tools` : `-s read-only` sans Edit, Write ni
  Bash. Le bac à sable Windows `elevated` vient du `config.toml` du poste : sans
  lui, chaque commande passe par le relecteur automatique de
  `--approve-for-me`, qui appelle le même fournisseur.
- `AGENT_HARNESS` vaut true pour nvidia et openrouter. La règle « en
  construction » reste disponible.
- **Dispatch serveur pas encore redémarré** : la route de la passerelle n'existe
  pas. Un tour `--provider nvidia` échoue alors en `fallback_refused`
  (passerelle 404). OpenRouter marche sans redémarrage.
- **Disponibilité NVIDIA** (2026-10-09) : la cascade du failover est presque
  morte (n° 2 et n° 4 retirés, n° 3 en 500, n° 1 kimi-k3 très lent). Voir le
  plan, §2.7.
- Recettes :
  - `_test_responses_shim.mjs` (bout en bout réel avec faux fournisseurs).
    Depuis 0.73.1, son bac à sable `harnais-*` est supprimé à chaque sortie,
    et codex y reçoit un `TEMP` privé : un `CODEX_HOME` neuf obtenait sinon
    l'écriture sur tout `%TEMP%` (nouveau SID de capacité à chaque exécution),
    et la première commande ralentissait d'exécution en exécution ;
  - HTTP `harness-nvidia`.

## Pipelines obligatoires — phase 3 : le moteur (0.48.0)

Suite de la demande du 2026-10-09. Plan : `docs/PLAN-pipeline-enforcement.md`.

- **Mise en service** : `model-routing.json` → `enforcement {projects,
  pipelines}`, relu à chaque dispatch.
  - Écriture par `node scripts/pipeline-enforce.mjs on|off <projet>` ;
    `off --all` est le retour arrière.
  - Lecture : `GET /api/pipeline-enforcement`.
  - En service : **pipelineLab**. Pipelines en service : `discussion`, `dev`
    (léger ; le mode complet arrive en phase 4 et tourne en léger d'ici là,
    avec une note).
- **Porte** : `dispatch.mjs`, avant toute écriture, sur un projet en service :
  - une demande sans `--pipeline` est classée (`classify` de
    pipeline-observe) ;
  - un pipeline pas en service donne un tour ordinaire, avec la trace
    `pipelineBypass` et `system/pipeline_bypass` ;
  - `--model` / `--second-model` sont refusés (64) ;
  - un dispatch lancé depuis le tour d'un musicien (`ORCH_TURN_PROJECT`, posé
    dans l'env de chaque tour, et pas le chef) est refusé (65) ;
  - depuis une étape (`ORCH_TURN_STEP`), tout dispatch est refusé (65) ;
  - `--hors-pipeline "raison"` : tour ordinaire, tracé.

  Limite connue : un musicien qui efface ces variables échappe au refus n° 2
  (même niveau que `sameOriginOnly`). Les tours d'étape, eux, exigent un jeton.
- **Moteur** : `scripts/pipeline-engine.mjs` (`runPipeline`), après la file.
  - `logs/runs/<run>/run.json` (état ; reprise par `--pipeline-resume` ou par
    « continuer » si l'exécution est en pause), plus un log par étape
    `<nn>-<étape>.jsonl`.
  - Artefacts : `<projet>/.orchestrateur/runs/<run>/`, exclus de git (ajout
    à `.git/info/exclude`).
  - Côté musicien, **un seul tour** : `user_prompt.pipeline` (étapes, cases,
    models), `system/pipeline_*` (frise, `pipeline_progress` toutes les
    30 s), puis UN result, ou une pause (texte synthétique + result
    `NEEDS_USER_INPUT`).
  - **Arrêt volontaire** (`kill-stalled.mjs`, avec ou sans `--lane`) :
    l'arrêt est inscrit dans le dossier de l'exécution (`stop.json`,
    `markRunStop`) AVANT de tuer ; `closeStoppedRun` la clôt « abandoned »
    (`abandonedBy: 'arrêt'`, `closed.cause` « arrêtée par le chef — motif »),
    sans pause ni question. Le balayage des orphelines respecte la même marque.
    Si le processus survit à l'attente de 10 s de `kill-stalled`, c'est ce
    balayage (ou le tour suivant) qui clôt l'exécution grâce à `stop.json` ;
    ce chemin n'a pas de `cwd` : les commits provisoires d'une Revue groupée ne
    sont PAS remis dans l'arbre de travail, contrairement à la clôture directe
    par `kill-stalled` (sans `--lane` ; l'arrêt d'un couloir ne passe pas de
    `cwd` non plus).
  - **Exécution orpheline** (0.114.0) : `running` avec un `pid` mort
    (plantage, redémarrage) ⇒ `reclaimOrphanedRun` la met en pause
    `orphaned` (question claire, `system/pipeline_orphaned`, **sans** result :
    ni drain ni réveil), reprise à l'étape interrompue. Appliqué par
    `--pipeline-resume`, « continuer » et le départ d'une nouvelle exécution
    (fini `interrupted` sans reprise). Recette : `_test_orphaned_run.mjs`.
    Orpheline depuis plus de 24 h ⇒ ne retient plus la file (`staleOrphan`
    de `queue-requeue.mjs`, 0.217.2) ; exécution d'un couloir libéré : jamais
    relancée par `infra-retry.mjs` (`laneReleased`), close par `close-run.mjs`
    sans toucher à git. Recette : `_test_orphan_hold_release.mjs`.
  - **Message joint à une reprise** (0.114.2, « Corriger la cause ») : le
    texte d'une reprise (`--pipeline-resume <run> "<texte>"`, `[CHEF_ANSWER]`,
    « continuer … »), sauf simple décision (`resumeMessage`), va tel quel dans
    `run.json` (`resumeMessages`) et dans les consignes de l'étape reprise,
    de ses nouveaux essais et des suivantes (`resumeMessagesBlock`). Trace
    `system/pipeline_resume_message`. Recette : `_test_resume_message.mjs`.
  - **Artefact = travail** (0.114.3, « corriges les tests qui font que ca
    bloque ») : `checks.artefactIsWork` (Données › Présenter) juge l'étape sur
    son artefact et ses sections, jamais « aucune modification ». Un marqueur
    « rien à faire » combiné à des sections : consigne et refus les nomment
    (`nothingHint`). Recette : `_test_presenter_artefact.mjs`.
- **Étape** : `dispatch.mjs --pipeline-step <run>:<clé> --pipeline-session
  <groupe>`, avec `ORCH_STEP_TOKEN`.
  - La clé vaut `<n>-<étape>`, avec n = `padStart(2)` du nombre d'étapes :
    3 chiffres dès la 100ᵉ. Les validateurs (`dispatch.mjs`, `STEP_KEY_RE`)
    acceptent de 2 à 6 chiffres depuis la 0.64.1. Recette :
    `_test_step_key_3digits.mjs`.
  - Le jeton est signé par HMAC (`derivedToken(root, 'pipeline-step')`). Il
    est vérifié (run, clé, projet, model, ou second pour une branche double)
    puis retiré de l'env.
  - Case avec un second : l'étape tourne via `runDual`, dans le log de
    l'étape. Avant une action en mode double, un commit de point d'étape est
    fait ; tout commit postérieur au départ est replié (`reset --soft`) avant
    Livrer.
- **Critères** : `checkCriteria`, voir la liste du CHANGELOG 0.48.0. Les
  commandes viennent du `.orchestrateur/pipeline.json` versionné du projet.
  - Un essai refusé est annulé (empreintes `git hash-object -w`).
  - Limites : `LIMITS`, réglables en test par `ORCH_PIPE_*`.
- **Fake claude** : `FAKE_CLAUDE_PIPELINE=1` joue chaque étape ;
  `FAKE_PIPE_BAD=<étape>[:n]` triche, `FAKE_PIPE_REVIEW=problemes[:n]`.
- Recettes :
  - `_test_pipeline_engine.mjs` (62 contrôles, vrai dispatch) ;
  - HTTP `pipeline-run`, `pipeline-bypass`, `pipeline-unavailable` et
    `pipeline-limit-notice` (le fixture omega devient un dépôt git) ;
  - navigateur `run-timeline`.
- **Redémarrage nécessaire** pour les routes, le journal (`turn-core.js`) et
  le nettoyage de l'env du serveur. Le moteur et la porte (`dispatch.mjs`)
  sont actifs tout de suite.

## Pipelines obligatoires — phase 5 : toutes les entrées branchées (0.52.0)

Suite de la demande du 2026-10-09. Plan : `docs/PLAN-pipeline-enforcement.md`.

- **Classement** : `scripts/pipeline-classify.mjs` (`classifyEntry`), appelé
  par la porte de `dispatch.mjs` pour toute demande sans choix explicite.
  - Il utilise le model de la case `routage.classifier`, tout fournisseur
    depuis 0.53.0.
  - Sortie JSON validée (pipeline, mode, nature d'une demande de dev,
    lacune), avec une nouvelle tentative. **Plus aucun repli par règles
    depuis 0.66.0** : voir « Aucun routage par mots-clés ».
  - Chaque décision ou échec est tracé dans `logs/pipeline-classify.ndjson`.
- **Aucun tour hors pipeline** sur un projet en service. Un pipeline pas
  encore en service donne une Discussion, avec
  `classification.notInService` et une note. Seule sortie :
  `--hors-pipeline`.
- **Refus visibles** : les refus du moteur avant le départ écrivent
  `user_prompt` et `result/error_pipeline_refused` dans le log du musicien.
- **Sélecteur** : `#composer-pipeline` (dashboard) et `PipelineChoice`
  (Android). Le corps `/api/dispatch` reçoit `pipeline` et `pipelineMode`.
  - Côté serveur : `pipelineOptsFrom()`, `pipelineArgs()` et
    `withPipelinePrefix()`.
  - Le choix suit l'accès direct, l'@mention, la file, `spawnDirectDispatch`
    et la session neuve.
  - Vers le chef, il devient un préfixe `/dev /complet`.
- **Session neuve** sur un projet en service : `spawnDirectDispatch`, puis
  202 `{pipeline: true}`, sans sidecar.
- **Terminal routé** : `enforcement.terminal`, réglé par `pipeline-enforce.mjs
  on|off --terminal`, et désactivé par `off --all`.
  - Module `scripts/terminal-route.mjs` (`TerminalRouter`,
    `discussionArgs`, trames OSC `OrchRoute`).
  - Le serveur retient chaque ligne sans choix explicite, la fait classer par
    le model (0.66.0, `toClassify`) et la transmet si c'est une Discussion.
    Sinon, ou en cas d'échec du classement, il envoie `route-confirm` et
    attend `{type:'route', id, action: run|discuss|cancel, project?}`.
    `!`/`#` et les préfixes restent décidés sans model.
  - La lecture seule s'applique au **prochain lancement** du claude central.
  - Aucun client du dashboard n'ouvre `/ws/pty` aujourd'hui : le protocole
    est servi et testé, mais il n'y a pas d'interface.
  - Doublure de test : `ORCH_CENTRAL_CMD` (JSON `[exe, …args]`), posée par
    l'instance de régression.
- Fake claude : `[CLASSIFY]`, `FAKE_CLAUDE_CLASSIFY`,
  `FAKE_CLAUDE_CLASSIFY_LOG` et `--orch-fake-interactive`.
- Recettes :
  - `_test_pipeline_entries.mjs` ;
  - HTTP `pipeline-all-entries` et `terminal-routing` ;
  - navigateur `composer-pipeline` ;
  - Android `testDebugUnitTest`.
- **Redémarrage nécessaire** pour le serveur : sélecteur transmis à la file
  et à l'@mention, préfixe vers le chef, session neuve, terminal. Le
  classement par model et la règle « aucun tour hors pipeline » sont dans
  `dispatch.mjs` : ils sont actifs tout de suite.

## Aucun routage par mots-clés (0.66.0)

Demande utilisateur (2026-10-10) : « Ce n'est pas une recherche de mot qui
pourra faire un routage efficace, c'est une recherche de sens que seul un
modele peut faire ». **Toute décision de routage ou de classement est prise
par le model de la case `routage.classifier`.**

- **Supprimés** :
  - le classifieur `règles-v1` (`RULES`, `QUESTION_START`, `ACTION_REQUEST`,
    `MEDIA_VERB`, `HEAVY`/`LIGHT`, `classify`) ;
  - le repli par règles de `classifyEntry` ;
  - `detectGap` et `significantWords` ;
  - les mots-clés appris des lacunes (`classifierExtras`, `keywords`) ;
  - `devKind` (nature d'une demande de dev) ;
  - `isDeliveryFix` (tri d'un constat de revue) ;
  - les regex de variantes média ;
  - le classement par mots du terminal routé ;
  - les mots d'arrêt (`STOP_WORDS`) de `src/interrupt_policy.mjs`.
- **Gardés**, car ce sont des choix explicites et non des recherches de mots :
  - les préfixes `/dev /complet /discussion…` (`explicitChoice`) ;
  - les drapeaux `--pipeline`, `--mode` et `--kind` ;
  - les entrées système (réveil, relais, notify → Routage) ;
  - `!`/`#` du terminal ;
  - la commande `!interrupt` ;
  - les réponses aux menus des pauses (« continuer », « accepter »…) ;
  - les identifiants d'exécution cités (`RUN_ID_RE`) ;
  - les sentinelles `NEEDS_USER_INPUT` / `NEEDS_CHEF_INPUT`.
- **Échec du model** (case vide, model indisponible, réponse invalide deux
  fois) : `classifyEntry` renvoie `{ failed }`. `dispatch.mjs` écrit alors une
  pause (`NEEDS_USER_INPUT`) et **garde la demande** dans
  `logs/<projet>.a-classer.json`. Réponses possibles :
  - « continuer » : nouvel essai ;
  - un préfixe seul, comme « /dev /léger » : appliqué à la demande gardée ;
  - « abandonner » : la demande est oubliée.

  Jamais de repli lexical. Pour une variante média, l'exécution se met en
  pause `classifier`.
- Recette : `_test_no_lexical_routing.mjs`. Elle fait un scan statique des
  modules et vérifie, avec le vrai dispatch, la pause sans perte de message,
  la nature, la variante et la lacune par le model. Les suites d'observation,
  de lacunes et d'entrées ont été réécrites dans ce sens.

## Pipelines obligatoires — phase 7 : mise en service générale (0.56.0)

- **En service** : 20 projets sur 33, le chef en Routage, le terminal routé.
  Le tableau nominatif est local : `logs/pipeline-onboarding.md` et `.json`.
  Le dépôt est public : n'y écrire **aucun nom de projet privé**.
- **Intégrer un projet** : `scripts/pipeline-onboard.mjs --plan <plan.json>
  [--dry-run] [--apply]`.
  - Le plan contient les commandes de test **vérifiées vertes**.
  - Éligibilité : git à la racine, suite verte, arbre propre, pas de tour en
    cours.
  - `.claude/` : non suivi ⇒ `.git/info/exclude` ; réglages suivis ⇒
    `skip-worktree`.
  - `pipeline.json` : un commit dédié, sans push ; il reste local pour une
    branche divergée.
- **`isLocalOnly`** (moteur) : `.claude/` et les artefacts d'exécution ne
  comptent ni pour l'arbre propre, ni pour les empreintes, ni pour « rien à
  livrer ». Une livraison qui les commiterait est refusée.
- **`isFleetNotes`** (moteur, 0.247.5) : le `TODO_LIST.md` de la racine (notes du
  musicien, mises à jour à chaque tour) ne compte pas pour la précondition
  « arbre propre » (`uncommittedFiles`, `needs.clean`), pour l'arbre propre (et ce qui en dérive), pas pour les
  empreintes ni « rien à livrer » : contrairement
  à `isLocalOnly`, sa livraison n'est pas refusée. Voir turns-queue.md.
- **Relevé** : `scripts/pipeline-health.mjs` (`computeHealth`),
  `GET /api/pipeline-health` (cache de 30 s, `?refresh=1`), panneau
  « 📈 Mise en service » de la page Models.
  - Il compte, depuis `enforcement.generalSince` : exécutions, hors
    pipeline, tours ordinaires, refus du moteur, refus de la porte
    (`logs/pipeline-gate.ndjson`, écrit par `gateDie` de `dispatch.mjs`),
    pauses.
  - Il calcule les jours complets sans contournement, avec un critère de
    7 jours.
- **Retour arrière** : `pipeline-enforce.mjs off <projet>`, `off --chef`,
  `off --terminal`, `off --all`. Détail dans le plan, « État livré de la
  phase 7 ».
- Recettes : `_test_pipeline_onboard.mjs`, HTTP `pipeline-health`,
  navigateur `health-view`.

## Pipelines obligatoires — phase 4 : Développement complet (0.49.0)

- **Plan complet** (`devCatalog`, `planSteps`) : Comprendre → Concevoir →
  Liste de tests → `@loop` → Revue → Livrer.
  - `@loop` lit `tests.md` (`parseItems`) et insère `rouge, vert, refactor,
    @check` pour le premier item non coché. `@check` coche cet item
    (`checkItem`) : c'est le moteur qui coche, jamais le model.
  - La boucle se termine quand la liste est vide.
  - L'item voyage dans le prompt (`ITEM=<n>: …`) et dans les événements
    (`pipeline.item`).
- **Critères** :
  - `plan.md` : au moins deux sections `##` ;
  - `tests.md` : au moins une case `- [ ]`, et au plus `LIMITS.items` (15) ;
  - **0.61.0** (décision « c+d ») : chaque case ouverte annonce
    `(tests: N)`, avec N de 1 à `LIMITS.testsPerItem` (2 par défaut,
    `ORCH_PIPE_TESTS_PER_ITEM`). Une case sans déclaration ou au-delà du
    plafond est refusée, avec un message qui demande de redécouper.
    - Même règle pour les entrées de `revue.json` en mode complet, qui
      deviennent des cases `(revue)`.
    - Recette : `_test_tests_per_item.mjs`.
    - **0.62.0, vérification après coup** (`scripts/item-tests.mjs`,
      `checkItemTests`) : un test = une déclaration de cas de test (JS
      `test(`/`it(`, Python `def test_`, Kotlin/Java `@Test`, Go
      `func Test`). Le compte par fichier de test est pris au début de
      l'item (`state.itemTestBase`). Les tests de l'item sont la somme des
      hausses par fichier. Contrôle en 4a (seule étape qui écrit des tests),
      DEJA_COUVERT compris : un dépassement refuse l'essai avec « … doit être
      redécoupé ». Contrôle de nouveau avant de cocher (`@check`) : un
      dépassement met en pause (`item_tests`), sans jamais cocher. Un item
      sans déclaration ou commencé avant 0.62.0 est signalé, pas refusé.
      `pipeline_item_done.tests` porte `{declared, written}`. Recette :
      `_test_item_tests.mjs` (faux claude `FAKE_PIPE_ITEM_EXTRA_TESTS`,
      `FAKE_PIPE_DECL=two`).
    - La livraison par item (c) viendra dans une étape suivante.
  - 4c : tests inchangés et suite verte. Avec `RIEN_A_REFACTORER`, aucune
    modification n'est permise. 4c est sautée (`skipped`, motif écrit) si 4b
    a changé moins de `refactorMinLines` (10) lignes (`lineDelta`).
- **Item déjà couvert** (décision utilisateur Q10 « A », 0.50.0). Un 4a dont
  le test passe d'emblée est accepté (`covered`) si :
  - `rouge.md` contient `DEJA_COUVERT` ;
  - seuls des tests ont changé ;
  - toute la suite passe.

  4b et 4c de cet item sont retirées du plan et tracées `skipped` avec leur
  motif. L'événement `pipeline_item_covered` est écrit, et la Revue reçoit la
  liste `coveredItems`. Sans `DEJA_COUVERT`, le refus strict s'applique, avec
  l'indication.
  - **0.57.2** : la règle vaut aussi en **mode léger**, sans item ; c'est
    alors la demande qui est déjà couverte, et 4b est sautée.
  - La déclaration exige une **preuve vérifiée** (`coveredProof`) : commit
    existant, ou fichier de production `fichier[:ligne]` existant.
  - Un refus de forme d'une déclaration honnête (preuve absente, test non
    réécrit) ne compte pas dans la limite, une fois par étape
    (`pipeline_retry_not_counted`).
  - Livrer et le résultat final la mentionnent.
  - Les étapes du catalogue qui réutilisent le critère `rouge` (Incident)
    n'acceptent pas `DEJA_COUVERT`.
  - À la précondition « base verte », `classifyTestFailure` signale à part un
    échec d'environnement (réseau, délais : `cause: environment`).
  - Recette : `_test_pipeline_covered.mjs`.
- **Durée active** (0.50.0) : la limite compte `activeMs` (cumul des sessions
  d'exécution), jamais le temps passé en pause.
- **« continuer » après une limite** (0.50.0) :
  - `state.pausedLimit` est gardé ;
  - à la reprise, `state.budgets[items|duration|review]` accorde UNE
    allocation de plus, de la même taille ;
  - l'événement `pipeline_limit_extended` est écrit.

  Les valeurs de `LIMITS` restent celles décidées par l'utilisateur (n° 5).
- **Revue** : elle ne relève jamais l'absence de version, de CHANGELOG ou de
  ligne d'exigence. C'est l'étape Livrer qui les ajoute et les fait vérifier.
- **Constats non testables** (retour utilisateur, 0.50.1). La Revue rend
  `items` (comportements) et `hors_tdd`. Depuis 0.66.0, ce tri est celui du
  model de la Revue seulement : `isDeliveryFix`, qui retriait par mots-clés, a
  été supprimé.
  - **Depuis 0.65.0, ils bloquent la livraison** (voir ci-dessous) : ils ne
    vont plus à Livrer. Une étape `vert` de correction (`reviewItems`,
    `state.fixGroup`) les corrige, puis l'item est relu de nouveau.
    `state.deliveryFixes` ne sert plus qu'aux exécutions en pause d'un ancien
    moteur.
  - Ils ne deviennent jamais un test et ne consomment pas la limite de tests.
    Ils comptent pour un tour de revue.
  - Livrer ajoute **d'office** la ligne du registre des exigences.
- **Tout défaut détecté bloque la livraison et est rapporté aussitôt** (0.65.0,
  règle utilisateur du 2026-10-10 : « tout problème détecté doit bloquer une
  livraison et être rapporté immédiatement ») :
  - **Aucun seuil de gravité** : P1, P2, P3, constat de doc, de registre ou de
    CHANGELOG, critère non rempli, test rouge, scan. L'audit corrige et
    re-vérifie toutes les failles, y compris basses. En Rédaction, une
    correction listée par la relecture ne peut pas être sautée par
    `RIEN_A_METTRE_EN_FORME` (critère `applies`).
  - **Rapport** (`reportDefects`) : événement `system/pipeline_defect`
    (projet, exécution, étape, item, gravité, description) dans le log du
    musicien, et `/api/notify` au chef (`source: 'pipeline-defect'`). C'est
    attendu (`await`) au moment même de la détection :
    - Revue ;
    - essai refusé ;
    - failles de l'audit ;
    - points restants d'une boucle ;
    - scanner en erreur ;
    - suite rouge en précondition.
  - Livraison : un commit d'item seulement après une Revue sans aucun défaut.
    En léger, le constat de doc renvoie à `vert` puis `revue`. Une Revue
    « problèmes » sans rien de listé est refusée.
  - **« accepter »** (`dispatch.mjs`, `o.acceptDefects`) : seule autre façon
    de livrer.
    - Pause `review` ou `items_blocked` (items mis de côté pour la revue) :
      `state.acceptReview`.
    - La Revue suivante de cet item (ou de l'exécution) est remplacée par
      `pipeline_defect_accepted`. Les défauts vont dans
      `state.acceptedDefects`, que Livrer reçoit pour le CHANGELOG
      (problèmes connus).
  - Frise : `turn-core.js` (`p.defects`) et `activite.js` (`.jt-defects`).
  - Recette : `_test_defect_blocks.mjs`.
- **Messages de pause** (0.50.1) : `pauseForLimit` et `pauseForModel`
  construisent un texte clair (`pauseText`, `progressText`, `plainStep`) :
  - ce qui s'est passé ;
  - l'avancement chiffré ;
  - les quatre réponses et leur effet concret ;
  - la recommandation.

  La ligne `NEEDS_USER_INPUT` liste les réponses et la recommandation, sans
  aucun jargon (4a/4b, critère, commande). Le chef reçoit le texte complet.
- **Réponses à une pause** (`answerPausedRun`, détectées par `dispatch.mjs`) :
  - « continuer » reprend ;
  - « abandonner » et « simplifier » closent l'exécution (`abandoned`) et
    listent les modifications restées ;
  - « changer le model » dit la case à changer et reste en pause.

  Chaque tour de réponse écrit un message assistant : l'état du musicien se
  lit sur le dernier texte du tour.
- **Revue en complet : par item** (0.63.0, décision « c+d », partie c ;
  `scripts/item-review.mjs`). Le plan complet n'a plus de Revue globale.
  - `@check` insère `revue` dès que le groupe de l'item n'a plus de case
    ouverte (`groupReady`), avec `state.reviewGroup`.
  - `diff.patch` = `treeDiff(arbre au début du groupe, arbre actuel)`. Les
    arbres sont pris par `worktreeTree`, avec un index privé
    `logs/runs/<run>/item-review.idx`. Repli sur le diff complet, signalé
    dans la consigne.
  - Un défaut devient la case `(revue item N)`, insérée après le groupe N
    (`insertAttachedCases`). Les autres items ne sont pas relus de nouveau.
  - Tours comptés par item : `itemReviewRounds`, `itemReviewBudgets` pour
    « continuer ».
  - Montée en complet : le travail léger est le groupe 0, relu au premier
    `@loop` (`pendingGroupReview`).
  - Une exécution en pause sans `itemReview` garde l'ancienne Revue globale.
  - En léger : retour à 4b, comme en 0.48.0.
  - Recette : `_test_item_review.mjs`.
- **Livraison par item** (0.64.0, « c+d », partie c ; `scripts/item-delivery.mjs`).
  Drapeau `state.itemDelivery`, posé sur les nouvelles exécutions complètes
  et à la montée en complet. Le marqueur `@aside` est placé avant `livrer`.
  - Revue d'un groupe sans défaut : `deliverGroup` fait un commit du code
    (`commitWork`, sans `.claude/` ni artefacts, identité de repli), avec
    `state.lastDelivered`, `delivered[]` et `releasePending`.
  - Livrer = commit de version seulement (version, CHANGELOG, exigence),
    vérifié contre `ctx.releaseBase` (= dernier item livré). Il est sauté
    s'il n'y a rien de nouveau. Le repli des commits se fait vers
    `lastDelivered`, jamais vers `base`.
  - Limite propre à un item (revue, `item_tests`, green / criteria de
    4a/4b/4c ou de sa Revue) : `setAside`. Le préfixe du plan jusqu'à
    `@loop` est gardé, le correctif va dans `logs/runs/<run>/aside-item-N.patch`
    (`setAsideWork`), et seuls les fichiers de l'item sont remis. `@loop`
    saute ses cases.
  - `@aside` :
    - `restoreQueue` (posée par « continuer » après `items_blocked`) :
      `reapplyWork` (apply, puis `--3way` ; conflit → `aside_conflict`),
      remise du contexte, une allocation de plus ;
    - sinon, s'il reste des items de côté : la version de ce qui est livré,
      puis la pause `items_blocked`.
  - Une exécution en pause sans `itemDelivery` garde son commit unique.
  - **Correctif périmé** (0.113.2, « toujours bloque ») : au conflit, l'item
    est marqué (`conflict`, `asideConflict`) et la file restante est gardée ;
    « continuer » après `aside_conflict` l'écarte (`discardedAside`,
    `system/pipeline_aside_discarded`, correctif gardé, listé partout) et
    reprend les autres — jamais de boucle `items_blocked` ↔ `aside_conflict`.
    Une réponse du menu (« simplifier »…) arrivée avec `--pipeline-resume`
    (Routage) fait son effet (`pauseAnswer` de `dispatch.mjs`).
  - Recette : `_test_item_delivery.mjs`.
  - **Version déjà incrémentée par un item** (0.114.1, « les deux », exécution
    bloquée du 2026-10-18) : si chaque fichier de version diffère entre le
    début de l'exécution (ou sa version précédente, `ctx.versionBase`) et le
    dernier item livré (`bumpedInRun`), Livrer est contrôlé depuis ce point :
    commit de doc seule accepté, **aucun commit** accepté si version, entrée
    CHANGELOG et ligne d'exigence sont déjà commitées ; la consigne interdit
    un second incrément. Sans incrément dans l'exécution, rien ne change
    (refus). Recette : `_test_release_prebump.mjs`.
- **Montée léger → complet** : après 4b en léger, `lightScope` mesure le
  changement (plus de 3 fichiers, plus de 150 lignes AJOUTÉES, ou un nouveau
  fichier de code de plus de 100 lignes, hors tests). Depuis 0.245.1 (partie
  pure `scopeOfChange`) : `--ignore-cr-at-eol` (des fins de ligne réécrites ne
  comptent pas), lignes supprimées et fichiers seulement supprimés hors
  périmètre, docs (`.md`, `.rst`, `.adoc`) et fichiers générés (`__pycache__`,
  `*.pyc`, `node_modules`, lockfiles : `outOfLightScope`) hors périmètre. Cas
  d'origine : agent-local, « 12 fichiers, 1988 lignes » pour un petit
  changement. Au-delà :
  - `state.mode = complet`, `escalated` ;
  - insertion de `liste-tests, @loop` ;
  - événement `system/pipeline_escalate` ;
  - mention dans le résultat.
- **Voie « micro »** (0.246.0, demande utilisateur du 2026-12-01 : « un seul appel
  qui code et teste, contrôlé par le programme, sans revue séparée sous un seuil de
  lignes »). Mode `micro` du Développement : plan `rouge-vert, livrer` (mécanique :
  `vert, livrer`), aucune Revue. Le rouge est prouvé par le programme
  (`checkRedGreen`), Livrer garde ses contrôles (suite verte, version, CHANGELOG,
  exigence ; `codeDeliver` s'il est allumé). Après l'appel, `lightScope` (même mesure
  que le léger) et `microClimb` : au-delà de `MICRO_SCOPE` (2 fichiers, 40 lignes
  ajoutées, ou un nouveau fichier de code de plus de 100 lignes) → `leger`, une
  `revue` insérée avant Livrer (`pipeline_escalate` micro → leger) ; au-delà de
  `LIGHT_SCOPE` → complet par la même montée que le léger (`climbIfOver`, `from:
  'micro'`) ; sinon `pipeline_micro_kept`. Connue du classement (« micro » pour une
  petite correction locale ; hésitation micro/léger → micro), du préfixe `/micro`, du
  sélecteur « Dév. micro », de `--mode micro`, de `pipelineMode` et du Routage.
  Recette : `_test_micro_lane.mjs` (pur + bout en bout, faux claude
  `FAKE_PIPE_RG_LINES`, `FAKE_PIPE_BIG`).
- **Mode et nature** : `--mode micro|leger|complet` et `--kind
  simple|bugfix|mecanique` (0.66.0), ou les préfixes `/léger` et `/complet`.
  Sinon, le model de classement décide : nouvelle fonctionnalité → complet,
  hésitation → léger (Q9). Le moteur ne devine plus la nature (`devKind`
  supprimé) et refuse une demande de dev sans nature. Le champ `pipelineMode`
  voyage dans la file.
- **Limites** : `items`, `green`, `criteria`, `review` et `duration`. Chacune
  produit `notification/pipeline_limit`, l'état `input` (question) et
  `/api/notify` au chef (`pipeline-limit`). Réglage en test :
  `ORCH_PIPE_ITEMS`, `ORCH_PIPE_REFACTOR_MIN`.
- **Fake claude** :
  - `FAKE_PIPE_ITEMS=<n>` ;
  - `ITEM=k` → `test/pipe-k`, `src/pipe-k` ;
  - `FAKE_PIPE_BIG=1` (montée) ;
  - `FAKE_PIPE_REFACTOR=1`.

  Le 4b léger complète un fichier **existant** : les fixtures ont
  `src/pipe.mjs`.
- Recettes :
  - `_test_pipeline_gates.mjs` (33 contrôles) ;
  - HTTP `pipeline-tdd` et `pipeline-limits` ;
  - navigateur `run-tdd-timeline`.

  Les recettes de la phase 3 forcent `--mode leger`.

## Tests périmés traités avant la vérification (0.219.0)

Décision utilisateur (« oui ») sur sa propre idée : « une première vérification avec IA (relecture du
code et des tests) pour repérer les tests qui ne sont plus valides, puis quelques tests sans IA pour
vérifier que l'IA n'a rien oublié. Puis correction des tests incriminés, ou suppression. Puis
lancement des tests eux-même. »

Passage obligé du Développement, appliqué par le code, **aucun interrupteur**. Règles déterministes :
`scripts/stale-tests.mjs` (n'écrit rien).

- **Quand** (`staleScope`, `needsStalePass`) : après 4b (`vert` ou `rouge-vert`, pas un item déjà
  couvert), les trois étapes sont insérées SEULEMENT si des tests existants et inchangés importent ou
  nomment un fichier modifié, ou si un fichier de code neuf n'est couvert par aucun test. Juste après une
  montée léger → complet (étape suivante `liste-tests`), un fichier neuf non couvert ne suffit pas.
  Sinon, plan inchangé. Trace : `system/pipeline_stale_pass`.
- 4a / 4b : une suite rouge est acceptée quand CHAQUE échec vient d'un de ces tests dépendants
  (`toleratedFailures`) ; jamais après un délai, une sortie tenue ou un échec non attribué.
- `relecture-tests` : relecture IA en lecture seule, case `dev.relecture-tests` (vide ⇒
  `claude-sonnet-5-5`), `relecture-tests.json` `{"invalides":[{"test","raison"}]}`.
- `essai-tests` : le programme, sans model, lance les tests signalés, ceux qui exercent directement le
  code modifié et ceux restés rouges (`essai-tests.json`) ; sans commande ciblée, la `testCommand`.
- `corriger-tests` : UNE passe (case de 4b), avec les deux listes ; sautée si les deux sont vides.
  Jamais de code de production ; sections « ## Corrections » et « ## Tests supprimés » ; une
  suppression sans justification est refusée ; le CHANGELOG (dans un couloir : son fragment `changelog.d/`) doit nommer chaque test supprimé. La suite
  doit être verte.
- **Garde-fou** (`weakenedRequirementTests`) : un test cité dans le registre des exigences (lu tel
  qu'au départ de l'exécution) supprimé ou affaibli (moins d'assertions ou de cas, cas désactivé) met
  en pause `autoriser` avec la question à l'utilisateur et le nom du fichier ; rien n'est livré. Seul
  « autoriser » le permet (`pipeline_stale_authorized`), jamais une réponse automatique ni le chef.
- Moteur actif tout de suite ; la page Models montre la case après redémarrage.
- Hors pipeline (0.223.0) : la même relecture (même case, mêmes consignes) passe avant la vérification de
  livraison d'une tâche directe (`verify-job --commit`), voir [turns-queue.md](turns-queue.md).
- Recette : `_test_stale_tests.mjs`.

