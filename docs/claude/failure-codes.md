# Stable failure codes

User decision (2026-11-26): every known pause or failure cause carries a stable code, its cause
in one sentence, its remedy and who decides. Single registry: `scripts/failure-codes.json`,
read by `scripts/failure-codes.mjs`. A new cause gets its entry there and its row below;
a code is never renamed.

## How the codes are used

- Engine: `pauseWith` puts the code and remedy at the head of the pause message and logs
  `system/pipeline_failure_code` (`auto: false`). The code comes from the diagnosed kind
  (`match.engine`), or from the test output for `TEMP_DIR_BUSY`. Unknown cause: nothing changes.
- `TEMP_DIR_BUSY` is recognised only when the busy temporary folder is the cause of the red
  (`isTempDirBusy`): an output that also shows another failure (`AssertionError`,
  `ERR_ASSERTION`, a script's `✗` line) is not retried nor coded, a real red is never hidden.
- Automatic, safe remedies (no pause, `auto: true`): `TEMP_DIR_BUSY` (the engine's suite is run
  again once, never more) and `LIMIT_REACHED` (the run waits for the reset).
  `TESTLIST_STALE` is settled by the delivery gate, which says the code (`testListNotice`) and never refuses a delivery for it.
- verify-job: the end notice carries the code (`jobCode`); no automatic rerun there. A green job
  has none. A job that is not green gets `TEMP_DIR_BUSY` when the end of its output (`job.tail`)
  shows a temporary directory Windows refused to remove, otherwise the code of its outcome
  (`match.verify`): `SUITE_TIMEOUT` for `timeout`, `PAUSED_RUN_FILES` for `refused` (a paused
  run holds the main copy: wait for it, never commit its files). Outcome `error`:
  `VERIFY_INTERRUPTED` when the job stopped without account (`interrupted`), otherwise
  `VERIFY_LAUNCH_FAILED` (detached launch or automatic relaunch impossible, launcher error);
  never `RUN_INTERRUPTED`, which is a pipeline run's. When the verification is green but the automatic commit was refused, the code
  is `CONTENT_CHANGED` (the content changed during the run, stale result) or `COMMIT_REFUSED`
  (any other refusal).
- Lane delivery: the non-integration notice starts with the code (`match.lane`).
- `UNDELIVERED_WORK` (run p-20261128T125647-4de969): in a Development delivered item by item,
  Livrer with no item pending first looks for undelivered work (`undeliveredWork`: changed
  project files, the run's own commits above the last delivery, foreign commits excepted).
  After a split (« découper », `splitOff`) that work is delivered in its own commit
  (`pipeline_leftover_delivered`, group `leftoverGroup`) before the release, as the split option
  promised; without a split the run pauses with this code, and « livrer ce qui est fait »
  (`effect.deliverLeftover`) delivers it. A run never ends « terminée » with its work out of git.
  Its summary names only its own commits (`runOwnCommits`: delivered items, releases, the
  single Livrer commit `deliveryCommit`), never the branch HEAD; none → « Aucun commit de cette
  exécution ».

- `CODEX_SANDBOX_DOWN`: recognised from codex's own lines only (`scripts/codex-sandbox.mjs`, anchored
  at the start of a line, so a quoted outage does not count). `dispatch.mjs` fails a codex turn
  (nvidia / openrouter harness included) where at least one command was refused this way and none
  ran; the code leads the result, so a pipeline pause shows it. `release-check.mjs` names it at the
  head of a refusal when the output of a red test shows it; the refusal itself stands.

## Registry

Causes and remedies are quoted from the registry (French: they are shown to the user).

| Code | Cause | Remedy | Decides |
|---|---|---|---|
| `CODEX_SANDBOX_DOWN` | Le bac à sable codex est hors service sur la machine : aucune commande n’a pu être exécutée (« connecting runner pipe-in »). | panne d’environnement : vérifier « codex sandbox cmd /c ver » en session 0 ; redémarrer le PC (à demander à l’utilisateur) peut ne pas suffire : réparer le bac à sable codex avant de relancer | utilisateur |
| `TESTLIST_STALE` | La liste générée des tests (docs/TESTS.md) ne correspond plus aux tests du contenu livré. | régénération automatique de docs/TESTS.md (node scripts/test-catalog.mjs write) | programme |
| `TEMP_DIR_BUSY` | Windows refuse de supprimer un dossier temporaire encore tenu par un processus. | relancer la suite une fois ; si le dossier reste occupé, fermer dans le test les processus qui le tiennent | programme |
| `PROCESS_LEAK` | Un processus lancé par les tests est resté ouvert et empêchait la suite de se terminer. | fermer ce processus à la fin du test qui le lance, puis relancer | chef |
| `SUITE_TIMEOUT` | Les tests n’ont pas fini dans leur délai, sans aucun test en échec. | allonger le délai ou chercher le blocage, puis relancer | chef |
| `VERSION_FILE_MISMATCH` | Une mention de version est restée à l’ancienne valeur après la livraison. | aligner la mention sur la nouvelle version, puis relancer la livraison | chef |
| `LIMIT_REACHED` | Une limite d’utilisation du model est atteinte. | reprise automatique après la réinitialisation de la limite | programme |
| `DIRTY_MAIN_COPY` | La copie principale a des modifications locales qui bloquent la livraison ou la vérification. | commiter ou retirer ces modifications (git status), puis relancer | chef |
| `PAUSED_RUN_FILES` | Une exécution de pipeline en pause garde ses fichiers non commités dans la copie principale : la vérification n’a pas été lancée. | attendre la fin ou la clôture de l’exécution en pause (ou travailler dans un couloir), puis relancer la vérification | chef |
| `VERIFY_INTERRUPTED` | La vérification s’est arrêtée sans bilan (processus arrêté ou redémarrage). | relancer la vérification avec verify-job.mjs | chef |
| `VERIFY_LAUNCH_FAILED` | La vérification n’a pas pu être lancée ou relancée par l’orchestrateur. | lire la raison dans l’avis (lancement détaché ou relance d’office impossible), corriger, puis relancer la vérification | chef |
| `CODEX_NO_USER_SESSION` | Le bac à sable codex est en panne en session 0 et aucun utilisateur n’est connecté à Windows. | ouvrir la session Windows (un écran verrouillé suffit), puis relancer | chef |
| `CODEX_BRIDGE_NO_START` | La tâche planifiée qui lance codex dans la session de l’utilisateur n’a pas démarré. | lire la raison dans le journal du tour, vérifier la session ouverte et les tâches planifiées, puis relancer | chef |
| `CODEX_BRIDGE_LOST` | Le lancement de codex dans la session de l’utilisateur a disparu avant la fin. | vérifier que la session Windows est restée ouverte, puis relancer | chef |
| `TEST_ALREADY_PASSES` | Le nouveau test passe déjà sans code nouveau. | réécrire le test ou déclarer le point déjà couvert | chef |
| `TEST_MISSING` | Aucun test n’a été écrit ni modifié. | relancer l’étape en exigeant le test | chef |
| `TEST_BROKEN` | Le test lui-même est en erreur, pas le code testé. | corriger le test, puis relancer | chef |
| `TESTS_FAILING` | Le code ne fait pas encore passer le test. | reprendre la correction du code | chef |
| `SUITE_NO_FAILURE` | La suite s’arrête en erreur sans nommer aucun test en échec. | lire la sortie complète et corriger ce qui arrête la suite | chef |
| `NO_CHANGE` | L’étape n’a modifié aucun fichier. | relancer l’étape avec une consigne plus précise | chef |
| `SECTIONS_MISSING` | Le compte rendu de l’étape n’a pas les sections exigées. | relancer l’étape | chef |
| `SCOPE_VIOLATION` | L’étape a modifié des fichiers qu’elle n’a pas le droit de toucher. | relancer l’étape sans ces fichiers, ou passer en tâche directe | chef |
| `BAD_FORMAT` | Le compte rendu de l’étape n’a pas le format exigé. | relancer l’étape | chef |
| `CITED_PATHS` | L’étape cite des chemins introuvables dans le projet. | relancer l’étape avec les bons chemins | chef |
| `FILE_MISSING` | Un fichier ou un compte rendu attendu est absent. | relancer l’étape qui doit le produire | chef |
| `NO_COMMIT` | La livraison n’a créé aucun commit. | relancer la livraison | chef |
| `DELIVERY_GATE_REFUSED` | Le hook de livraison a refusé le commit : pas de rapport vert pour cet arbre. | node scripts/regression.mjs --targeted, puis commiter à nouveau | chef |
| `DELIVERY_TESTS_RED` | La livraison casse un test du projet. | corriger le test cassé, puis relivrer | chef |
| `CRITERION_TOO_STRICT` | Un critère automatique est plus strict que le travail ne le justifie. | accepter le travail tel quel ou corriger le critère | chef |
| `REQUEST_TOO_BIG` | La demande est trop grosse pour une seule exécution. | découper la demande en plusieurs exécutions | chef |
| `REVIEW_DEFECTS` | La relecture relève encore des défauts précis. | corriger ces défauts ou les accepter explicitement | utilisateur |
| `DEPENDENCY_MISSING` | Une dépendance n’est pas installée. | installer la dépendance, puis relancer | chef |
| `PORT_BUSY` | Un port réseau est déjà occupé. | libérer le port, puis relancer | chef |
| `DISK_FULL` | Le disque est plein. | libérer de l’espace, puis relancer | utilisateur |
| `AUTH_EXPIRED` | La connexion au fournisseur a expiré. | claude /login, puis relancer | utilisateur |
| `NETWORK_DOWN` | Le réseau ou un service distant ne répond pas. | relancer quand le service répond | chef |
| `PROVIDER_DOWN` | Le fournisseur du model a une panne passagère. | relancer plus tard | chef |
| `MODEL_UNKNOWN` | Le model choisi n’existe pas ou n’est pas servi. | choisir un autre model sur la page Models | utilisateur |
| `PROVIDER_REFUSAL` | Le fournisseur du model refuse la demande. | reformuler la demande ou changer de model | utilisateur |
| `MODEL_NOT_STARTING` | Le model ne démarre pas. | tester le model (node scripts/model-backoff.mjs <exécution> test), puis relancer | chef |
| `LAUNCH_REFUSED` | L’orchestrateur a refusé de lancer l’étape. | corriger l’orchestrateur (voir le journal d’erreur du lancement) | chef |
| `TESTS_NOT_RUN` | L’outillage de tests n’a pas exécuté les tests attendus. | corriger la commande de tests du projet | chef |
| `TESTS_RED_AT_START` | Les tests du projet échouent déjà avant toute modification. | réparer d’abord les tests du projet, puis relancer | utilisateur |
| `CLASSIFIER_FAILED` | Le choix automatique (routage interne ou variante) a échoué. | redemander le choix au model | chef |
| `INFO_MISSING` | Une information de l’utilisateur est nécessaire. | répondre à la question posée | utilisateur |
| `ITEMS_SET_ASIDE` | Des items ont été mis de côté. | choisir de les reprendre ou de les abandonner | chef |
| `ASIDE_CONFLICT` | Un item mis de côté ne s’applique plus. | refaire cet item sur le code actuel | chef |
| `UNDELIVERED_WORK` | L’exécution n’a plus rien à livrer d’après elle, mais du travail reste non commité dans la copie : elle ne se déclare pas terminée. | « livrer ce qui est fait » (commit du travail puis version), ou abandonner | chef |
| `GIT_COMMIT_REFUSED` | git a refusé le commit. | lire le message de git, corriger, puis relancer | chef |
| `RUN_INTERRUPTED` | L’exécution a été interrompue. | reprendre l’exécution | chef |
| `SAME_ERROR_REPEATED` | La même erreur se répète d’un essai à l’autre. | changer d’approche ou découper | chef |
| `STEP_IMPOSSIBLE` | L’étape ne peut pas réussir par construction. | passer en tâche directe | chef |
| `AUTHORIZATION_REQUIRED` | Une action irréversible attend l’autorisation de l’utilisateur. | autoriser ou abandonner | utilisateur |
| `OPERATION_UNVERIFIED` | Une opération n’a pas produit l’effet vérifié. | vérifier l’état réel avant de relancer l’opération | chef |
| `USER_CHECKPOINT` | Un point d’arrêt où l’utilisateur décide. | valider ou corriger | utilisateur |
| `LANE_RELEASE_CHECK_FAILED` | Le contrôle de release de la branche du couloir a échoué. | fusionner la branche, corriger le test en échec, puis relivrer | chef |
| `LANE_CONFLICT` | La tâche du couloir est en conflit avec le travail déjà intégré. | fusionner la branche et résoudre le conflit, puis relivrer | chef |
| `LANE_BRANCH_CHANGED` | La copie principale a changé de branche. | revenir sur la branche d’intégration, puis relancer l’intégration | chef |
| `LANE_INTEGRATION_BUSY` | L’intégration d’une autre tâche n’a pas fini à temps. | relancer l’intégration quand l’autre est finie | chef |
| `LANE_TURN_FAILED` | Le tour du couloir a échoué : rien n’est intégré. | relancer la tâche à partir de sa branche | chef |
| `LANE_VERSION_EDITED` | La tâche a modifié la version ou le CHANGELOG directement. | remplacer la modification par un fragment changelog.d | chef |
| `LANE_FRAGMENT_INVALID` | Le fragment changelog.d de la tâche est invalide. | corriger le fragment, puis relivrer | chef |
| `CONTENT_CHANGED` | Le contenu a changé pendant la vérification : résultat périmé. | relancer la vérification sur le contenu final | chef |
| `COMMIT_REFUSED` | La vérification est verte mais le commit automatique a été refusé. | git status, puis commiter à la main ou relancer la vérification | chef |
| `APK_BEHIND` | L’APK publiée de l’app compagnon (/downloads, /api/app-update) est en retard sur le versionCode d’une release de l’app (son dépôt I:\Dev\orchestrateur-android). | construire puis publier l’APK (node I:\orchestrateur\scripts\app-publish.mjs release), lire la sortie de Gradle en cas d’échec | chef |
