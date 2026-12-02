# Non-regression: targeted, full a posteriori, locks, test commands, browsers

Page of the orchestrator's development notes, split out of `CLAUDE.md` (2026-11-26). Read it before running or changing tests, regression.mjs, the delivery gate, suites, or test tooling. `CLAUDE.md` keeps the rules that apply to every turn and the index of these pages.

The sections below were moved verbatim from `CLAUDE.md`, in their original language and order; each heading keeps the version that introduced it.

## Non-régression — à rejouer à CHAQUE modification (0.29.0)

Exigence utilisateur : « faire des tests de non-régression pour être sûr que
toutes les fonctionnalités marchent toujours, et être capable de revenir en
arrière ».

- **Avant** de modifier : poser un tag annoté de retour
  (`git tag -a pre-<sujet>-v<X.Y.Z> -m …`), puis lancer
  `node scripts/regression.mjs --ref <ce tag> --out .regress/report-avant.json`.
- **Après** (en développement, `--targeted` suffit : voir la section 0.72.0
  plus bas) : lancer `node scripts/regression.mjs --out .regress/report-apres.json`,
  puis `node scripts/regression.mjs --compare .regress/report-avant.json
  .regress/report-apres.json --md <rapport.md>`. La comparaison sort en code
  non nul si une ligne passe de OK à autre chose.
- `regression.mjs` sort en code non nul au moindre KO. Il enchaîne trois
  étages :
  1. toutes les suites `scripts/_test_*.mjs`, sauf `_test_phase2.mjs` (code
     mort : `route`/`decide`/`classify` ne sont jamais appelés en
     production ; appels Haiku réels). `_test_phase2_5_override.mjs` en fait
     partie depuis 0.74.1 (`detectOverride`, télémétrie dans un dossier
     temporaire via `ORCH_ROUTER_LOGS_DIR`) ;
  2. une **instance de test isolée** (`.regress/`, port libre, 14 projets de
     fixtures, faux `claude` = `tests/fake_claude`) et ses parcours HTTP ;
  3. les parcours navigateur (Edge headless via `playwright-core`) : fil et
     saisie, rail, attention, « Marquer comme répondue », volet et onglets,
     file + Retirer, recherche, briefing, pool, pièce jointe, temps réel,
     mobile, vue Projets.
- **Sortie d'une suite en échec** (0.73.0) : gardée en entier dans
  `.regress/suite-output/<label>-<horodatage>/<suite>.log`, référencée par
  le champ `output` de l'entrée du rapport (`scripts/suite-runner.mjs`).
  Recette : `_test_failed_suite_output.mjs`. Dans la non-régression de mise en
  prod (copie du tag, supprimée après), ces logs sont rapatriés dans
  `.regress/suite-output/release-<tag>/…` de la dev et le champ `output` du
  rapport est réécrit vers eux ; un log non rapatrié est marqué `outputLost`
  (0.244.4, `rescueSuiteOutputs` de `release-check.mjs`, recette
  `_test_release_check.mjs`).
- **`--ref` voit le bon état** (0.74.3) : la copie extraite sous `.regress/`
  devient son propre dépôt git (`snapshotRepo` de `_regression_sandbox.mjs`),
  sinon les suites qui interrogent git remontent au dépôt dev, où rien de la
  copie n'est suivi. Recette : `_test_ref_snapshot.mjs`.
- **Fichiers lus par le serveur pendant qu'on les écrit** (0.74.3) : sous
  Windows, `renameSync(tmp, f)` échoue avec `EPERM` si un autre processus lit
  `f` (cause des KO intermittents `pipeline-routage` / `callback-wake`).
  Passer par `renameRetry` / `writeFileAtomic` de `scripts/atomic-file.mjs`
  (`run.json` et l'état de mise en service du moteur). Recette :
  `_test_atomic_rename.mjs`.
- **Suites en parallèle** (0.74.0) : `runPool` de `scripts/suite-runner.mjs`,
  au plus `--jobs N` (ou `ORCH_REGRESS_JOBS` ; défaut : un quart des cœurs,
  de 1 à 4). Les suites de `SERIAL_SUITES` (sensibles au temps, ou qui
  travaillent dans la racine du dépôt) tournent seules, à la fin. Résultats,
  rapport et sortie des échecs dans l'ordre alphabétique d'origine.
  `--jobs 1` = l'ancien comportement. **Toute nouvelle suite sensible au
  temps ou qui écrit hors de son dossier temporaire va dans
  `SERIAL_SUITES`.** Recette : `_test_parallel_suites.mjs`.
  Depuis 0.227.3 (accord de l'utilisateur du 2026-11-29, vérifications 47 → 22 min
  mesurés) : une suite seulement LONGUE mais isolée (mkdtemp, port 0, ni racine du
  dépôt, ni mesure de durée) n'est plus en série ; elle va dans
  `ISOLATED_HEAVY_SUITES` (durée médiane seule, en secondes), a son délai propre
  (`SUITE_TIMEOUT_MS`, ≥ 600 s) et démarre en premier dans le lot parallèle, les
  plus longues d'abord. La durée seule ne justifie plus `SERIAL_SUITES`.
- **Une suite exerce le code livré** (0.180.1, « vérifier l'utilité et la
  pertience des tests de non regressions, et de supprimer ceux qui sont
  inutiles ») : elle importe un module du projet ou situe le dépôt pour lire,
  charger ou lancer ses fichiers. Jamais une copie du code écrite dans le test
  (les quatre `_test_phase1_*` supprimées). Recette :
  `_test_suites_exercise_code.mjs`.
- **Suites du moteur rapides** (0.73.3) : leurs projets de test passent par
  `tests/fixture-speed.mjs` (`FAST_TEST_COMMAND` en un seul processus,
  maintenance git coupée). Toute nouvelle suite du moteur l'importe.
  Recette : `_test_fixture_speed.mjs`.
- **Sécurité de l'instance de test** : `7777` est réécrit dans sa copie de
  `server.js` et des scripts, puis **vérifié absent** (sinon abandon). La
  production n'est jamais contactée ni redémarrée. `--restart-check` rejoue
  `restart-orchestrateur.mjs` sur la copie. `--no-browser`, `--no-suites`,
  `--keep` (garder l'instance) et `--shots <dossier>` (captures) sont aussi
  disponibles.
- Toute nouvelle route ou fonctionnalité ajoute son parcours dans
  `regression.mjs` (HTTP) et/ou `_regression_browser.mjs` (navigateur). Une
  fonctionnalité absente d'un ancien ref y est notée NA, pas KO.
- Le contrôle du token gate suit le mode **réel** de `server.js`. Depuis le
  2026-09-07, `TOKEN_GATE_ENABLED = false` (décision utilisateur, commit
  `3bc33bc`) : le rapport le signale au lieu de le masquer.
- **Aucune livraison avec une suite rouge** (0.71.3, incident du n° 8 :
  « Le correctif a pourtant été livré. […] Ca ne devrait pas arriver ») :
  - `scripts/delivery-gate.mjs`, installé comme hook git `pre-commit` par
    `node scripts/delivery-gate.mjs install-hook`, à faire dans chaque clone.
    Il refuse un commit de livraison (version de `package.json` changée) sans
    rapport vert fait sur exactement ce contenu (`report.tree` = arbre
    indexé).
  - Un KO n'est accepté que s'il est listé, avec sa raison, dans
    `docs/known-ko.json`, et il est alors affiché.
  - `--compare` refuse aussi un KO préexistant (« Livraison : REFUSÉE »).
  - Recette : `_test_delivery_gate.mjs`.
  - Donc : écrire version, CHANGELOG et docs **avant** la non-régression
    finale, puis `git add -A` et commit. Le rapport doit porter sur le
    contenu exact.

## Ciblée pendant le développement, complète avant la prod (0.72.0)

Demande utilisateur (2026-10-11) : « Implemente une Non-régression ciblée
pendant le développement, et la complète seulement avant une mise en prod ».

- **Pendant le développement** : `node scripts/regression.mjs --targeted
  [--since <ref>]` (par défaut, le travail non commité ; `--since <tag de
  retour>` pour tout un sujet). Sélection déterministe
  (`scripts/regression-targets.mjs`, `selectTargets`), affichée avec la
  raison de chaque choix et gardée dans le rapport (`mode: 'targeted'`,
  `selection`) :
  - le **socle** (`BASE_SUITES`, quelques secondes) tourne toujours :
    hygiène du dépôt, registre des exigences, garde-fou de livraison,
    sélection ciblée ;
  - une suite couvre les fichiers qu'elle **nomme** et la clôture des
    **imports réels** de ses imports (une simple mention dans du code
    n'entraîne pas tout le dépôt) ;
  - étage HTTP : `HTTP_ROOTS` (server.js, bac à sable, doublures) et ce
    qu'ils couvrent ; étage navigateur : `public/**`,
    `_regression_browser.mjs`, server.js ;
  - documentation (`docs/`, `*.md`) et `package.json` dont seule la version
    change : le socle seulement ;
  - **un fichier modifié couvert par rien ⇒ complète**, avec la raison ;
    un changement de dépendances (`FULL_TRIGGERS`, `package-lock.json`) ⇒
    complète ;
  - **outillage de la non-régression** (`TOOLING_FILES` : `regression.mjs`,
    `regression-targets.mjs`, `suite-runner.mjs`, `delivery-gate.mjs`,
    `prod-jump.mjs`), depuis 0.73.0 (décision utilisateur « B », 2026-10-12) :
    les suites qui le couvrent plus `TOOLING_SUITES`, et l'étage HTTP pour
    `regression.mjs` ; **jamais la complète** ;
  - **code Android** (`android/`, `OUT_OF_SCOPE`), depuis 0.73.2 (décision
    utilisateur, 2026-10-12) : **hors périmètre** de la non-régression, aucune
    suite au-delà du socle, jamais la complète ; raison affichée « code
    Android : hors périmètre de la non-régression ».
- **Aucune livraison avec une suite exécutée rouge, ciblée comprise** : le
  hook `pre-commit` vérifie le rapport ciblé comme un complet.
- **Avant la prod** : depuis 0.106.0, celle **par périmètre** depuis la
  version en prod (section suivante), ou la complète (`mode: 'full'` ;
  `--no-suites` ou `--no-browser` donnent `partial`) sur exactement l'arbre du
  tag : `node scripts/regression.mjs --ref vX.Y.Z`. Puis
  `node scripts/prod-jump.mjs --tag vX.Y.Z --prod I:\orchestrateur
  [--apply]` refuse sans elle (et si la prod est modifiée, un tour en cours,
  pas d'avance rapide), sinon affiche le plan ; `--apply` (décision de
  l'utilisateur) pose `prod-before-vX.Y.Z` et fait l'avance rapide, sans
  jamais redémarrer. Contrôle seul : `node scripts/delivery-gate.mjs
  prod-check vX.Y.Z`. Un rapport antérieur à 0.72.0 (sans `mode`) ne compte
  pas.
- Le tag de retour avant modification et le test d'exigence restent
  obligatoires.
- Recette : `_test_targeted_regression.mjs`.

## Avant la prod : par périmètre, la complète en repli (0.106.0)

Demande utilisateur (2026-10-15) : « les tests complets de regression
deviennent beaucoup trop long. Il faut decouper l'ensemble du projet de
maniere cloisonee, et seul les tests correspondant au perimetre impacte par
des modifications devront etre lances avant une mise en prod. »

- **Carte** `scripts/regression-perimeters.json` (versionnée) : chaque fichier
  dans exactement un périmètre (un nom exact prime sur un motif) ou une
  catégorie `transverse` (→ complète), `noTests`, `outOfScope` ; chaque suite
  dans un périmètre (ou `excludedSuites`). `uses` : `"Q"` (toutes les suites
  du périmètre) ou `{perimeter, suites}` ; **non transitif**.
- **Avant la prod** : `node scripts/regression.mjs --ref vX.Y.Z --perimeters
  --prod I:\orchestrateur` (ou `--since <commit>`). Diff depuis la version en
  prod, périmètres et suites affichés avec leur raison, socle + suites des
  périmètres touchés + celles qui les atteignent + étages des périmètres
  touchés. **Complète** : fichier transverse, fichier inconnu, `package.json`
  au-delà de la version, `--full`. Rapport `mode: 'perimeter'`.
- `prod-jump.mjs` / `delivery-gate.mjs prod-check --prod` recalculent la
  sélection depuis la carte du tag (`prodPlan`) et exigent : même base que la
  prod, toutes les suites et étages attendus, aucun KO. La complète reste
  acceptée ; ciblée et partielle refusées.
- **Tenir la carte à jour** : `node scripts/regression-perimeters.mjs check`
  (`_test_regression_perimeters.mjs`, dans le socle des deux modes). Toute
  nouvelle suite ou tout nouveau fichier doit y être rattaché ; une suite qui
  exécute du code d'un autre périmètre (import, ou script lancé : clôture
  d'imports de `dispatch.mjs`, `server.js`…) exige l'arête. `check --suggest`
  donne les listes `uses` exactes à recopier.
- Recette : `_test_regression_perimeters.mjs`.

## Non-régression visible ; aucun état réglable ne fait échouer une suite (0.119.0)

Demandes utilisateur (2026-10-20) : « Je ne vois pas que le test de non
regression est en cours sur orchestrateur-dev. C'est un probleme. » et « s'il
est necessaire que l'on soit en pipeline pour le test, il faut etre capable de
passer en pipleline seul, puis le remettre comme il etait apres le test. Un
seul status n'est pas une source de bug. »

- **Visible pendant qu'elle tourne** (`scripts/regression-live.mjs`) : tout
  `regression.mjs` écrit `.regress/live/<id>.json` dans le dépôt testé (étage,
  suites faites / total, vérifications, KO, lanceur, rapport attendu ; toutes
  les 15 s et à chaque résultat), puis son bilan dans `.regress/history.ndjson`.
  Processus mort sans bilan ou muet 5 min = « interrompue ». Le lanceur vient
  du tour (`ORCH_TURN_PROJECT`, `ORCH_TURN_STEP`) ou de
  `ORCH_REGRESS_LAUNCHER` (à poser dans un script du chef).
  `ORCH_REGRESS_LIVE=0` le coupe ; `suite-runner.mjs` le pose pour les suites
  (leurs non-régressions de fixtures restent hors du tableau de bord).
- Serveur, **lecture seule** : `GET /api/regressions`, `/api/regressions/:p`,
  `/api/regressions/:p/report/:id` (un `.json` sous `.regress/` seulement ; 410
  si un lancement plus récent du même nom l'a remplacé) ; dossier et couloirs
  de chaque projet ; `regression` dans `/api/pupitre`, `regressions` dans le
  journal. Client `public/regress-live.js` : bande `#regress-band`, pastille
  « 🧪 NR n/N » du cadre, entrée du journal. Redémarrage nécessaire.
- **État réglable ≠ échec** : une suite qui regarde l'installation réelle passe
  par `tests/real-config.mjs` ; elle met une **copie isolée** dans l'état dont
  elle a besoin (vrai `pipeline-enforce.mjs` sous `DISPATCH_ROOT_FOR_TESTS`),
  la remet comme elle était, et vérifie la vraie configuration identique octet
  pour octet. Les interrupteurs (`pipelineLanes`, `maxParallel`) sont retirés
  avant de juger une politique (`neutralConfig`). Jamais `readEnforcement(ROOT)`
  ni lecture directe de model-routing.json, language-settings.json ou
  permission-rules.json de la vraie racine dans une suite (garde statique).
- Recettes : `_test_regression_live.mjs`, `_test_config_state_independence.mjs`,
  HTTP et navigateur `regression-live`.

## Non-régression complète a posteriori, pendant l'inactivité (0.142.0)

Décision utilisateur (2026-10-23) : « non. la non régression ne serait plus une
condition pour la mise en prod. la.mise en prod ne dépend plus que des tests
unitaires et les non régression ne servent plus qu'à posteriori. Les non
régressions et corrections ne sont lancées que pendant les heures
d'inactivité » (idée : « ne faire les tests de non régression qu'en dehors des
sprints de dev. mesures un laps de temps d'au moins une demi heure avant
d'autoriser un lancement de non régression »).

- **Interrupteur** `idleRegression` de `model-routing.json` : `node
  scripts/pipeline-enforce.mjs idle-regression on|off [<projet>] [--idle-min
  N]` (défaut 30 min), relu à chaque balayage et à chaque dispatch, **figé dans
  `run.json.idleRegression`** au départ d'une exécution ; coupé par défaut ;
  coupé = les règles des sections précédentes, exactement ; `off --all` le
  coupe. Pour la dev : allumé pour `orchestrateur` ou `orchestrateur-dev`.
- **Allumé — pendant une tâche** : seulement les tests de la tâche, ceux qui
  couvrent les fichiers modifiés (tests d'exigence compris, toujours
  intouchables) et la suite rapide. `regression.mjs --targeted` ne bascule
  **jamais** sur la complète (`--no-full`, ou `ORCH_UNIT_DELIVERY=1` posé par
  `dispatch.mjs` dans le tour et par le moteur pour la commande de test) : un
  fichier non couvert ou un changement de dépendances est listé « reporté a
  posteriori » (`selection.deferred`). Consigne des musiciens :
  `requirementsRuleText(true)` (plus de « avant / après »). **Plus de tag
  « avant » ni de complète « avant / après » pour ce projet non plus.**
- **Livraison** : le hook `pre-commit` exige toujours un rapport vert sur
  l'arbre exact (une ciblée suffit, comme avant). **Depuis 0.219.2** (v0.218.1
  refusée : la liste du tag était périmée), le hook d'un commit de version
  régénère `docs/TESTS.md` sur le contenu **indexé** (`syncStagedTestList` de
  `test-catalog.mjs` : index exporté dans un dépôt jetable, jamais un fichier
  non indexé) et l'ajoute au commit, quel que soit le chemin (verify-job
  `--commit`, Livrer, couloir, commit à la main) ; le rapport de l'arbre d'avant
  reste valable quand seule cette liste a changé. Le contrôle de mise en prod
  vérifie la liste du tag telle quelle (rien ne la régénère sur ce chemin).
  Recette : `_test_test_catalog.mjs` §10. **Mise en prod** :
  `prod-jump.mjs` (interrupteur lu dans la prod, jamais écrit, ou `--unit`)
  accepte un rapport vert de tout mode sur l'arbre du tag (pas un essai
  `report-idle-*` partiel) ; l'état des complètes a posteriori est affiché,
  jamais une condition. `delivery-gate.mjs prod-check <ref> --unit`. Le point
  de retour `prod-before-…` reste.
  **Depuis 0.156.1** (« Annules les tests et passe en priorite une protection
  contre ca, de maniere a ne rien perdre, mais encore moins du temps ») :
  `prod-jump.mjs` ne refuse plus JAMAIS faute de rapport de tests et n'en
  demande aucun, interrupteur allumé ou non ; rapport absent ou rouge =
  avertissement (`warnings`). Tag `prod-before-<tag>` avant l'avance rapide,
  commande de retour arrière affichée ; prod propre, aucun tour, avance rapide
  restent exigés. Recette : `_test_todo_untracked.mjs` §5.
- **Complète a posteriori** (`scripts/idle-regression.mjs`, balayage du serveur
  toutes les 60 s, `ORCH_IDLE_REGRESSION_SWEEP_MS`) : lancée par le
  **programme**, jamais par un musicien, seulement si l'utilisateur est inactif
  depuis le seuil (`logs/user-activity.json` : gestes et présence du dashboard
  et de l'app) ET qu'aucun musicien n'est en cours sur le projet ; une à la fois
  pour la flotte ; arrêtée (arbre du processus) dès que l'un ou l'autre change,
  ou si l'interrupteur est coupé, puis relancée dans une fenêtre suivante.
  Depuis 0.158.1, le **projet** doit aussi être silencieux depuis le seuil
  (`projectActivityAt` : journaux du musicien et de ses couloirs, dernière
  vérification de `.regress/`, ses propres complètes exclues). Les
  vérifications d'étape d'un pipeline portent leur lanceur (`kind:
  'pipeline-step'`, exécution, étape) et n'alertent jamais le chef. Elle
  porte sur la tête de la copie, depuis la dernière complète verte. Cibles :
  projets en service et instances de dev ; **jamais une prod** (`devOf`,
  instance « prod », puis `prod-guard.mjs` dans le runner) : l'orchestrateur
  est testé dans orchestrateur-dev. Déclaration dans
  `.orchestrateur/pipeline.json` → `idleRegression {full, bisect, inPlace,
  timeoutMin}` (`{ref}`, `{report}`, `{suites}`) ; sans elle, la
  `testCommand` dans un worktree détaché du commit (dépendances liées).
  Runner détaché `scripts/idle-regression-runner.mjs` (jamais importé).
- **Rouge** : recherche dichotomique du commit fautif entre la dernière verte
  et la rouge (seulement les suites KO, `regression.mjs --ref <c>
  --only-suites a,b`), alerte au chef (type `posteriori` de `chef-alerts.mjs`
  si chefAlerts est allumé, sinon ticket direct), puis la **correction**
  (voie Incident, `--source idle-regression`) lancée vers le musicien du projet
  pendant l'inactivité, une fois ; tout de suite seulement à la demande :
  `node scripts/idle-regression.mjs fix <projet> --now`. Les essais du
  programme ne sont pas signalés comme « non-régression KO ».
- **Anti-boucle** (0.149.3) : une complète rouge qui suit une correction
  automatique ne déclenche PAS une 2ᵉ correction automatique. Le projet passe
  « à examiner » (`toExamine`, visible dans `status`), l'échec identique ou
  différent est distingué (`failureSignature`), le chef est alerté une seule
  fois avec les tests en échec, puis on attend : relance seulement par
  `idle-regression.mjs fix <projet> --now` ou après un nouveau commit. Plus
  strict que la demande (« même suite ») : un échec DIFFÉRENT juste après une
  correction automatique est aussi retenu. `lastFix` n'est effacé que par une
  complète verte (pas par un clean-check vert) : une rouge ultérieure après une
  correction de copie propre est donc elle aussi retenue « à examiner ».
- État : `logs/idle-regression.json` (ce module seul l'écrit), journal
  `logs/idle-regression.ndjson`, sorties `logs/idle-regression/<projet>/`.
  Lecture : `node scripts/idle-regression.mjs status`. Redémarrage nécessaire
  pour le balayage ; `dispatch.mjs`, le moteur et `prod-jump.mjs` sont actifs
  tout de suite.
- **Worktrees d’un essai** (incident p-20261126T163446-63934b) : un chemin par
  essai (`wt-<id>`). Un essai tué ou mort est nettoyé par son **parent** (le
  balayage : son propre `finally` n’a pas tourné) et chaque lancement retire les
  `wt*` laissés par les essais précédents (`removeOrphanWorktrees`).
  `removeWorktree` retire aussi une entrée **verrouillée** (« initializing »,
  dossier présent ou non) et journalise tout échec.
- **Code 70 sans commande lancée** (`isUnusable` : le runner pose `ran` dès que la
  commande a tourné, qui reste alors un rouge, même sortie en 70 sans rapport) = essai inexploitable,
  infrastructure : ni rouge, ni verte, ni avancée de la recherche, ni alerte ni
  correction ; événement `unusable` au journal, avis « infrastructure » du runner
  par le registre des processus de fond, nouvel essai du projet au plus tôt 60 min
  après. Pendant cette attente, le balayage ne lance **rien** pour ce projet (filtre
  `quiet`) : ni complète, ni vérification en copie propre, ni étape suivante de la
  recherche du commit fautif, ni envoi d’une correction déjà due. Les autres
  projets ne sont pas retenus. Recette : `_test_orphan_worktree.mjs`.
- Recette : `_test_idle_regression.mjs`.

## Verrou de suite : une vérification à la fois par projet (0.158.0)

Règle utilisateur (2026-10-30) : « les règles doivent être faites respecter par
du code. pas seulement par le modèle. » Contexte : « il n'y a aucun intérêt à
faire tourner les mêmes tests deux fois en même temps ? » (deux non-régressions
ciblées d'un même projet, couloirs 0 et 1, le 30/10 à 00:34).

- `scripts/suite-lock.mjs` (`acquireSuiteLock`, `withSuiteLock`,
  `lockedSuiteRun`). **Un seul dossier de verrous pour toute la machine**
  (`suiteLockDir()` : `%TEMP%\orchestrateur-suite-locks`, ou `ORCH_SUITE_LOCK_DIR`
  pour les tests), et **une seule clé de projet** (`projectKey(cwd)` : chemin de
  la copie principale, `git --git-common-dir`, donc un couloir et sa copie
  partagent la même clé, quel que soit le nom dans config.json). Moteur,
  `regression.mjs`, balayage a posteriori et copie propre passent par là
  (`regression.mjs` charge le module dynamiquement et s'en passe s'il est
  absent d'une copie partielle des scripts).
  Verrou rendu à la sortie, repris si le PID est mort, ou réutilisé par un
  processus démarré après la prise du verrou (`holderAlive`, heure de démarrage
  lue au système, 0.180.3 ; illisible = PID seul) ; rien n'est jamais tué.
  Recette : `_test_suite_lock_pid_reuse.mjs`.
- **Par projet** : toute exécution de la commande de tests (étapes et livraison
  du moteur par `runTestCommand`, `regression.mjs`, balayage a posteriori
  `idle-regression-runner.mjs`, `clean-copy-check.mjs`) prend le verrou. Une
  seconde demande attend, puis tourne, jamais en parallèle ; si elle a attendu
  et que l'arbre git (contenu) et la commande sont les mêmes que ceux de la
  première, elle réutilise son résultat (code et rapport) sans relancer.
- **Globale** : au plus `suiteMax` suites COMPLÈTES à la fois sur la machine,
  tous projets confondus (`pipeline-enforce.mjs tuning-values --suite-max N`,
  1 à 8, défaut 1, relu à chaque lancement dans le `model-routing.json` de la
  racine du lanceur). Un passage ciblé n'y est pas soumis.
- **Attente visible** : « suite en attente du verrou : <qui le tient> … »,
  répétée toutes les 30 s, écrite par le moteur en `system/pipeline_progress`
  dans le journal du musicien (et sur la console / le journal du runner pour les
  autres lanceurs).
- `ORCH_SUITE_LOCK_HELD=<clé de projet>` : posé par un lanceur qui tient déjà le
  verrou pour la commande qu'il lance (la `testCommand` est `regression.mjs`, qui
  attendrait sinon son propre parent) ; `regression.mjs` l'exporte à ses suites.
  Même clé : rien n'est repris. Autre clé (une suite qui lance le moteur sur un
  projet de test) : le verrou de CE projet est pris, mais pas un second créneau
  global (l'ancêtre en tient déjà un ; avec une limite de 1 ce serait une
  attente sans fin).
- Redémarrage inutile (moteur, `regression.mjs`, runners). Recette :
  `_test_suite_lock.mjs` (série : mesure des chevauchements).

## Passage ciblé borné : plafond, délai, signal de vie (0.148.1)

Demande utilisateur du chef (exécution p-20261026T090638-774755 : passages
ciblés de 20 à 30 min, « code null / aucun KO », alerte « musicien bloqué » à
tort).

- **Plafond** (`MAX_COVERING_SUITES` = 15, `capSuites` de
  `regression-targets.mjs`) : **seulement avec `noFull`** (`--no-full`,
  `ORCH_UNIT_DELIVERY=1`, politique d'inactivité de 0.142.0), car seule la
  complète a posteriori rattrape ce qui est écarté. Sans `noFull` : comportement
  d'avant, rien d'écarté. Gardées : le socle, l'outillage, les suites qui
  nomment ou importent **directement** le fichier modifié, plus son test dédié
  (`_test_<nom>`), les plus proches d'abord ; les suites à couverture
  transitive seule sont écartées. `selectTargets` renvoie `dropped [{file,
  reason}]` ; `regression.mjs` les imprime et les écrit dans
  `report.selection.dropped` (`selectionLines`, `selectionSummary`).
  L'impact du graphe de connaissances (`kg.mjs impact`) reproduit
  `selectTargets` **sans** `noFull` : il n'est pas concerné.
- **Délai** : `regression.mjs --targeted` a un délai (`--timeout-min N` ou
  `ORCH_REGRESS_TIMEOUT_MIN`, logique pure `targetedDeadlineMin` de `regression-targets.mjs`) ; **par défaut 25 min seulement avec `noFull`**
  (inférieur au `testTimeoutMin` du projet), pas de délai sans `noFull` ni option
  explicite (`lanes.releaseCheck`, lancement à la main : sélection non plafonnée). Dépassé : bilan « DÉLAI DÉPASSÉ » (suites passées, échouées, non
  jouées : `timeoutBilan`), arbre des suites tué, rapport `timeout` **refusé
  à la livraison** (`checkReport`), sortie **5**.
- **Signal de vie** : `spawnSync` gelait la boucle d'événements du moteur, donc
  aucun `pipeline_progress` pendant les tests. `runCommandTicking`
  (`pipeline-engine.mjs`) lance la commande dans un enfant et sonde son
  résultat de façon synchrone en émettant `pipeline_progress` (« vérification
  par les tests en cours depuis … — n/N suites », lu dans `.regress/live/`) ;
  utilisé par `runSuite` et le contrôle de suite des étapes.
- Recettes : `_test_targeted_regression.mjs` (plafond, rejeu du cas réel,
  bilan, refus), `_test_pipeline_engine.mjs` §11 (signal de vie).

## Copie propre et alerte précise (0.145.0)

Accord utilisateur (2026-10-24) : « oui », aux deux propositions du chef après
la première nuit de complètes a posteriori (deux projets rouges seulement parce
qu'un fichier ignoré par git manquait dans une copie propre ; une alerte « KO :
testCommand » pour 1 test sur 559).

- **Copie propre** (`scripts/clean-copy-check.mjs`, `checkCleanCopy`) : la
  `testCommand` tourne une fois dans un `git worktree` détaché du commit courant
  (liens de dépendances comme le runner a posteriori, rien d'autre). Rouge ⇒
  raison avec les tests en échec (ou pourquoi la commande n'a pas pu tourner) et
  les fichiers ignorés par git cités par la sortie. État `logs/clean-check.json`
  (`recordCleanCheck` seul), sortie `logs/clean-check/<projet>.log`.
  - `onboardProject` (donc `new-project.mjs`) : vérifiée avant toute écriture ;
    rouge ⇒ pas en service, rien de commité (`details` affichés).
  - `node scripts/pipeline-onboard.mjs --check-clean <projet>|--all|--changed` :
    projets en service et instances de dev, jamais une prod ; rouge =
    avertissement bloquant (exit 1), **jamais de retrait d'office** ;
    `--changed` : testCommand changée, ou rouge sur un commit plus ancien
    (`cleanCheckNeeded`), exit 2 s'il n'y a rien à vérifier.
  - Balayage d'inactivité : un projet déclaré (`idleRegression.full`) dont la
    testCommand a changé passe d'abord une étape `clean-check` ; rouge ⇒
    `red.cleanCopy`, alerte `posteriori` et demande d'incident
    `[COPIE PROPRE ROUGE]`. La complète d'un projet non déclaré vaut cette
    vérification et est enregistrée comme telle.
- **Alerte précise** (`scripts/test-failures.mjs`, `parseTestOutput`) : node
  --test (spec, TAP), pytest, unittest, gradle/JUnit, dotnet test, sinon les
  dernières lignes utiles ; `tests` (N en échec, nommés) / `not-run` (la
  commande n'a pas pu tourner : environnement, fichier manquant, compilation,
  collecte) / `unknown`. Le runner met `ko = test:<nom>` (ou
  `testCommand:non-lancée`), `failures`, `ignored` ; l'alerte du chef et
  `fixText` disent « Échec : … » avec une ligne par test, jamais « KO :
  testCommand ». Lire la sortie d'une machine n'est pas du routage par
  mots-clés.
- **Rapports JUnit XML de Gradle** (0.244.2, `scripts/junit-reports.mjs`,
  `withJunitFailures`) : `gradlew … -q` n'écrit que « There were failing
  tests. See the report at … » (incident p-20261201T082639-aaf5b1 : Rouge
  refusé deux fois, puis pause SUITE_NO_FAILURE). Une commande de test ROUGE
  d'un projet Gradle (fichier `settings.gradle(.kts)`, `build.gradle(.kts)` ou
  `gradlew` à la racine) reçoit, ajoutés à sa sortie, les tests en échec des
  `<module>/build/test-results/**/TEST-*.xml` écrits pendant la commande, sous
  la forme de la console Gradle (`Classe > test FAILED`, message, `N tests
  completed, M failed`). Branché dans `runCommand` du moteur (toutes les
  étapes, contrôle Rouge compris), `clean-copy-check.mjs` et
  `idle-regression-runner.mjs`. Test : `_test_junit_reports.mjs`.
- Redémarrage nécessaire pour le balayage servi (`idle-regression.mjs`,
  `chef-alerts.mjs`) ; le runner, `pipeline-onboard.mjs` et `new-project.mjs`
  sont actifs tout de suite.
- Recette : `_test_clean_copy_check.mjs`.
- **Préparation de la copie propre** (0.147.0, post-mortem de
  p-20261024T033920-3a0055 : fichier généré par `postinstall`, ignoré par git,
  absent ⇒ faux rouge 404). `scripts/copy-setup.mjs` (`runCopySetup`), juste
  après la liaison des dépendances : `.orchestrateur/pipeline.json` →
  `setupCommand` (chaîne = shell, ou argv ; `false` la coupe ;
  `setupTimeoutMin`, 10 par défaut), sinon `npm run postinstall --if-present`
  si package.json déclare un `postinstall`, sinon rien. Partout où une copie
  propre est faite : `addCleanWorktree` (validation de l'onboarding,
  `--check-clean`, runner a posteriori : code 71, ko `setup:échec`) et couloirs
  de pipeline (`dispatch.mjs`, tampon dans le dossier git du worktree : rejouée
  seulement si commande, package.json, package-lock.json ou pipeline.json
  changent ; journal `logs/lanes/<p>/<k>.setup.log` ; échec ⇒
  `system/lane_setup_failed`, l'exécution continue). Échec = nature `setup`
  (« tests non lancés : préparation … en échec »), tests jamais lancés.
  Recette : `_test_copy_setup.mjs`.

## Un test périmé s'arrête aussitôt (0.94.0)

Demande utilisateur (2026-10-14) : « si un test est detecte comme inutile, on
aurait pu l'arreter pour ne pas perdre de temps et commencer l'autre ? Si oui,
il faut en faire une regle ».

- `regression.mjs` (arbre de travail) prend l'arbre testé **au départ**,
  l'échantillonne toutes les 15 s (`ORCH_REGRESS_STALE_MS`) ; un changement
  vu deux fois de suite arrête le lancement : ses suites (`liveSuites`) et son
  instance de test seulement, rapport `stale` (refusé par `checkReport`),
  code 3. `--no-stale-stop` coupe la surveillance. Module
  `scripts/stale-run.mjs`.
- **Règle de travail** (aussi `staleTestRule` dans le prompt des musiciens,
  règle n° 7 du modèle de projet) : si tu modifies le contenu pendant qu'un
  test que TU as lancé tourne, arrête-le tout de suite et relance sur le
  contenu final. Jamais un serveur, un processus partagé ni le tour d'un autre
  musicien.
- Recette : `_test_stale_run.mjs`.

## Après un échec, les tests rouges d'abord (0.246.0)

Demande utilisateur (2026-12-01) : « si un test échoue, relancer d'abord ce seul test, et ne
refaire la vérification complète que s'il passe ». Module pur `scripts/failed-first.mjs`,
câblé dans `regression.mjs` (donc aussi `verify-job`).

- Mémoire `.regress/failed-first.json`, réécrite à la fin de chaque `--targeted` : les
  identifiants rouges (`suite:`, `http:`, `navigateur:`) du dernier passage COMPLET de la même
  clé (dossier + options, hors `--out` / `--label`). Passage interrompu, périmé ou hors délai ⇒
  mémoire vide.
- Relance comparable après un rouge : seuls ces tests passent d'abord (sélection `only`, mêmes
  étages). Encore rouges ⇒ arrêt, code 1, les noms affichés, rapport `failedFirst.incomplete`
  refusé par `checkReport` (même tout vert). Un rouge introuvable, non joué ou NA reste rouge.
  Tous verts ⇒ la vérification ciblée entière, une fois (`failedFirst.phase: 'full'`).
- Les parcours navigateur rouges ne sont jamais rejoués seuls (`replayableAlone`) : ils
  partagent une page préparée par les parcours qui les précèdent (`navigateur:queue-held` seul
  échoue sur une page jamais chargée, 2026-12-02). Ils restent à la ciblée entière ; seuls des
  parcours navigateur rouges ⇒ passage normal, raison affichée.
- Jamais depuis une étape de pipeline (`ORCH_TURN_STEP`, `ORCH_REGRESS_PIPELINE_*`) ni avec
  `--no-failed-first`. Règle de mise en prod inchangée : `release-check.mjs` passe
  `--no-failed-first` (ciblée entière sur le tag).
- Recette : `_test_failed_first.mjs` (pur, plus un bout en bout sur une copie privée du
  runner : ordre des exécutions observé).

## Toute demande utilisateur devient un test de non-régression (0.36.0)

Règle utilisateur, pour toute la flotte : « que ce soit pour le chef ou pour
les musiciens, à partir du moment où je fais une demande spécifique à propos
d'une fonctionnalité, il faut rajouter un test de non-régression pour plus
tard ».

- **Pour ce projet** : chaque demande est tracée dans
  `docs/USER_REQUIREMENTS.md` (date, demande verbatim, test associé, version).
  Les noms de projets privés y sont remplacés par « [projet] ».
  - Le test doit être ajouté à `regression.mjs`, à `_regression_browser.mjs`
    ou à une suite `scripts/_test_*.mjs`.
  - Références : `suite:<fichier>`, `http:<id>`, `nav:<id>`.
  - `scripts/_test_user_requirements.mjs` échoue si une demande n'a pas de
    test, si une référence n'existe plus, ou si un nom de projet privé du
    `config.json` local apparaît.
  - Un test d'exigence ne se supprime ni ne s'affaiblit sans accord explicite.
- **Pour les musiciens** : `dispatch.mjs` ajoute `userRequirementsRule()` au
  prompt de chaque musicien (pas du chef), comme la règle de fin de tour.
  Elle reste invisible dans le fil (après `promptForLog`).
- **Pour les nouveaux projets** : `templates/project/CLAUDE.md` porte la règle
  n° 6, et `templates/project/docs/USER_REQUIREMENTS.md` le registre.
  `new-project.mjs` copie tout le modèle. Les projets existants reçoivent la
  consigne par le dispatch, qui leur dit de créer le registre et la suite.
- **Le chef** : il ne code pas et n'a pas de suite. Son contrat (`I:\Dev\Chef`,
  un autre projet) doit relayer la règle à chaque demande de fonctionnalité.
- Recettes :
  - `_test_user_requirements.mjs` : vrai `dispatch.mjs` avec une doublure de
    `claude`, modèle de projet, registre ;
  - `_test_pool_chef_dispatch.mjs` (scénario 7b) ;
  - `_test_repo_hygiene.mjs` : rien de sensible suivi par git.

## Liste des tests de chaque projet (0.181.0)

Demande utilisateur (2026-11-15) : « Je veux une liste des tests de non regressions
qui contient une description de la fonctionalité testée. Fais en une page web
temporaire. En parallèle, chaque projet doit avoir cette liste disponible quelque
part ».

- `scripts/test-catalog.mjs`, **seul générateur** : ici, suites, parcours HTTP et
  navigateur (+ tests JVM Android à part) ; ailleurs, fichiers de test suivis par
  git (nom ou cas déclarés). Description **lue, jamais inventée** : section de
  CLAUDE.md dont la « Recette » cite le test > en-tête du fichier > demande du
  registre (avec sa ligne) > noms des cas > « à décrire ». **Toute nouvelle suite
  porte un en-tête qui dit ce qu'elle protège.**
- **En anglais** (0.182.1, règle de la flotte « Seul le code et les documents qui
  s'y attachent (doc, ...) doivent etre en anglais » ; un projet contrôle la langue
  de ses documents) : textes du générateur en anglais ; description = première
  source déjà en anglais (`isEnglishText` : mots-outils anglais exigés), sinon la
  source citée mot pour mot entre “ ” (`quoteVerbatim`), **jamais traduite**. La
  page temporaire (`page`) reste en français (`--lang en` pour l'anglais) ; l'onglet
  « Tests » affiche le fichier tel quel.
- `docs/TESTS.md` de chaque projet : déterministe (ni date ni résultat), tenu à
  jour à chaque livraison : `deliverRelease` (commit de release), release d'un
  couloir (`lanes.mjs`), fin d'un tour ordinaire qui a déplacé HEAD de la copie
  principale (`armTurnRefresh` de `dispatch.mjs` : commit de ce fichier seul).
  Jamais sous `DISPATCH_ROOT_FOR_TESTS` (sauf `ORCH_TEST_LIST=1`) ni dans
  l'instance de test (`ORCH_TEST_LIST=0`).
  **Régénérée AVANT tout contrôle qui la lit** (0.218.1, « il faut faire en sorte que ça
  n'arrive plus […] en renforçant le code ou le pipeline ») : `verify-job.mjs` avec `--commit`
  (avant la commande et l'empreinte), moteur (avant chaque commit d'item et l'étape Livrer du
  model), `deliverRelease` et intégration des couloirs (avant le contrôle de release) ; elle
  entre dans le commit. Le contrôle reste `_test_test_catalog.mjs`.
- Tableau de bord : onglet « Tests » du volet d'un projet, `GET
  /api/project/:name/tests` (le fichier, ou la liste calculée sans écrire).
  Redémarrage nécessaire (route) ; `dispatch.mjs` et la livraison sont actifs tout
  de suite.
- **Registre lu par ses en-têtes** (0.182.2, post-mortem p-20261115T180520-8d1009,
  A2) : `registryColumns` / `parseRegistry` reconnaissent id, date, demande (sinon
  exigence), tests, version dans l'en-tête de chaque table ; jamais par position
  (sauf table sans en-tête connu : format historique). `file::cas` compte pour le
  fichier.
- **Tests du projet avant tout commit automatique de la liste** (0.182.2, A3) :
  `guardTestList` (appelé par `commitTestList`, `deliverRelease`, release de
  couloir) lance les tests du projet qui citent `TESTS.md` ou énumèrent `docs`
  / `*.md` (`readsDocs`), commande ciblée sinon `testCommand`, sous le verrou de
  suite. Rouge : liste remise comme avant, rien de commité (la release part sans
  elle), chef prévenu `[LISTE DES TESTS NON COMMITÉE]`. **Ne jamais affaiblir le
  test d'un projet pour faire passer la liste.**
- Page avec le dernier résultat : `node scripts/test-catalog.mjs page . --out
  f.md --html f.html [--extra retires.json]` ; première génération de la flotte :
  `fleet [--commit] [--skip …]`.
- Recettes : `_test_test_catalog.mjs`, HTTP `project-tests`, navigateur
  `project-tests-tab`.

## Voie express des petites livraisons (0.185.0)

Accord utilisateur (2026-11-17), « oui », à « une voie express pour les petites
modifications : seulement les tests des fichiers touchés, quelques minutes, puis la
production immédiatement. La vérification large passerait ensuite, en
arrière-plan » (plainte : « C'est exessivement long pour juste rajouter des fichiers
à accepter. Ce n'est pas acceptable du tout »).

- `scripts/express-delivery.mjs`, **seul juge** de « petit » (`decideExpress`, pur ;
  `expressPlan` sur le dépôt) : aucun fichier dans `RISK_ZONES` (serveur, dispatch,
  moteur, routage, sécurité, autorisations, mise en prod, outillage des tests,
  `turn-core.js`, garde-fous, dépendances, doublures des models), au plus
  `EXPRESS_LIMITS` (5 fichiers de code, 250 lignes ; tests, `tests/**`, docs, Android
  et version seule non comptés), chaque fichier de code testé DIRECTEMENT (suite
  dédiée, suite qui le nomme ou l'importe, parcours qui le nomme ou nomme sa
  globale), au plus 10 suites directes et 6 parcours. **Toute nouvelle zone
  sensible va dans `RISK_ZONES`.**
- `regression.mjs --targeted` l'applique de lui-même et l'affiche (« Voie EXPRESS :
  OUI / non — raisons ») ; express : socle + suites directes + parcours qui couvrent
  exactement les fichiers (`check` filtré par `onlyChecks`, avec `load`/`sync`),
  délai 10 min, rapport `selection.kind: 'express'`. `--no-express` : la ciblée
  habituelle. Seulement là où la vérification large suivra (`expressAvailable` :
  instance de dev, mise en prod automatique active ; `ORCH_EXPRESS=0|1`).
- Après la mise en prod (`auto-release.mjs watch`, `EXPRESS_FOLLOWUP_STATUSES`) :
  `followupForVersion`, une fois par version (`logs/auto-release/express-<v>.json`) :
  `regression.mjs --ref <release> --perimeters --since <base express>`, rapport
  `.regress/report-express-after-<v>.json`, compté par `DEV_TESTS_RULE` (un rouge
  bloque le bond suivant jusqu'à un vert). Rouge ⇒ chef prévenu + correction
  envoyée au musicien de dev ; **jamais de retour en arrière**. La complète reste
  celle de l'inactivité.
- Mesures : `CHANGELOG.md` 0.185.0. Recette : `_test_express_delivery.mjs`.

## Une étape de correction ne lance jamais la suite complète (0.185.2)

« oui » de l'utilisateur (2026-11-18) après l'Incident p-20261118T133405-3870a4 (suite
complète de ~15 min, délai de 10 min, aucun test en échec, boucle).

- `stepSuiteRule` (`pipeline-engine.mjs`, pur) : hors Développement (qui garde son levier
  `targetedTests`), une étape au critère rouge / vert / refactor / rouge-vert lance les tests
  ciblés (tests en échec à l'ouverture de l'Incident, `run.json.failingAtStart` lu dans le
  rapport du lanceur, `Speed.failingTestFiles` ; tests modifiés ; tests que les changements
  atteignent) ; Livrer et les contrôles du catalogue aussi quand la non-régression a
  posteriori est allumée. Complète seulement si le ciblage est impossible ET sans inactivité.
- Départ d'un Incident arrêté au délai sans échec nommé (`incidentStartOutcome`) : ne
  « reproduit » pas le problème, le test qui le reproduit est écrit.
- Délai dépassé sans échec : cause `suite_timeout` (`pause-diagnosis.mjs`), choix « allonger
  le délai » (effet `slowTests`, `run.json.testTimeoutFactor`, ×4 au plus), « chercher le
  blocage », « relancer l'étape », « abandonner » ; jamais « changer d'approche ».
- Redémarrage inutile (moteur). Recette : `_test_fix_steps_targeted.mjs`.

## Commande de tests : rien ne lui survit, jamais rejouée bloquée (0.194.0)

Demande utilisateur (2026-11-23) : « si c'est modifier le pipeline pour que tout teste qui lance un
navigateur headless le ferme quand il a fini alors c'est à Orchestrateur de le faire […] je ne comprends
pas pourquoi tu laisses rejouer des tests qui ne servent à rien et qui font perdre énormément de temps »
(navigateurs headless laissés ouverts : sortie gardée ouverte, suite arrêtée à 25 min sans échec, seul le
shell tué, l'étape rejouée pendant des heures).

- **`scripts/test-process.mjs`, seul lanceur d'une commande de tests** (`runTestCommandSync`,
  `runTestCommandAsync`) : moteur (étapes, livraison, scanners), contrôle de l'arbre final, garde de la
  liste des tests, copie propre, a posteriori, suites de `regression.mjs`, contrôle de release des
  couloirs, onboarding. **Toute nouvelle commande de tests passe par lui.** Arbre suivi (relevé toutes les
  5 s, pid + heure de création ; parent mort = toujours à la commande ; `test-process-hook.cjs` chargé par
  `NODE_OPTIONS` note chaque enfant d'un processus node ; dossier temporaire privé, reconnu dans la ligne
  de commande d'un navigateur). Fin = sortie du processus lancé ; sortie encore tenue 3 s après =
  `heldOpen`. À la fin, délai compris : tout ce qui vit encore est tué et nommé (`leftovers`, navigateurs
  d'abord, avec le test qui les a lancés). `ORCH_TEST_TREE=0`, `ORCH_TEST_PRIVATE_TMP=0`,
  `ORCH_TEST_HOOK=0` coupent chaque partie.
- **Jamais rejouée** (`testStuck`) : une étape dont la suite ne s'est pas terminée seule sans test en échec
  nommé (délai, ou sortie tenue par un reste) met en pause après cet essai (`pipeline_suite_stuck`) ;
  cause `lingering_process`, choix « corriger la fermeture » / « abandonner », jamais « relancer
  l'étape » ni « allonger le délai » ; pause de processus (chef). Restes fermés :
  `system/pipeline_leftover_processes`.
- **Coupée au délai ≠ processus restés ouverts** (0.219.4, exécution p-20261127T131756-bcc958 : livraison
  de 126 suites arrêtée à 30 min, « cmd.exe ×1, node.exe ×4, git.exe ×1 » pris pour une fuite alors que
  c'était la vérification en cours ; aucune suite ne fuyait). Le reste qui est la commande de tests
  elle-même porte `command: true` ; `cutAtDeadline(t)` = délai + commande encore vivante + aucun
  navigateur. Alors la sortie dit « délai atteint, commande de tests encore en cours », `suiteFailWhy` ne
  parle pas de processus restés ouverts et `diagnosePause` donne `suite_timeout` (processus en cours en
  preuve), jamais `lingering_process`. Un navigateur parmi les restes, ou une sortie tenue après la fin de
  la commande (`heldOpen`), restent `lingering_process`.
- **Tests ciblés** : la déduction ne garde plus les chemins ou motifs du script (`optionsOnly`), et couvre
  pytest de tout interpréteur, vitest / jest / mocha (`npx`), Gradle suivi d'options. Les
  autres : `node scripts/targeted-tests.mjs report` (toute la flotte, commande proposée) puis
  `set <projet> "<cmd {files}>"` (vérifiée sur un fichier de test, commit de `pipeline.json` seul, sans
  push ; refusé pendant un tour, un couloir ou une exécution en cours ou en pause).
- Redémarrage inutile (moteur, runners, dispatch).
- Recette : `_test_test_process.mjs` (série).

## Moins de tests par étape, jamais la complète à la livraison (0.197.0)

Décisions utilisateur (2026-11-23) : « psyAI : je valide tes propositions », puis « arrête le
teste en cours et passe à la modif directe qui diminue le volume des tests » (petite correction :
84 fichiers de test sur 98 « ciblés », dont 79 d'exigence, ~15 min par étape ; livraison qui relance
`npm test`, arrêtée au délai sans échec, diagnostiquée « échec sans test nommé »).

Seulement quand la complète tourne a posteriori pour le projet (`idleRegression`, `ctx.idleRegression`) :
- **Rattachement direct** (`selectForChanged`, `lean`) : un test est lancé s'il importe LUI-MÊME un
  fichier modifié (`importDepths` = 1) ou le nomme ; tests d'exigence compris, même règle. Atteint
  seulement par d'autres modules : laissé à la complète (`deferred`, dit dans
  `pipeline_suite_targeted`) ; un fichier sans test direct lance les plus proches (plus petite
  distance d'import). Sans a posteriori : toute la clôture d'imports, comme avant.
- **Commentaire ≠ lecture** : `readersOf` ne cherche que dans le code (`codeOnly` : blocs `/* */`,
  lignes `//`, `#`, ` * ` retirés).
- **Fichiers de tenue : lecture réelle seulement** (toujours, 2026-11-27, « orchestrateur-dev est
  reparti sur une non regression de 115 points ») : pour `package.json`, les fichiers de version, le
  CHANGELOG, le registre et la doc (`isUpkeep`), `readersOf(…, {strict})` passe par
  `readsProjectFile` : une chaîne qui porte exactement le chemin, premier argument d'un appel de
  lecture (`readFileSync('CHANGELOG.md'`, `new URL('../docs/X.md', …)`, `open("…")`), fin d'un chemin
  construit depuis une racine du projet (`ROOT`, `REPO…`, `HERE`, `__dirname`, `process.cwd()`,
  `Path(__file__).parent`), ou constante ensuite lue. Écartés : fixture d'un projet temporaire
  (`path.join(P, 'package.json')`, `w('CHANGELOG.md', …)`), valeur de config, liste, `.includes`,
  titre ou message. Sur ce dépôt : 127 faux lecteurs sur 272 suites → 15 vrais ; avant, chaque
  livraison dépassait `citedTestsMax` (suite entière de la zone) ou lançait ~115 suites au contrôle
  de l'arbre final. Les autres fichiers (code d'une autre zone, .html lu par un pytest) gardent la
  recherche par nom. Test : `_test_lean_test_volume.mjs` §6.
- **Livraison** : `runReleaseTreeCheck(…, {lean})` (via `finalTreeCheck`) ne lance jamais la suite
  entière : les lecteurs de ce que la livraison écrit, quel que soit leur nombre, sinon reportés
  (`deferred`).
- **Délai dépassé** (toujours) : `deliverRelease` garde `timedOut`, `ms` du contrôle et le dit
  (« arrêtée à son délai après N min, code null — suite trop longue / délai dépassé ») ; diagnostic
  `suite_timeout` (« Suite trop longue / délai dépassé », durée toujours donnée), étape mise en pause
  aussitôt (`testStuck`), jamais `no_failure`.
- Une vérification lourde à la fois par projet : le verrou de suite (0.158.0) le fait déjà pour toute
  commande de tests, ciblée comprise.
- Redémarrage inutile (moteur, livraison). Recette : `_test_lean_test_volume.mjs`.

## Sélection ciblée affinée par la carte de couverture (0.213.0)

Demande utilisateur (2026-11-26) : « Je vois qu'il y a 139 tests en cours. Est-ce que le developpement
qui a été fait a vraiment besoin d'autant ? », « Il reste 90 tests à faire, c'est trop long. Arrête
les », « Puis fait affiner » (65 lignes de `dispatch.mjs` : toutes les suites qui NOMMENT dispatch.mjs).

- **Carte** (`scripts/coverage-map.mjs`, seul lecteur et écrivain de `.regress/coverage-map.json` de la
  copie principale, couloirs compris) : par suite réussie, les lignes de chaque fichier de code du dépôt
  réellement exécutées (couverture V8 de tous ses processus node, `NODE_V8_COVERAGE`), avec le blob git
  du fichier. Écrite par `regression.mjs --coverage-map`, passé par la complète a posteriori
  (`idleRegression.full`). Une copie d'un fichier lancée hors du dépôt compte pour lui (chemin relatif).
- **Finesse**, seulement là où la complète a posteriori existe (lean du moteur, `--no-full` de la
  ciblée ; jamais `--no-cap`) : une suite liée à un fichier de code modifié reste si la carte montre
  qu'elle exécute une ligne modifiée (diff traduit vers la version vue par la carte). **Tout doute garde
  la suite** et le dit : carte absente, suite modifiée depuis, lignes modifiées depuis la carte, version
  introuvable, fichier non code ou nouveau, aucune exécution relevée (processus tué de force : aucune
  couverture écrite). Jamais vidée par la finesse. Sortie : « n retenue(s) sur N », chaque suite écartée
  avec sa raison (`refined` de `pipeline_suite_targeted`, `selection.dropped`).
- Limite connue : un appel ajouté depuis la carte n'est vu qu'à son rafraîchissement (la complète le
  rattrape).
- Redémarrage inutile. Recette : `_test_coverage_refine.mjs`.
- **Carte remplie suite par suite** (2026-11-28, « Pourquoi l'orchestrateur-dev en est à faire 141 tests ? ») :
  la complète a posteriori est arrêtée avant sa fin presque à chaque fois (utilisateur revenu, musicien en
  cours) et n'écrivait la carte qu'à la toute fin : la carte n'a jamais existé. Chaque suite réussie est
  désormais enregistrée aussitôt (`recordSuites` par suite, sous verrou), et sous `--coverage-map` les
  suites passent dans l'ordre `refreshOrder` : absentes de la carte, puis modifiées depuis leur entrée,
  puis les plus anciennes. Chaque complète interrompue étend la carte. Âge toujours dit
  (`mapAgeText` : « carte de couverture du … (il y a N h), n suite(s) » ou « aucune suite enregistrée »),
  dans la console de la ciblée et le texte de l'étape. Recette : `_test_selection_own_registry.mjs` §3.
- **Lignes d'import** (même jour, mesuré sur le même cas) : un `import` ajouté en tête de `pipeline-engine.mjs`
  gardait 27 suites qui n'exécutaient aucune autre ligne modifiée (tout importateur « exécute » les imports au
  chargement). `withoutImportLines` / `importLineSet` retirent des lignes touchées les déclarations d'import
  et de ré-export de premier niveau (multi-lignes comprises, jamais `import()`) ; un fichier dont seuls les
  imports changent garde toutes ses lignes (doute). Cas mesuré : 126 → 92 suites, mais 50 → 48 min : la
  durée est faite à 40 min par 22 suites en série (`SERIAL_SUITES`), presque toutes liées aux lignes
  modifiées du moteur.

## Un test d'exigence ne part que pour SA ligne du registre (2026-11-28)

Question de l'utilisateur : « Pourquoi l'orchestrateur-dev en est à faire 141 tests ? » (étape 4b de
p-20261128T125647-4de969 : « 141 fichier(s) de test sur 283 (dont 140 d'exigence) »). Rejoué : 97 suites
liées à un seul fichier central modifié (`pipeline-engine.mjs`), 6 tests Android retenus parce que le
registre changeait, et « dont N d'exigence » ne comptait que les tests retenus que le registre cite (presque
toutes les suites), lu à tort comme la cause.

- Étapes (`selectTargetedTests`, avec une base) : un lecteur du registre (`cfg.requirements`) n'est retenu
  que si une ligne ajoutée ou retirée du registre le nomme (`ownRegistryReaders`, `changedLinesOf`), ou s'il
  déclare lire tout le registre (`// reads-output-of: docs/USER_REQUIREMENTS.md`, `declaredReaders`, déplacé
  dans `coverage-map.mjs` et réexporté par `regression-targets.mjs`). Sans base : tous restent (doute). Le
  contrôle de livraison garde tous les lecteurs. Même principe que les fichiers de tenue (0.219.1).
- Texte de l'étape : les causes par fichier modifié (`selectionCauses` : « surtout 97 par
  scripts/pipeline-engine.mjs, … »), puis « N cité(s) au registre des exigences ».
- Recette : `_test_selection_own_registry.mjs`.

## Un test qui lit le texte ou la sortie d'un module lui est rattaché (0.223.0)

Tâche du chef (2026-11-28), question de l'utilisateur : « avec ce qui est déjà dans la queue et va passer en
prod, ça n'arrivera plus n'est-ce pas ? ». v0.222.0 a été refusée au contrôle de mise en prod :
`_test_parallel_suites.mjs` vérifie, en lisant le source de `regression.mjs`, la forme de l'entrée du rapport
qu'il écrit ; le changement de cette entrée a choisi 139 suites couvrantes et le plafond de 15 a écarté
celle-ci pendant la livraison (rejoué : « plafond de 15 suites ciblées dépassé »).

- **Lecteur** (`readerLinks` de `regression-targets.mjs`, détection par le programme) : une suite qui NOMME un
  fichier de code modifié et dont une ligne de vérification (`.test(`, `.includes(`, `.match(`…) contient un
  fragment de `READER_FRAGMENT` (30) caractères d'une ligne ajoutée ou retirée de ce fichier (échappements des
  motifs retirés ; un fragment fait seulement de mots-clés et de ponctuation ne compte pas) ; ou une suite qui
  déclare dans son en-tête `// reads-output-of: <module>` (rattachement à la main, pour une sortie que la
  détection ne voit pas : `_test_parallel_suites.mjs` → `scripts/regression.mjs`).
- Un lecteur est choisi avec la raison « vérifie le texte modifié de … » ou « lit la sortie de … » : **jamais
  plafonné, jamais écarté par la carte de couverture** (qui ne voit pas un fichier lu comme du texte). Un
  changement ailleurs dans le module laisse la suite au plafond, comme avant.
- Mise en prod : sa sélection (`--no-full --no-cap`) joue aussi les lecteurs ; la réutilisation des
  vérifications déjà faites (accélération du contrôle de mise en prod) passe par la même sélection, donc un
  lecteur concerné par un changement n'est jamais réutilisé. Le scénario exact (format changé, lecteur non
  rattaché à la main ⇒ rouge avant la prod) est rejoué par `_test_reader_tests.mjs` (avec la réutilisation dès
  que `verified-reuse.mjs` est présent).
- Livraison d'une tâche directe : la relecture des tests et l'essai des lecteurs passent avant la vérification
  `verify-job --commit` ([turns-queue.md](turns-queue.md), « Relecture des tests d'une livraison directe »).
- Redémarrage inutile. Recette : `_test_reader_tests.mjs`.

## Le test propre d'un fichier modifié est toujours joué (0.227.2)

Décision du chef (2026-11-29), après le refus de v0.227.0 (parité Android rouge au tag, écartée par le
plafond pendant le développement) : « le plafond de 15 suites de la vérification ciblée doit toujours garder
les tests propres à un fichier modifié (ici android/ et docs/ANDROID-PARITY.md), avec test de
non-régression ».

- **Test propre** (`ownSuites` de `regression-targets.mjs`) : la suite nommée d'après un fichier de code
  modifié (`_test_<stem>.mjs`), ou une suite qui déclare dans son en-tête `// owns: android/,
  docs/ANDROID-PARITY.md` (un chemin, un dossier finissant par `/`, ou `dossier/**`). Elle est choisie avec la
  raison « test propre de … », même pour un document ou un fichier hors périmètre : **jamais plafonnée, jamais
  écartée par la carte de couverture**. Le plafond s'applique toujours aux autres suites couvrantes.
- `_test_android_parity.mjs` possède `android/` et `docs/ANDROID-PARITY.md`.
- Redémarrage inutile. Recette : `_test_own_tests.mjs`.

## Un nettoyage ne tue que ce qui est prouvé à nous ; jamais `taskkill /T` (0.217.1)

Incident (2026-11-26) : « Je viens de revenir tous les navigateurs étaient fermés. Regardes
pouquoi. » La fin du contrôle de mise en prod de v0.215.0 a fermé les Chrome de l'utilisateur, dont
le Chrome KDP d'un autre projet (`logs/browser-rule.ndjson` : `kdp_browser_profile`, « seen: tree »).

- **`scripts/proc-tree.mjs`, seule règle d'appartenance et seule mise à mort** des nettoyages de tests
  et de navigateurs : table des processus (`listProcesses`, horodatée), `provenChild` (enfant créé
  après son parent ET pendant que ce pid était encore le sien : parent vivant dans le même relevé, ou
  enfant né avant la dernière fois où le parent a été vu et avant tout nouveau détenteur du pid),
  `provenTree`, `killExact` (pids exacts), `killProvenTree(pid, {notAfter|created})` (identité de la
  racine vérifiée : un pid réutilisé plus tard n'est jamais touché).
- **Jamais `taskkill /T`** dans un module qui importe `proc-tree.mjs` (contrôlé par la recette) :
  `/T` suit des `ParentProcessId` périmés sans vérifier les heures de création. Jamais par nom
  d'exécutable, jamais « apparu pendant les tests ».
- Suivi d'une commande de tests (`test-process.mjs`, `createTracker`) : racines = ce que le lanceur a
  lancé et ce que le crochet a noté, **avec l'heure** (`pid ppid ms`) ; un pid sans heure ne prouve
  rien ; un processus nommant le dossier temporaire privé de la commande reste à elle.
- Restent avec `/T` (hors nettoyage de tests) : `kill-stalled.mjs`, `server-instance.mjs`,
  `dispatch.mjs`, `_regression_sandbox.mjs`, `remote-browser.mjs`.
- Redémarrage inutile (lanceurs, crochet, gardiens actifs tout de suite).
- Recette : `_test_cleanup_proven_tree.mjs`.

## Une suite de tests = un seul navigateur, une seule session (0.196.0)

Règle utilisateur (2026-11-23) : « des tests qui n'utilisent qu'un seul navigateur et une seule
session : ça ne devrait pas être géré par l'orchestrateur ? tous les musiciens doivent appliquer cette
règle », puis « go pour la règle du navigateur ». La fermeture des restes est celle de 0.194.0 / 0.195.0.

- **Compté par le code** (`scripts/browser-rule.mjs`, appelé par `test-process.mjs`) : chaque commande
  de tests compte ses lancements de navigateur (crochet : exécutable, profil, fichier de test ; plus le
  relevé de l'arbre ; sous-processus et relance d'Edge = même lancement). Plus d'un = règle non
  respectée : fin de la sortie des tests, `system/pipeline_browser_rule` dans le journal du musicien,
  `logs/browser-rule.ndjson`, champ `browserRule` du résultat. **Toute nouvelle commande de tests passe
  par `test-process.mjs`** (règle de 0.194.0) : elle est donc comptée.
- **Navigateur partagé** : `.orchestrateur/pipeline.json` → `"browser": {"shared": true}` ⇒ UN Edge
  (sinon Chrome) sans écran lancé avant la commande, adresse dans `ORCH_BROWSER_CDP` /
  `ORCH_BROWSER_WS`, tué avec son profil après (gardien `browser-guard.mjs`). Jamais compté ; une
  commande imbriquée réutilise celui du parent. Désactivable pour un essai : `ORCH_SHARED_BROWSER=0`.
- **Imposée** : `"browser": {"enforce": true}` ⇒ plus d'un lancement = résultat ROUGE (« tests verts,
  mais règle du navigateur NON RESPECTÉE »). Posée par le projet une fois conforme. Sans elle : signalé,
  jamais bloquant.
- **Commandes imbriquées** (`regression.mjs` lance chaque suite par `test-process.mjs`) : un navigateur
  compté par la commande interne ne l'est pas par l'externe (`ORCH_BROWSER_ACCOUNTED`). Pour ce dépôt,
  une suite = un fichier `_test_*.mjs`. 0.221.0 : chaque niveau transmet au-dessus ce qu'il a compté
  ET ce que ses commandes internes lui ont transmis, plus son navigateur partagé : sur trois niveaux
  (vérification → suite → commande d'un projet de test), les navigateurs du projet de test étaient
  recomptés par la vérification (les « 3 navigateurs » de `tests/two.test.mjs`).
- **Ce dépôt la respecte et l'impose** (0.221.0, demande du 2026-11-26 « la vérification a lancé 27
  navigateurs au lieu d'un seul par suite ») : `"browser": {"shared": true, "enforce": true}`.
  `launchHeadless` (`headless-browser.mjs`) se connecte à `ORCH_BROWSER_CDP` quand il est posé ; son
  `close()` ferme ce que CETTE session a créé (contextes, pages : sur CDP, `browser.contexts()` montre
  aussi ceux des autres suites) puis se déconnecte, le navigateur reste. `executablePath` explicite ou
  navigateur injoignable = lancement normal, donc compté. `regression.mjs` lancé sans commande
  englobante démarre UN navigateur pour tout le passage (`startRunBrowser`), hérité par les suites,
  l'instance de test et l'étage navigateur.
- **Exemption à l'exécution** (0.221.0) : une commande `node <fichier>.mjs` dont le fichier porte une
  LIGNE de commentaire `// browser-rule: exempt <raison>` (`exemptionOf`) ne reçoit pas de navigateur
  partagé (ni celui d'un parent), n'est jamais rendue rouge par la règle ; la raison est écrite en tête
  de sa sortie et au registre (`exempt`). Une seule suite exemptée dans ce dépôt :
  `_test_headless_browser_guard.mjs` (elle teste le lanceur : 5 vrais navigateurs, propriétaires tués
  exprès). Toute nouvelle exemption se signale dans le compte rendu, jamais en silence.
- Recette : `_test_browser_rule.mjs`, `_test_browser_rule_own_repo.mjs`.
- **Consigne** : `data/browser-test-rule.md`, injectée par `dispatch.mjs` à tout tour qui écrit des
  tests ou du code (`writesTests`), tout fournisseur, jamais le chef.
- **Audit** (lecture seule) : `node scripts/browser-rule.mjs audit [--project p] [--json] [--md <fichier
  hors dépôt>]` (noms de projets privés : jamais dans le dépôt) ; lancements des fichiers de test
  suivis, fonctions d'aide comptées là où elles sont appelées, fixtures pytest de session, marque
  `browser-rule: exempt <raison>` (ex. `_test_headless_browser_guard.mjs`, qui teste le lanceur), plus la
  dernière observation du registre. `ledger [--n N]`.
- Redémarrage inutile (moteur, runners, dispatch). Recette : `_test_browser_rule.mjs`.

## Test non exécuté = erreur de l'outillage, jamais un verdict (2026-11-24)

Exécution p-20261124T133856-86833f : aucune des suites neuves n'avait été lancée à l'étape Rouge ;
le moteur en a conclu « le test n'échoue pas », a retiré le code et accepté des items « déjà
couverts » (commits de tests seuls).

- **Nouvelle suite toujours ciblée** (`runnableTests` de `pipeline-speed.mjs`) : un
  `scripts/_test_*.mjs` est une suite exécutable même sans déclaration `test(` et sans périmètre.
  Données, fixtures et `_regression*.mjs` n'en sont pas.
- **Preuve d'exécution** : aux contrôles Rouge et Rouge-vert (déjà couvert, rouge sans le code,
  vert), la commande CIBLÉE reçoit `ORCH_REQUIRE_EXECUTION=1` (jamais la suite complète).
- **Contrat de `scripts/regression-files.mjs`** avec cette variable : rien à lancer, `--dry-run`
  ou suite demandée ni OK ni KO dans le rapport ⇒ ligne « [regression-files] erreur d'outillage :
  … », sortie non nulle (**70** si `regression.mjs` sortait en 0). Le lancement écrit son propre
  rapport (`.regress/report-launch-<pid>.json`), renommé ensuite en `report-worktree.json` (lu par
  le garde-fou de livraison) ; la variable n'est pas transmise aux suites. Sans elle, comportement
  inchangé. Un lanceur d'un autre projet qui sort vert sans rien exécuter n'est détecté que par la
  liste des fichiers ciblés (`ranFiles`) ou une suite sautée.
- **Moteur** (`executionProblem`, `pipeline-engine.mjs`) : suite sautée, test de l'item hors de la
  sélection ou signalé non joué ⇒ aucun verdict (ni passant, ni échouant, ni DEJA_COUVERT), aucun
  nouvel essai ni repli 4a/4b : `system/pipeline_tooling_error`, défaut « outillage » rapporté,
  pause.
- **Cause `tooling`** (`pause-diagnosis.mjs`) : « réparé » (recommandé, l'outillage a été réparé)
  ou « changer d'approche » (placer et nommer le test là où la ciblée l'exécute). Pause de
  processus : le chef peut choisir « changer d'approche », jamais « réparé ».
- Redémarrage inutile (moteur, lanceur). Recettes : `_test_new_suite_selected.mjs`,
  `_test_launcher_execution_proof.mjs`, `_test_rouge_execution_proof.mjs`.

- **Rejouer des parcours précis** (0.218.1) : `node scripts/regression.mjs --only-checks
  http:<id>,navigateur:<id> --no-suites` (mode « partial »), pour les parcours rouges d'un refus
  de mise en prod. Un parcours rejoué (0.211.0) doit être un vrai 2ᵉ essai : identifiants propres
  à l'essai (`toolUseId`), aucune demande laissée en attente par le 1ᵉʳ ; ses délais tiennent sur
  une machine chargée (contrôle de release, ~440 suites), sans changer ce qu'il vérifie.

## Sélection ciblée d'une étape bornée ; délai dépassé ≠ processus resté ouvert (2026-11-27)

Tâche directe du chef (p-20261126T225926-c2a62e et p-20261126T050519-84ec95, deux fois chacune) :
le levier `targetedTests` liait 199 suites (toutes celles qui NOMMENT un fichier modifié) pour une
étape de 30 min ; au délai, la suite en série alors en cours était tuée avec ses enfants, et la pause
disait « processus jamais fermé » — seule, cette suite se termine sans rien laisser.

- `capLinkedTests` / `leanMax` (`pipeline-speed.mjs`), en mode lean seulement (complète a
  posteriori) : au plus `targetedMax` (`.orchestrateur/pipeline.json`, défaut 15) tests liés ; tests
  modifiés, en échec à l'Incident, lecteurs et test dédié (`_test_<nom>`) jamais écartés ; ceux qui
  importent avant ceux qui nomment ; le reste listé (`capped`, `deferred`, `pipeline_suite_targeted`).
- `leakedLeftovers` (`test-process.mjs`) : « processus resté ouvert » seulement si la sortie a été
  gardée ouverte après la fin, ou si un navigateur reste vivant ; des processus ordinaires vivants au
  délai sont les tests en cours ⇒ `suite_timeout` (« suite trop longue »).
- Recette : `_test_targeted_cap.mjs`.
