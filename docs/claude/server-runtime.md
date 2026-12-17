# Server runtime: single instance, restart survival, sweeps, server logs, git calls, consoles, security review

Page of the orchestrator's development notes, split out of `CLAUDE.md` (2026-11-26). Read it when touching server.js boot/restart, sweeps, server logs, git-run.mjs, no-window.cjs or request origin checks. `CLAUDE.md` keeps the rules that apply to every turn and the index of these pages.

The sections below were moved verbatim from `CLAUDE.md`, in their original language and order; each heading keeps the version that introduced it.

## Revue du 2026-11-12 : origine des requêtes, notifications, relevé de conversation (0.177.2)

Demande utilisateur : « demandes lui de faire une revue complète du projet
orchestrateur (version dev peut-être ?) et de faire des améliorations ou
corrections dans le code et l'UI ». Revue, restes à faire et décisions
demandées : `docs/REVUE-FABLE-5.2.md`.

- **Origine** (`scripts/network-guard.mjs`) : `crossSiteWriteGuard`, juste
  après la garde réseau, refuse (403) tout POST, PUT, PATCH ou DELETE dont
  l'en-tête `Origin` désigne un autre site ; `upgradeOriginAllowed` fait de
  même à la montée WebSocket (terminal central). Sans `Origin` (scripts,
  outils, app Android) : servi. `sameOriginOnly` reste sur ses routes.
  **Un client web servi par un autre hôte que le serveur est refusé : c'est
  voulu.**
- **HTTPS sur le tailnet, port 8445** (0.226.2, tâche du chef 2026-11-29, micro de
  l'Atelier depuis le téléphone : un navigateur n'ouvre le micro qu'en contexte sûr) :
  `tailscale serve --bg --https=8445 http://127.0.0.1:7777`, tailnet seulement (jamais
  `funnel`), persistant (état de tailscaled, survit au redémarrage), jamais de portproxy.
  Retrait : `tailscale serve --https=8445 off`. Ports `serve` déjà pris par d'autres
  projets, à ne pas toucher : 443, 80, 8443, 8444, 8765, 8766 (`tailscale serve status`).
  Le serveur voit `127.0.0.1` (garde réseau satisfaite) et l'en-tête `Host` d'origine :
  une écriture de la page servie en 8445 passe `crossSiteWriteGuard`, une origine
  étrangère reste refusée (403), vérifié le 2026-11-29.
- **Notification de bureau** : titre et texte passent par l'environnement
  (`ORCH_NOTIFY_TITLE`, `ORCH_NOTIFY_BODY`). **Ne jamais interpoler un texte
  dans une commande PowerShell** : ’ ‘ ‚ ‛ ferment aussi une chaîne.
- **Mots de l'utilisateur** (`userSaid` du moteur) : lus dans
  `conversation.json` (`conversationRecord` : un message par auteur), écrit
  à côté de `conversation.md` ; jamais en découpant le texte sur les lignes
  vides. Une exécution d'un moteur antérieur garde l'ancienne lecture.
- **Port SFTP** (`ssh-server.js`, `sftpClientAllowed`) : même garde réseau,
  avant l'authentification. **Lecture web de la passerelle**
  (`localTargetProblem`) : chaque redirection contrôlée, noms résolus.
- `/api/media` : chemin réseau refusé avant tout accès au disque.
- `.env.*.tmp` ignoré par git ; `api-keys.mjs` et `permission-store.mjs`
  écrivent par `renameRetry`. « Autoriser une fois » : rendue au même appel
  (`toolUseId`) seulement.
- Interface : règle globale `prefers-reduced-motion` en fin de `styles.css`
  (toute nouvelle animation est couverte ; ne pas l'excepter).
- **Prompt long** (`dispatch.mjs`, `promptTooLongForArgv`, 12 000 caractères) :
  envoyé au CLI par l'entrée standard (stream-json, comme les images), jamais
  en argument : Windows refuse une ligne de commande de plus de 32 767
  caractères. Un lancement qui échoue écrit `result/error_spawn`.
- **Rechargement de `config.json`** (`scripts/config-reload.mjs`,
  `topLevelSync`) : toutes les clés de premier niveau sont relues, `defaults`
  compris ; `projects`, `conductor`, `ui` restent au rapprochement du serveur.
  **Toute écriture de `config.json` par le serveur passe par
  `atomicWriteJson`** (renommage avec nouveaux essais).
- **Question dans un couloir** (`turnAsks` de `lanes.mjs`) : sentinelle de
  l'utilisateur en début de ligne (règle de `TurnCore.questionOf`), sentinelle
  du chef où qu'elle soit (règle du relais).
- **Envoi en échec** (`App.sendMessage`) : bulle retirée, pièces jointes,
  citation, contexte et pipeline rétablis. **Onglet Mémoire** : `render` garde
  la saisie, le focus et le curseur.
- Redémarrage nécessaire (`server.js`, `ssh-server.js`, passerelle) ; le
  moteur et `dispatch.mjs` sont actifs tout de suite.
- Recettes : `_test_network_guard.mjs` §4 à 6, `_test_hors_pipeline_task.mjs`
  §3, `_test_responses_shim.mjs`, `_test_api_keys.mjs`,
  `_test_permission_prompt.mjs`, `_test_html_output.mjs` §7,
  `_test_turn_logs.mjs` §4, `_test_config_reload.mjs`,
  `_test_parallel_lanes.mjs` §5, navigateur `send-failed-keeps-all` et `kg-tab`.

## Décisions de la revue : source d'une notification, dossiers autorisés, téléphone (0.179.0)

Réponses de l'utilisateur (2026-11-13) : « 1.B », « 2.B avec I:\Dev par défaut,
liste paramétrable dans l'interface », « 3. A », « 4. ok », « 5. fais au plus
pressant et au plus logique d'abord ». Suite : `docs/REVUE-FABLE-5.2.md` §6.

- **Notification sans source** (`scripts/notify-source.mjs`) : `POST
  /api/notify` écrit toujours une `source` (« notification » si l'appelant ne
  se nomme pas). **Un `user_prompt` sans `source` = un message tapé par
  l'utilisateur, partout** (bulle, ouverture de tour, `userSaid`) : ne jamais
  en écrire un depuis une route joignable par un processus local.
- **Dossiers autorisés** (`scripts/project-roots.mjs`, seule source) : un
  NOUVEAU projet ajouté par `POST /api/projects` doit être strictement dans un
  dossier de `config.json` → `projectRoots` (absent = `I:\Dev`), texte ET
  chemin réel (une jonction ne sort pas) ; sinon 403. Les projets déjà inscrits
  ne sont jamais rejugés. `GET` / `PUT /api/project-roots` (`sameOriginOnly`,
  jamais de liste vide, ni lecteur entier, ni chemin réseau), fenêtre
  « + Projet ». `new-project.mjs` (CLI du chef) n'est pas concerné.
- **Téléphone, client web** : 🤖 et ⋮ affichés sous 768 px ; `.topmenu` en
  feuille fixe. Toute nouvelle entrée du menu ⋮ est donc aussi sur téléphone.
- **App Android 1.10.0** : `data/QuestionText.kt` (miroir de
  `TurnCore.questionOf` / `answerPrefix`, la limite de 0.165.0 est levée),
  `data/ResultRule.kt` (miroir de `isPhantomResult`), `ui/fleet/SendFailure.kt`
  (même règle que `App.sendMessage`).
- Redémarrage nécessaire (routes, source des notifications) ; le client web est
  lu sur le disque.
- Recettes : `_test_review_decisions.mjs`, HTTP `notify-unsourced` et
  `project-roots`, navigateur `mobile-menu`, JVM `QuestionTextTest`,
  `ResultRuleTest`, `SendFailureTest`.

## Codex sandbox health probe

`scripts/codex-health.mjs` (incident of 2026-12-16: the sandbox was down in session 0 and only
the refused prod rollouts showed it). The server runs `codex sandbox cmd /c ver` 3 minutes after
boot, then every 30 minutes (`ORCH_CODEX_HEALTH_SWEEP_MS`), Windows only, in its own context.
Failure or no answer in 60 s: ONE alert to the chef per outage (state
`logs/codex-health.json`); a recovery re-arms it. Codex not installed: silent. The probe does
not repair anything. Test: `scripts/_test_codex_health.mjs` (codex double, never the real one).

## Appels git : un seul lanceur, un délai, une erreur claire (0.193.1)

Incident (2026-11-22, [projet], deux fois) : `git write-tree` puis `git hash-object -w
--stdin-paths` « figés » 5 à 11 min, tour STALLED jusqu'à ce que le chef tue git. Demande :
« Chaque appel git de l'orchestrateur doit avoir un délai et une entrée fermée, et s'il échoue,
l'erreur doit remonter clairement au lieu de figer le tour. »

- Cause : `git` = le lanceur `Git\cmd\git.exe` (il attend son enfant, 0 CPU : c'est lui que le
  chef tuait ; le vrai git restait orphelin) ; le vrai git était lent, pas bloqué : `hash-object
  -w` sur TOUS les fichiers et `write-tree` depuis un index vide « rafraîchissent » chaque objet
  existant (~30 ms pièce sur un dépôt sans pack, des minutes sous charge) ; aucun délai.
- **`scripts/git-run.mjs`, seul lanceur de git** (`gitSync`, remplaçant de `spawnSync('git', …)` ;
  `gitBinary()` pour `execFile`) : vrai binaire (`mingw64\bin\git.exe`), entrée fermée sauf
  `input`, aucune invite, délai (3 min ; 30 min pour commit, merge, push, worktree… ;
  `ORCH_GIT_TIMEOUT_MS`, `ORCH_GIT_LONG_TIMEOUT_MS`), à l'échéance git ET ce qu'il a lancé sont
  tués, stderr dit la commande, le dossier et la durée, les rapporteurs (`onGitTimeout`) sont
  prévenus. **Tout nouvel appel à git passe par lui** (scan statique de la recette). `ORCH_GIT_BIN`
  (chemin ou argv JSON) pour les tests.
- Moteur : `snapshot()` n'écrit que les objets absents ; git muet ⇒ `GitFailure` (jamais une
  empreinte vide ou fausse, jamais « pas un dépôt git ») ; `runPipeline` / `answerPausedRun`
  écrivent `system/git_timeout`, puis `system/pipeline_git_failure` et le result `error_git`
  (« continuer » reprend à l'étape interrompue).
- Verrou de suite : empreinte du contenu sans rien écrire (`contentFingerprint`, `fp:…`), plus un
  arbre git. `worktreeTree` (relecture d'item) part de la copie de l'index du dépôt.
- Redémarrage inutile (moteur, dispatch) ; le serveur lit git par `git-graph-core.mjs` et
  `id-resolve.mjs`, servis après redémarrage. Recette : `_test_git_hang.mjs`.

## Suppression d'un worktree : les liens d'abord (0.229.1)

Tâche urgente du chef (2026-11-30) : la suppression de deux worktrees livrés, dont `node_modules`
était une jonction vers celui de la dev, a vidé `I:\Dev\orchestrateur-dev\node_modules` (7 rouges au
tag v0.228.0, vérification de v0.229.0 refusée : aucune instance de test ne trouvait `express`).
Sous Windows, `git worktree remove` — **avec ou sans `--force`** — supprime le contenu ignoré en
entrant dans les jonctions (déjà arrivé le 2026-10-30).

- Seul chemin : `scripts/worktree-remove.mjs`. `unlinkLinks(dir)` retire chaque jonction ou lien
  symbolique du dossier (sans jamais y entrer ni toucher sa cible, `.git` ignoré) ;
  `removeWorktreeSafely({repo, wt})` le fait, puis `git worktree remove --force`, le reste du dossier
  et `prune` ; un lien impossible à retirer laisse le worktree en place (jamais de suppression qui le
  suivrait). À la main : `node scripts/worktree-remove.mjs <worktree> [--repo <copie principale>]`
  (refuse la copie principale ; la branche reste).
- Appelants : `dual-run.mjs` (jonction `node_modules` des deux branches), `clean-copy-check.mjs`
  `removeWorktree` (après ses `PIPELINE_LINKS`), `release-check.mjs` `dropWorktree` (après ses
  `LOCAL_LINK`, pour tout lien laissé par une suite).
- Tests : `_test_worktree_remove.mjs` (la cause, reproduite sur une vraie jonction ; module ; CLI),
  `_test_clean_copy_check.mjs`, `_test_release_check.mjs`, `_test_dual_model.mjs`.

## Un seul processus par dossier : séparation par git (0.244.0)

Règle de l'utilisateur (2026-12-01) : « quand plusieurs process travaillent sur le même dossier, il
faut une séparation faite par git. ça ne doit pas se reproduire ». L'APK 1.18.0 de l'app compagnon a
été publiée sans la plupart de ses classes (plantage au démarrage) : le build de publication
(`app-publish.mjs`, tâche détachée), un build du musicien et la commande de test du pipeline ont
tourné en même temps dans `I:\Dev\orchestrateur-android` (post-mortem
`p-20261201T082639-aaf5b1` de ce dépôt).

- **Travail défini par un commit → sa propre copie git.** `scripts/isolated-copy.mjs`
  `createIsolatedCopy({checkout, ref, root, label, snapshot, copy})` : `git worktree add --detach` au
  commit (ou, `snapshot`, au contenu courant : `git stash create`, qui n'écrit rien dans la copie,
  plus les fichiers non suivis non ignorés), approvisionnée comme un couloir (`lanes.copy` /
  `lanes.link`, plus `copy` : fichiers ignorés nécessaires au build, ex. `local.properties`), à côté
  des couloirs du projet (`lanes.dir`) sinon `<racine>/lanes/_isolated/`, jamais dans le projet ;
  `remove()` passe par `worktree-remove.mjs`. Seul chemin pour une copie de processus.
  - `app-publish.mjs` : `ensurePublished` lit la version **au commit de release** (HEAD), construit
    TOUJOURS dans sa copie à ce commit, publie l'APK construite là, supprime la copie (même en échec) ;
    jamais une APK de la copie de travail (`--no-build` échoue au lieu d'en reprendre une) ; une
    publication lancée avant le commit de release ne publie rien de neuf.
  - `copy-build.mjs orchestrateur` (sans `--apk`) passe par `ensurePublished`.
  - Déjà isolés avant : vérification de mise en prod (`release-check.mjs`, worktree du tag), copie
    propre (`clean-copy-check.mjs`), non-régression a posteriori, couloirs.
- **Travail défini par le contenu vivant du dossier → verrou du dossier, attente.**
  `scripts/folder-lock.mjs` : un verrou par dossier (racine de la copie git ; un couloir est son
  propre dossier), fichiers dans `folderLockDir()` (`%TEMP%\orchestrateur-folder-locks`,
  `ORCH_FOLDER_LOCK_DIR` pour les tests), détenteur mort repris (`holderAlive`), rien n'est tué ;
  les descendants héritent `ORCH_FOLDER_LOCK_HELD` (jamais d'attente de leur ancêtre) ; un lancement
  détaché ne l'hérite jamais (`detachedEnv` de `bg-processes.mjs`). Ordre partout : **dossier avant
  verrou de suite** (une tâche qui tient son dossier peut lancer une suite).
  - `suite-lock.mjs` : `acquireSuiteLock({folder})` / `lockedSuiteRun` (cwd) → commandes de test du
    moteur, `verify-job.mjs`, `release-tree-check.mjs`, `test-catalog.mjs` ; `regression.mjs` tient
    `REPO`. L'attente s'annonce « suite en attente du verrou : dossier occupé, en attente : … ».
  - `pipeline-engine.mjs` : `runCommand` (build, contrôles, scanners, commandes de traduction) et la
    réparation `npm`/`pip install` tiennent leur dossier ; attente dite dans le journal du musicien.
  - `bg-task.mjs` (`bg.mjs run`) : la tâche tient son dossier, attend s'il est occupé (dit dans son
    journal et son avancement) ; `bg.mjs run --isolate` : sa propre copie du contenu courant,
    supprimée à la fin (ce qu'elle y écrit disparaît avec elle).
  - `copy-build.mjs <projet>` : lit les sorties de build sous le verrou du dossier (refus, code 3,
    après 30 min d'attente).
- Limite assumée : le tour d'un musicien (`claude -p`) et les commandes qu'il tape lui-même ne
  prennent pas le verrou (il est le propriétaire de sa copie ; la règle TEST PÉRIMÉ le couvre) ; tout
  ce que l'orchestrateur lance, lui, s'isole ou attend.
- Test : `_test_folder_isolation.mjs` (vrais processus concurrents : la course reproduite sans la
  règle, commande de test et tâche détachée jamais chevauchées dans les deux ordres, `--isolate`,
  publication au commit dans sa copie, héritage, moteur) ; `_test_app_publish.mjs`.

## Aucune fenêtre console visible (0.196.0)

Demande utilisateur (2026-11-23) : « Il y a plein de fenetres node qui s'ouvrent et se ferment, de
quoi s'agit-il ? », puis « ok » à la correction.

- `scripts/no-window.cjs` : `windowsHide: true` par défaut pour tout `spawn`, `spawnSync`, `exec`,
  `execSync`, `execFile`, `execFileSync`, `fork` du processus (un `false` explicite est gardé), et
  transmis aux enfants node par `NODE_OPTIONS --require` (`node -e`, doublures). **Tout fichier du
  dépôt qui utilise `child_process` le charge** (`import './no-window.cjs'` ou `require`), contrôlé
  statiquement. Classé transverse dans la carte des périmètres.
- **Tout `Win32_Process Create` passe par `wmiCreateScript`** (`ShowWindow` 0) ; sans lui, WMI montre
  la console du programme lancé. Seule exception : la commande que la consigne des musiciens leur
  propose de lancer eux-mêmes.
- Redémarrage nécessaire pour le serveur ; scripts et tests actifs tout de suite.
  Recette : `_test_no_window.mjs`.

## Fenêtres de console de la flotte : consigne, gardien, tâches planifiées (2026-11-30)

Plainte utilisateur (2026-11-27) : « Il y a des fenetyres dos qui s'ouvrent ? Pourquoi ? Il faut éviter ».

- **Consigne** (`backgroundRule` de `dispatch.mjs`) : toute tâche détachée par `bg.mjs run`, qui
  lance sans fenêtre (`launchDetached` : `windowsHide`, WMI `ShowWindow` 0) ; jamais `start` ni
  `cmd /k`.
- **Gardien** (filet de l'activité, `live-activity.mjs`) : `proc-tree.mjs listWindowedAsync` lit les
  processus qui ont une fenêtre visible (`MainWindowHandle`, une console est rapportée au nom de son
  programme) en même temps que la table des processus. Une fenêtre est de la flotte si son processus
  descend d'un tour, a été lancé pendant un tour dans le dossier du musicien, ou est un programme
  console (`CONSOLE_NAMES`) qui nomme ce dossier (console d'une tâche planifiée) ; un éditeur ouvert
  par l'utilisateur n'en est pas. Signalée tout de suite (sans l'âge minimal, inscrite ou non, tour
  vivant ou non) : élément `window` « 🪟 fenêtre visible « titre » » de la carte et du volet Activité,
  et une ligne `notification`/`console_window` dans le journal du musicien (une par nouvelle fenêtre,
  `windowNotice`).
- **Tâches planifiées** : `scripts/hide-fleet-tasks.mjs` place l'action des six tâches de la flotte
  derrière `conhost.exe --headless` (même compte, session, déclencheurs et réglages : seul `-Action`
  change). **Simule par défaut** ; `--apply` (administrateur, action de l'utilisateur) sauvegarde les
  actions d'origine dans `logs/hidden-tasks-backup-<horodatage>.json`, `--restore <fichier>` les remet.
  Idempotent (déjà `--headless` : inchangée) ; plusieurs actions : jamais modifiée.
- **Service permanent hors tâche planifiée** (0.241.0) : `bg.mjs service -- <commande>` le lance sans
  fenêtre ; la fenêtre d'un service reste signalée, dans la section des services, pas comme activité
  ([dashboard.md](dashboard.md), « Services permanents »).
- Recette : `_test_console_windows.mjs`.

## Jamais deux serveurs ; balayages par index ; aucun navigateur orphelin (0.195.0)

Incident du 2026-11-22 au soir (« 1. oui » de l'utilisateur) : disque I: saturé, boucle du serveur
bloquée jusqu'à 78 s (98 % du temps dans `readFileSync` ← `unappliedChefAnswers`, 300 `run.json`
relus toutes les 30 s), puis jusqu'à 8 `node server.js` lancés ensemble par le gardien.

- **Index des exécutions** (`scripts/run-index.mjs`, un par processus, gardé par le travailleur de
  balayage) : un passage liste `logs/runs/` une fois, ne relit un `run.json` que nouveau ou changé
  (mtime, taille), examine les exécutions actives à chaque passage et les terminées par tranches
  tournantes de 50 (une terminée réécrite est vue en ≤ N/50 passages) ; état complet gardé pour les
  seules exécutions en pause. Utilisé par `unappliedChefAnswers`, `pauseAlerts` et la réponse
  automatique (`latestRunOf`). **Mêmes fréquences** (décision de l'utilisateur). **Tout nouveau
  balayage qui parcourt `logs/runs/` passe par lui.** Limite : `pausedRuns` / `pausedPipelineRuns`
  (tours de `dispatch.mjs`, processus courts) lisent encore le dossier.
- **Une seule instance par racine** (`scripts/server-instance.mjs`) : `server.js` prend
  `logs/server.lock` ({pid, since, phase}) avant toute autre chose ; un second `server.js` de la même
  racine sort aussitôt (code 0, « instance refusée » dans `server-debug.log`, aucune ligne
  « boot » / « exit » dans `server-crash.log`). Détenteur mort, ou pid réutilisé par un processus
  plus récent (`scripts/process-identity.mjs`, ré-exporté par `suite-lock.mjs`) ⇒ verrou repris.
- **Relance** (`restart-orchestrateur.mjs`) : trouve TOUS les `server.js` de la racine (détenteur du
  verrou, ligne de commande `<racine>\server.js`, processus à l'écoute du port), `taskkill /T /F`,
  vérifie qu'ils sont morts (un survivant ⇒ sortie 2, rien n'est lancé), lance `node
  "<racine>\server.js"` (chemin absolu, arguments passés tels quels à `cmd`) ; neuf encore en
  démarrage après l'attente ⇒ **sortie 5**, laissé tourner. `--no-kill` avec un serveur vivant :
  rien. `start.ps1` lance aussi le chemin absolu. Un `node server.js` nu n'est reconnu que par le
  verrou ou le port (il pourrait être une autre copie).
- **Gardien** (`server-watchdog.mjs`, règle pure `watchdogDecision`) : battement récent ⇒ attente
  (règle d'avant) ; instance de la racine de moins de 10 min, ou dont les fichiers (`server.lock`,
  `server-crash.log`, `server-debug.log`, `server.out`) ont bougé depuis moins de 3 min (au plus
  30 min) ⇒ « démarrage lent », attente ; liste des processus illisible ⇒ jamais de relance ;
  sinon relance (arrêt vérifié d'abord). Chaque sonde ratée est journalisée avec sa décision et sa
  raison (`logs/watchdog.log`) ; sortie 5 du script comprise.
- **Navigateurs sans écran** (`scripts/headless-browser.mjs`, `launchHeadless`) : Playwright
  `launchServer` (pid et profil connus), registre machine (`%TEMP%\orchestrateur-browser-guard`,
  `ORCH_BROWSER_GUARD_DIR`), gardien détaché `scripts/browser-guard.mjs` (tue l'arbre du navigateur
  et supprime le profil dès que le lanceur meurt), fermeture à `close()` et à la sortie, restes d'un
  lanceur mort repris au lancement suivant. Seul un profil temporaire (`playwright_*_profile-`,
  `orch-browser-`) est supprimé. Utilisé par l'étage navigateur de `regression.mjs` et la capture du
  Design. **Tout nouveau lancement de navigateur sans écran passe par lui.**
- Redémarrage nécessaire (verrou d'instance, balayages) ; le gardien doit être relancé pour sa
  nouvelle règle ; le script de redémarrage est actif tout de suite.
- Recettes : `_test_run_index.mjs` (1 000 `run.json`, passage sous ~1 s),
  `_test_server_single_instance.mjs` (vrai `server.js` refusé, vrai script de relance sur faux
  serveurs lents, rejeu de l'incident), `_test_headless_browser_guard.mjs` (vrai Edge),
  `_test_watchdog_frozen.mjs`, `_test_watchdog_heartbeat.mjs`.

## Les tours survivent à un redémarrage du serveur (0.199.0)

Demande utilisateur (2026-11-23) : « il faut une manière plus souple de relancer le serveur
orchestrateur. Devoir attendre que tous les musiciens soient à l'arrêt est une contrainte trop
grosse. Il faut que toute file lancée puisse continuer même en cas d'arrêt du serveur
orchestrateur, et que lorsque le serveur redémarre, les fils sont récupérés. » Première étape :
survie des tours et reprise.

- **Lancés détachés** : server.js lance chaque dispatch.mjs avec `detached: true` (libuv met tout
  fils attaché d'un processus node dans un job qui le tue quand node sort). **Tout nouveau
  lancement d'un tour par le serveur est détaché.** Le moteur de pipeline tourne dans dispatch.mjs :
  une exécution survit avec son tour.
- **Relance** (`restart-orchestrateur.mjs`, `stopServers` / `stopPlan` de `server-instance.mjs`) :
  chaque server.js de la racine SEUL (`taskkill /F`, sans `/T`), ses aides avec leur arbre, jamais
  un dispatch.mjs (« tours épargnés » dans la sortie) ; mort des serveurs vérifiée comme en 0.195.0.
- **Reprise** (`scripts/turn-survival.mjs`) : position de lecture de chaque journal
  `logs/pump-cursor.json` (remise à l'écrivain d'état, `state-writer.mjs`, après chaque lecture de
  lignes : publiée hors de la boucle, aussitôt ou au plus une seconde après la publication
  précédente ; elle ne recule que pour un journal raccourci) ; au démarrage, la lecture de fond
  repart de là et relit UNE fois ce qui a été écrit pendant l'arrêt, avec tous les effets (carte au
  chef, réveil, file, relais `NEEDS_CHEF_INPUT` dans les deux sens — lus par elle, plus par le flux
  du tableau de bord). Un plantage peut perdre au plus la dernière seconde de position (davantage si
  le disque refuse ou ralentit les écritures) : les effets de cet intervalle sont alors rejoués une
  fois. Plus de 7 jours, plus de 64 Mo ou journal raccourci : depuis la fin.
  Ticket du pool du chef dont le tour a fini pendant l'arrêt : clos, jamais relancé.
- **Messages pendant l'arrêt** (`scripts/notify-spool.mjs`) : `/api/notify` injoignable ⇒
  `logs/notify-spool/`, livré au démarrage puis toutes les 30 s ; `notifyId` : jamais deux fois ;
  refusé ⇒ `rejected/` avec la raison. **Tout envoi à `/api/notify` depuis un tour passe par
  `postNotifyOrSpool`.**
- **Mise en prod** : `/api/version` → `turnsSurviveRestart: true` ; `prod-jump-restart.mjs`
  redémarre alors sans attendre l'inactivité. Serveur servi plus ancien : attente comme avant (le
  premier bond vers cette version attend donc encore une fois).
- Limites : le terminal central (`/ws/pty`) meurt avec le serveur ; un tour lancé par le serveur
  n'est plus dans son arbre (kill-stalled et l'interruption le visent par son pid).
- Redémarrage nécessaire (lancements détachés, reprise, livraison de l'attente) ; `notify.mjs`,
  `dispatch.mjs`, le moteur et le script de relance sont actifs tout de suite.
- Recette : `_test_turn_survival.mjs` (vrai redémarrage pendant un tour, instance privée).

## Redémarrage : couloirs, file et exécutions orphelines (0.212.0)

Question utilisateur (2026-11-25) : « et le mise à jour qui concerne le lancement de serveur
indépendant des process qui tournent n'est pas en prod ? » (redémarrages des 24 et 25/11 : tours de
couloir clos « sans intégration », file d'un musicien vidée, exécutions « running » sans processus
relancées des heures plus tard).

- **Arrêt** (`stopPlan` / `stopServers`) : tout descendant du serveur qui n'est pas un tour est arrêté
  SEUL (le plus profond d'abord, jamais `/T`) ; un `dispatch.mjs` n'importe où dans l'arbre est épargné
  avec tout ce qui est sous lui.
- **File** (`scripts/queue-spool.mjs`) : une tête drainée ou une tâche retenue que `dispatch.mjs` ne
  peut pas rendre au serveur (refus de connexion, délai, 5xx) va dans `logs/queue-spool/` ; le serveur
  la remet en file par sa propre route au démarrage puis toutes les 30 s
  (`ORCH_QUEUE_SPOOL_SWEEP_MS`). `spoolId` sur l'entrée : jamais deux fois. Les autres dispatches
  attendent toujours leur verrou de tour.
- **Exécution orpheline** : « running » au processus mort ⇒ pause `orphaned` par le serveur au
  démarrage puis toutes les minutes (travail `orphans` du travailleur de balayage,
  `ORCH_ORPHAN_SWEEP_MS`) ; **jamais reprise automatiquement** (délai sans réponse : `USER_ONLY_LIMITS` ;
  réponse automatique : arriéré `execution-orpheline`).
- Redémarrage nécessaire (balayages, `spoolId`) ; `dispatch.mjs` et le script de relance sont actifs
  tout de suite. Recette : `_test_restart_no_loss.mjs` (ferme tout ce qu'elle lance, délai global 6 min).

## Journaux du serveur écrits en tâche de fond (0.208.0)

Demande utilisateur (2026-11-24) : « aucune écriture de journal du serveur ne doit plus bloquer la
boucle d'événements », puis « j'autorise une rotation des journaux du serveur seulement ».

- **`scripts/server-log.mjs`, seul écrivain** de `logs/server-debug.log` et `logs/server-crash.log`
  (`createServerLog`, `installProcessHooks`) : ligne horodatée à l'appel, tampon dans l'ordre d'appel,
  lot écrit toutes les 200 ms par `fs.promises` sur un descripteur ouvert une fois (refermé après 5 s
  sans ligne). `debugLog` / `crashLog` de `server.js` passent par lui ; `serverLog.append(file, ligne)`
  sert aux autres diagnostics par requête (`traces.jsonl`, `tool-audit/`, `router-<jour>.ndjson`),
  sans rotation. **Toute nouvelle écriture de diagnostic du serveur passe par lui**, jamais par
  `appendFileSync`.
- **Rotation** (seule exception à « Don't add log rotation ») : debug 20 Mio, crash 5 Mio, 3 générations,
  asynchrone ; renommage refusé ⇒ reportée, rien de perdu. Seuls ces deux noms tournent : jamais un
  `logs/<projet>.jsonl`, jamais une archive manuelle (`server-debug.<date>.log`).
- **Fin de vie** : exit, exception non rattrapée, rejet non traité, signaux d'arrêt ⇒ ligne de cycle de
  vie dans les deux fichiers, puis vidage SYNCHRONE du tampon et du lot en cours (jamais écrit deux fois).
  Le gardien lit toujours battement et marqueurs de mort dans `server-crash.log`.
- Disque plein ou fichier verrouillé : ligne perdue et comptée (`stats().lost`), jamais d'exception ;
  reprise seule après 5 s.
- Restent synchrones, volontairement : la ligne « instance refusée » (avant le journal, puis sortie), les
  événements `logs/<projet>.jsonl`, `chef.wake-log.ndjson`, `chef.pool-log.ndjson`.
- Redémarrage nécessaire. Recettes : `_test_server_log_no_block.mjs`, `_test_server_log_order.mjs`,
  `_test_server_log_failures.mjs`, `_test_server_log_flush.mjs`, `_test_server_log_guard.mjs`,
  `_test_async_log_rotation.mjs`, `_test_server_log_scope.mjs`.

## Rien ne doit attendre un programme sur la boucle (0.252.2)

Incident du 2026-12-16 : un PowerShell synchrone par processus (`/api/activity`, balayage
d'activité) et un git synchrone par projet (non-régression d'inactivité) tenaient la boucle.

- Heure de démarrage d'un processus sur la boucle : `holderAliveNoWait` (`process-identity.mjs`),
  jamais `processStartMs`. Elle rend la dernière valeur connue (alimentée par la table des
  processus du balayage, `noteProcessStarts`) et lit le reste en tâche de fond ; inconnue = le
  PID seul décide. Un programme en ligne de commande passe `holderAlive` (réponse exacte).
- Commit courant : `readHeadFromFiles` (`git-run.mjs`), git seulement pour un dépôt « reftable ».
- Tout balayage est enveloppé par `loopMon.wrap` ; le travail synchrone après un `await` a sa
  propre section `loopMon.tracked`. La partie synchrone de chaque route est chronométrée.
- La ligne `[loop-lag]` donne aussi le temps processeur du blocage : élevé = le serveur
  calculait ; faible = il attendait (disque, programme externe, machine saturée).
