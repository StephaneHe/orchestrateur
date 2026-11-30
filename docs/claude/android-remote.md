# Android companion app parity and updates; remote Chrome on another machine

Page of the orchestrator's development notes, split out of `CLAUDE.md` (2026-11-26). Read it when touching ANDROID-PARITY.md, the app's API contract, app-publish / app updates or remote-browser.mjs. `CLAUDE.md` keeps the rules that apply to every turn and the index of these pages.

The sections below were moved verbatim from `CLAUDE.md`, in their original language and order; each heading keeps the version that introduced it.

## App Android 1.0.0 : parité avec le dashboard (0.127.0)

Demande utilisateur (2026-10-20) : « Fais une nouvelle application android
Orchestrateur, qui prend en compte toutes les fonctionalites ». Inventaire et
statut de chaque fonctionnalité : `docs/ANDROID-PARITY.md`.

- **Toute nouvelle fonctionnalité du dashboard** ajoute sa ligne dans
  `docs/ANDROID-PARITY.md` (écran `chemin#Symbole` + test `jvm:Classe#méthode`,
  ou `partiel` / `non applicable` et la raison), et toute nouvelle route `/api`
  est au contrat d'API de l'app ou listée dans « Routes sans écran ». Sinon
  `scripts/_test_android_parity.mjs` (statique, sans Gradle) échoue. Les écrans, tests
  et sections cités sont vérifiés dans le dépôt de l'app (`tests/_test_parity.mjs`), et
  la version de l'app n'a plus à figurer dans le document (0.238.0).
- Architecture : `data/Rest.kt` (accès JSON générique, lecteurs tolérants),
  `ui/common/Common.kt` (`LocalEnv` : api, préférences, voix, navigation,
  `prepareChef`, `openId`), `ui/more/Sections.kt` (une route par section),
  logique pure testée sur la JVM à côté de chaque écran
  (`./gradlew testDebugUnitTest`).
- Le flux en direct suit l'**activité** (`MainActivity`), plus l'écran du fil.
- `/api/pipeline-runs` porte `pause` (menu de la pause, `scripts/pipeline-run-view.mjs`) :
  l'app en fait des boutons qui répondent `{project, prompt: "<choix> <run>",
  pipelineResume}` (sans `pipelineResume` pour « accepter » / « tout
  supprimer », et pour le chef).
- Recettes : `_test_android_parity.mjs`, `_test_pipeline_run_view.mjs`, HTTP
  `pipeline-runs-pause`.

## Dépôt séparé de l'app et contrat d'API (0.238.0)

Décision de l'utilisateur (2026-11-30), « oui » à : « Je lance la séparation de l'app Android
dans son propre dépôt, avec un musicien dédié « orchestrateur-android », un contrat d'API
testé côté serveur et l'historique git conservé ? ».

- **Dépôt** : `I:\Dev\orchestrateur-android` (historique de `android/` repris par
  `git filter-repo --subdirectory-filter android`, branche `master`), musicien
  `orchestrateur-android` déclaré par le chef (`new-project.mjs`). Il se construit seul
  (`gradlew assembleDebug`), a sa version (1.17.1 / 48 à la séparation), son CHANGELOG, son
  CLAUDE.md, son registre d'exigences et ses tests (JVM + `node tests/run.mjs`). Ce dépôt
  n'a plus de `android/` ; un musicien du serveur n'écrit jamais dans celui de l'app.
- **Contrat d'API** : `api-contract.json` du dépôt de l'app (canonique : routes appelées et
  champs indispensables), copie identique ici `docs/android-api-contract.json`.
  `scripts/android-contract.mjs` (chargement, routes du serveur, `missingFields`) ;
  `_test_android_contract.mjs` (chaque route encore déclarée, copie identique quand le
  dépôt de l'app est là, `ORCH_ANDROID_ROOT`) ; parcours HTTP `android-contract` (champs
  servis par une instance). **Ne jamais retirer une route du contrat ni l'un de ses champs**
  tant que l'app l'utilise : faire évoluer l'app d'abord, puis recopier son contrat ici.
- **Tests déplacés** : les six `_test_android_*.mjs` et la partie Android de dix suites du
  serveur (`tests/_test_dashboard_mirrors.mjs` de l'app). Le registre d'ici les cite
  `android:suite:<fichier>` (vérifié quand le dépôt de l'app est présent).
- **Publication** : par les releases de l'app (crochet `post-commit` du dépôt de l'app →
  `bg.mjs run -- app-publish.mjs release` de la prod), plus par les bonds du serveur ; voir
  [downloads.md](downloads.md).
- Recettes : `_test_android_contract.mjs`, `_test_android_parity.mjs`, `_test_app_publish.mjs`,
  HTTP `android-contract`.

## Chrome d'une autre machine (rog) piloté depuis stephane (0.176.0)

Demande utilisateur (2026-11-11) : « que l'orchestrateur depuis stephane puisse
controler une session chrome sur rog » ; « Lances la préparation ». Préparation
seulement : **rien n'est lancé sur rog par un musicien** ; l'utilisateur y lance
`docs/rog/setup-rog.ps1` (mode d'emploi : `docs/rog/MODE-EMPLOI.md`).

- rog : sshd sur son adresse Tailscale seulement, pare-feu `100.64.0.0/10`, clé
  seulement, compte `orchestrateur` non administrateur, clé limitée au transfert
  vers `127.0.0.1:9333` et à **aucune commande** (`restrict` ne suffit pas :
  `command="exit 1"` sur la clé + `ForceCommand exit 1`, 0.176.2) ; « Chrome pilote »
  à profil dédié, DevTools en boucle locale
  (ni `--remote-debugging-address`, ni `--remote-allow-origins`). **Jamais fermer
  tous les Chrome** : seulement celui du profil dédié (`chrome-pilote.ps1 -Stop`).
  `remove-rog.ps1` défait tout (`C:\ProgramData\orchestrateur-rog\state.json`).
- stephane : `scripts/remote-browser.mjs` (`keygen`, `init`, `open|check|close`,
  `endpoint`, `screenshot`, `connectBrowser()`). Clé dans
  `%USERPROFILE%\.ssh\orchestrateur-rog\` (hors dépôt, sans phrase de passe ; seul
  son chemin est passé à ssh, jamais son contenu dans un log ou un prompt) ; config
  ssh propre (`-F`), `~/.ssh/config` ne s'applique jamais ; état
  `logs/remote-browser/`. Choix : tâche (`--browser`, `ORCH_BROWSER`) > projet
  (`projects[].browser`) > `defaults.browser` > local. Port local par défaut **9334**
  (9333 est tenu par un Chrome local de stephane). Empreinte de rog enregistrée dans
  le `known_hosts` dédié APRÈS comparaison (`ssh-keyscan`), jamais `accept-new` à
  l'aveugle.
- `sshd -T -C user=…` échoue hors SYSTEM (« ga_init, unable to resolve user ») : le
  contrôle final de `setup-rog.ps1` le dit et retombe sur `sshd -T` ; seule la
  connexion depuis stephane fait foi. Premier essai réussi le 2026-11-11.
- Un SSH déjà en place sur rog n'est jamais coupé (incident 2026-11-27 : la
  `ListenAddress <ts>:22` du 11/11 annulait `Port 4977`, `AllowUsers orchestrateur`
  refusait `sshtmp`) : les `Port N` existants sont gardés d'office, `-KeepPort` /
  `-KeepUser`, choix dans `state.json` (`-ResetKeep`). Le plan de `sshd_config` est la
  région `sshd-plan` de `setup-rog.ps1` (sans entrée-sortie), jouée par le test sur un
  faux `sshd_config`.
- Recette : `_test_remote_browser.mjs` (faux DevTools et faux sshd locaux,
  `tests/fake_ssh`, `ORCH_REMOTE_BROWSER_*`).

## Mise à jour de l'app Android vérifiée par l'app (0.183.0)

Demande utilisateur (2026-11-16) : « rajoutes dans l'application Orchestrateur une
vérification de mise à jour disponible ».

- Serveur : `GET /api/app-update[?app=]` (défaut `orchestrateur`, app de
  `downloads.json`) : version, code et paquet **lus dans** `builds/<app>/latest.apk`
  (`scripts/apk-version.mjs`, quelques Ko lus, cache taille + mtime), jamais dans
  un gradle qui peut être en avance ; taille, date, chemin de téléchargement ; aucun
  secret. Redémarrage nécessaire (route).
- App 1.11.0 : `data/AppUpdate.kt` (règle pure : `versionCode` d'abord, nom
  seulement si le code est illisible, autre variante de paquet jamais proposée),
  `data/AppUpdater.kt` (vérification au démarrage, au retour au premier plan au plus
  une fois par minute, « Vérifier maintenant » ; téléchargement par la même adresse
  et le même jeton dans le cache, puis installeur d'Android via `FileProvider`,
  l'utilisateur confirme), `ui/common/UpdateViews.kt` (bandeau du fil, carte de
  Réglages).
- **Publication automatique** (0.236.0, déclencheur changé en 0.238.0) : chaque release de
  l'app construit et publie l'APK si la publiée est en retard sur le versionCode
  (`app-publish.mjs release`, voir downloads.md) ; sinon `APK_BEHIND` réveille le chef.
- **Publier une APK suffit** (`copy-build.mjs orchestrateur` → `latest.apk`, lue dans le dépôt
  de l'app) : les
  apps 1.11.0 et suivantes la proposent d'elles-mêmes. Toujours monter
  `versionCode` (+1 strict) : c'est lui qui décide.
- Recettes : `_test_apk_version.mjs`, HTTP `app-update`, JVM `AppUpdateTest`.
