# Prod and dev instances, prod jumps, automatic release

Page of the orchestrator's development notes, split out of `CLAUDE.md` (2026-11-26). Read it before tagging, releasing, touching prod-jump/auto-release, or anything about the prod checkout. `CLAUDE.md` keeps the rules that apply to every turn and the index of these pages.

The sections below were moved verbatim from `CLAUDE.md`, in their original language and order; each heading keeps the version that introduced it.

## Prod et dev : `orchestrateur-dev` (0.68.0)

Décision utilisateur (2026-10-10) : la prod reste figée sur une version, le
développement continue sur un autre musicien, et la prod « fera des bons quand
ce sera utile ». Procédure complète : `docs/DEV-PROD.md`.

- **Prod** : musicien `orchestrateur`, `I:\orchestrateur`, port 7777, figée
  sur un tag (`v0.67.1` au départ).
- **Dev** : musicien `orchestrateur-dev` (`devOf: orchestrateur`, `port:
  7778` dans config.json), `I:\Dev\orchestrateur-dev`, branche `dev`.
  - C'est un **clone indépendant**, jamais un worktree : un worktree
    partagerait le `.git` de la prod.
  - Remote `prod` en lecture seule (push URL `NO_PUSH_TO_PROD_REPO`).
  - Fichiers locaux : `.orchestrateur-instance.json` (rôle, port, journaux,
    tag de base), `CLAUDE.local.md` (règles du musicien dev), son propre
    `.token`.
  - Pas de serveur à elle. Une instance vivante ne passe que par le bac à
    sable : `node scripts/regression.mjs --keep --no-suites --no-browser
    --port 7778`. `--port` refuse 7777 et un port occupé.
- **Bond** (automatique depuis 0.182.0, voir plus bas ; jamais lancé à la main par le musicien dev) : tag
  `vX.Y.Z` vérifié dans la dev, puis, dans la prod sans tour en cours,
  `git tag -a prod-before-vX.Y.Z`, `git merge --ff-only vX.Y.Z`, puis
  redémarrage par le chef quand la flotte est au repos, puis non-régression
  sur orchestrateur-dev. **Retour arrière** : `git reset --hard
  prod-before-vX.Y.Z`, redémarrage, non-régression sur orchestrateur-dev.
- **Jamais de non-régression dans la prod** (0.125.0). Règle utilisateur,
  rappelée le 2026-10-20 : « Aucune non regression ne doit se lancer sur
  orchestrateur. C'etait une regle. Uniquement sur orchestrateur-dev ».
  `prod-jump.mjs` n'en prescrit ni n'en lance aucune (après `--apply` :
  « redémarrage par le chef quand la flotte est au repos, puis non-régression
  sur orchestrateur-dev »). `regression.mjs` **refuse** (code 65, avant toute
  écriture) quand sa racine ou `--dir` est une prod (`scripts/prod-guard.mjs` :
  `I:\orchestrateur`, instance `"role": "prod"`, `config.json` qui déclare sa
  dev par `devOf`, `ORCH_PROD_ROOTS` en ajout seulement pour les tests).
  Aucune dérogation. `--prod I:\orchestrateur` (lancé dans la dev) ne fait que
  lire le commit de la prod. Recette : `_test_no_prod_regression.mjs`.
- **Passage en prod en UNE commande** (0.167.0, règle « la mise en prod n'est
  jamais bloquee par un test de non regression. Il faut juste que,
  historiquement, les derniers tests passes lors des developpements, ne soient
  que verts, aucun rouge. ») : le chef n'écrit plus de script ;
  `node I:\Dev\orchestrateur-dev\scripts\prod-jump.mjs --tag vX.Y.Z --prod
  I:\orchestrateur --apply --restart-when-idle`. Condition unique
  `DEV_TESTS_RULE` (`devTestsVerdict`) : dernier résultat de dev de chaque test
  (`étage:nom`), depuis le commit de la prod jusqu'au tag, vert (rapports
  `report-*.json` hors `report-idle-*`, KO de `history.ndjson` au rapport
  écrasé) ; un rouge ou aucun test ⇒ refus qui le cite. Depuis 0.180.5, un test
  est suivi par son id (`étage:id`) et un test absent de l'arbre du tag (renommé
  ou supprimé, `testExistsAt`) n'est plus compté, seulement affiché ; un id ou
  libellé calculé (`'projets-' + id`) est réputé exister. La complète :
  information seulement. Puis tag de retour, avance rapide, et
  `scripts/prod-jump-restart.mjs` détaché (Win32_Process Create) : 3 contrôles
  `fleet-status --json` d'affilée à 30 s sans musicien hors chef LIVE/THINK/
  STALLED (24 h au plus ; depuis 0.191.0 seul un tour VIVANT compte : tour ou
  couloir au processus mort ignoré et nommé, `workOf` ; alerte « RELEASE NON
  SERVIE » au chef après 2 h puis toutes les 6 h, choix attendre / redémarrer
  maintenant ; couloir orphelin : `lanes.mjs recover <p> <k>`), `restart-orchestrateur.mjs`, version servie vérifiée,
  chef prévenu ; journal `logs/prod-jump/<tag>-<horodatage>.log` de la dev.
  `--apply` seul : inchangé (0.156.1). Recette : `_test_prod_jump_release.mjs`.
- **Condition de mise en prod depuis 0.211.0** (décision « oui » du 2026-11-25 :
  l'historique bloquait la prod sur des contrôles de tenue, les rouges voulus du
  TDD et des parcours instables sous charge) : `DEV_TESTS_RULE` ne décide plus.
  `--restart-when-idle` (donc auto-release) juge sur **UNE ciblée lancée sur le
  contenu exact du tag** (`scripts/release-check.mjs`, `RELEASE_TESTS_RULE`) :
  worktree détaché de la dev au tag sous `.regress/release/`, `regression.mjs
  --targeted --since <commit de la prod> --no-full --no-cap --no-express` (socle +
  tests des fichiers changés depuis la prod, jamais la complète, rien d'écarté),
  rapport `.regress/report-release-<tag>.json` seul compté (arbre et base
  vérifiés ; vert réutilisé, rouge toujours relancé ; un rapport d'étape Rouge
  jamais). L'arbre de la copie part de son vrai index (`git rev-parse --git-path
  index`, 0.227.1) : partir d'un index vide perdait les liens de sous-module du
  tag et le rapport ne correspondait jamais (v0.226.2). Le commit d'office de
  `verify-job.mjs` refuse un dépôt git imbriqué (`nestedRepos`) ; `.claude/worktrees/`
  est ignoré. **Parcours HTTP / navigateur rejoué une fois** (`scripts/flaky-tests.mjs`,
  `runCheck`, utilisé par `check` de `regression.mjs`) : vert au 2ᵉ essai =
  `flaky` (« instable », `.regress/flaky.ndjson`, ne bloque pas) ; rouge deux fois
  = KO. Instables récurrents : `node scripts/flaky-tests.mjs list`, affichés par
  prod-jump. Recettes : `_test_release_check.mjs`, `_test_prod_jump_release.mjs`.
- **Chaque release part en prod d'elle-même** (0.182.0, règle « De manière
  générale, il faut passer en prod dès qu'une release est dispo, pas besoin de
  mon accord ») : `scripts/auto-release.mjs`. Le hook `pre-commit`
  (`delivery-gate.mjs`), après avoir ACCEPTÉ un commit de version d'une
  instance de dev (`.orchestrateur-instance.json` `role: dev`), lance un
  veilleur détaché (Win32_Process Create) ; dès que la version est sur `dev`
  (couloir : après l'avance rapide ; commit annulé : abandon au bout de 3 h),
  chaque release depuis la prod sans tag reçoit `vX.Y.Z` (jamais déplacé), puis
  la plus récente passe par `prod-jump.mjs --from <copie principale de la dev>
  --apply --restart-when-idle` (condition unique inchangée). Refus = **réveil du chef** avec la cause
  (0.218.1 : avis de fin « refusé » inscrit dans le registre des processus de fond de la prod,
  clé `release-refused:<tag>`, livré par son serveur : carte dans le fil + CALLBACK_WAKE ;
  notify.mjs seulement en repli), jamais forcé, une tentative par tag (`logs/auto-release/<tag>.json`,
  `rollout --retry` après correction). **Une seule mise en prod à la fois** (0.227.5, v0.227.2 lancée
  deux fois, veilleur puis `rollout --retry`, les deux prod-jump sur la même copie `.regress/release/<tag>`
  ⇒ « non-régression périmée ») : `acquireRolloutLock`, verrou unique de l'instance (tous tags)
  `logs/auto-release/rollout.lock` (pid, tag, date ; repris si le pid est mort ou après 4 h). Le second
  lancement s'abstient (`busy`, rien effacé, pas même la trace d'un `--retry` ; en ligne de commande
  code 75) ; un veilleur dont la release est prête attend la fin de l'autre (4 h au plus, puis avis de
  fin « abandonné »). Recette : `_test_auto_release.mjs` §4b. `prod-jump --from` vaut désormais la
  copie principale de la dev ; ses derniers tests de dev lisent aussi les
  rapports des couloirs (`devCopies`) ; une attente de redémarrage dont la prod a
  quitté le tag ne redémarre pas (code 5). **Aucun push** : il reste soumis à
  l'accord de l'utilisateur. `ORCH_AUTO_RELEASE=0` le coupe (posé par
  `suite-runner.mjs` pour toute suite). Actif dès que ce `delivery-gate.mjs` est
  celui du commit de version (hook = script de la copie qui commite).
- **Services des autres projets** (même règle) : `scripts/service-rollout.mjs`.
  Un service déclaré dans `.orchestrateur/pipeline.json` → `operations.services`
  avec `"restartOnDelivery": true` (plus `versionUrl`, `versionField`,
  `idleCheck` facultatifs) est redémarré sur la version livrée (package.json,
  sinon `versionName` du gradle, sinon la version Python : pyproject.toml `[project]` /
  `[tool.poetry]`, setup.cfg, `__version__` du paquet — 0.191.1) quand personne ne l'utilise
  (`waitIdleThenRestart` : musicien ni LIVE, ni THINK, ni STALLED et `idleCheck`
  à 0, 3 fois à 30 s), puis `check.url` ; le chef reçoit la version servie (ou
  « non vérifiable » sans `versionUrl`). Balayage détaché à la fin de chaque tour
  du projet (`dispatch.mjs`) ; premier passage = version de départ notée, sans
  redémarrage. État `logs/service-rollout.json`. Recette : `_test_auto_release.mjs`.
  Sans `argv` (0.246.1) : jamais relancé, mais jamais en silence — le balayage
  note `status: "no-argv"` (version, raison) dans l'état et prévient le chef une
  fois par version ; le rapport d'une exécution de pipeline du projet a une
  section « Services » ; `node scripts/service-rollout.mjs check [--project p]`
  liste ces déclarations (code 1). La commande ajoutée, la version livrée jamais
  mise en service est relancée au balayage suivant.
- **`TODO_LIST.md` n'est pas versionné** (0.74.2, « Une TODO list ne devrait
  pas etre dans git ») : `.gitignore`, fichier gardé sur le disque. Au bond,
  `prod-jump --apply` le remet sur le disque de la prod depuis
  `prod-before-vX.Y.Z` (`keptOnDisk`). Un commit de la prod absent de la dev
  bloque le bond : `git fetch prod` puis le fusionner dans `dev` avant le tag.
  Recette : `_test_todo_untracked.mjs`.
- **Restes d'un dossier retiré** (0.240.1, refus du bond v0.239.1 par les restes non suivis
  de `android/` retiré en 0.238.0) : un chemin non suivi dont l'historique de la prod a
  supprimé du contenu suivi (`isRemovedLeftover`) n'est pas un refus ; `prod-jump --apply`
  le DÉPLACE (jamais supprimé) dans `logs/prod-jump-leftovers/<tag>-<horodatage>/` avant
  l'avance rapide, et range de même, après elle, les restes des dossiers que le tag retire.
  Tout autre fichier modifié ou non suivi reste un refus, qui nomme chaque fichier sur sa
  propre ligne (`describeDirty`) ; `refusalText` d'auto-release garde aussi les lignes de
  suite indentées. Recette : `_test_prod_jump_leftovers.mjs`.
- Contrôle : `node scripts/dev-split.mjs check`. Recette :
  `_test_dev_split.mjs`.
- **La dev peut être en service dans les pipelines** (0.113.0, « Il faut que
  orchestrateur-dev fonctionne avec des pipelines », option A). **État réel au
  2026-10-20 : HORS service** — l'utilisateur l'a retirée de
  `enforcement.projects` le 2026-10-19 ; décision 18 de
  `docs/PIPELINES-SYNTHESE.md` : la remettre en service après le bond de la
  phase 0 des pipelines (`pipeline-enforce.mjs on orchestrateur-dev`, depuis la
  prod). Quand elle est en service : `enforcement.projects` ; son
  `.orchestrateur/pipeline.json` déclare
  `node scripts/regression.mjs --targeted --no-browser` et `testTimeoutMin: 120`
  (30 jusqu'au 2026-11-29 : une étape « vert » qui touche le moteur ou dispatch.mjs
  sélectionne 147 à 218 suites, soit environ 70 à 105 min mesurées dans
  `.regress/history.ndjson`, et deux exécutions s'arrêtaient au délai)
  (délai par projet de la commande de test, `testTimeoutMs` du moteur, défaut
  10 min, plafond 120). Depuis 0.115.0 (P9 en prod), ses exécutions de
  pipeline tournent en couloir, deux à la fois (`_test_dev_pipeline_lanes.mjs`).
  Retour arrière : `pipeline-enforce.mjs off orchestrateur-dev`. Recette :
  `_test_dev_instance_pipelines.mjs`.
- Supprimer la dev : retirer l'entrée de config.json, `forgetWorkspace()`,
  supprimer le dossier. La prod n'est pas touchée.

- **Prod en retard** (0.218.1, demande du chef 2026-11-27, après 12 h de refus que personne
  n'a vus) : au-delà de 6 h entre la plus ancienne release de la dev pas en service et
  maintenant, bandeau système « ⚠ prod en retard de N h sur la dev » (`scripts/prod-lag.mjs`,
  champ `prodLag` de `/api/pupitre` et `/api/version`, recalculé toutes les 5 min ; la prod
  trouve sa dev parmi les dossiers des projets). Test `_test_prod_lag.mjs`, HTTP `prod-lag`.
