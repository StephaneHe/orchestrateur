# The /downloads page: adding an app or a document (hot reload)

Page of the orchestrator's development notes, split out of `CLAUDE.md` (2026-11-26). Read it when publishing an APK or editing downloads.json. `CLAUDE.md` keeps the rules that apply to every turn and the index of these pages.

The sections below were moved verbatim from `CLAUDE.md`, in their original language and order; each heading keeps the version that introduced it.

## Page /downloads — ajouter une app (à chaud, sans redémarrage)

Le registre de `/downloads` vit dans **`downloads.json`** à la racine
(versionné ; ce n'est PAS `config.json`). Le serveur le relit dès que son
mtime change : **aucun redémarrage** pour ajouter/retirer une app ou un doc,
changer un libellé, une plateforme, une description ou une source de version.
Le reste de la carte est déjà calculé à chaque requête (version lue dans le
gradle, présence de `builds/<app>/latest.apk`, HTML).

Ajouter une app Android :

1. Publier l'APK : `node scripts/copy-build.mjs <Projet>` → `builds/<Projet>/latest.apk`.
2. Ajouter une entrée dans `apps[]` (l'ordre du tableau = l'ordre des cartes) :

       { "name": "<Projet>",
         "description": "Une phrase affichée sous le titre",
         "version": { "file": "I:\Dev\<Projet>\app\build.gradle.kts" } }

   - `name` (requis) : nom du dossier sous `builds/`, lettres/chiffres/`_.-`.
   - `label` : titre affiché (défaut : `name`).
   - `platform` : badge (`phone` par défaut, `TV`, `mobile`…).
   - `description` : texte sous le titre.
   - `version.file` : chemin **absolu** ; sans `regex`, c'est le `versionName`
     du gradle (Kotlin ou Groovy). Autre source : `"regex"` avec **un** groupe
     capturant, `"flags"` parmi `i m s u` (voir l'entrée RemotePad).
3. Recharger `/downloads`. Vérifier : `node scripts/_test_downloads_hot.mjs`
   (valide aussi le `downloads.json` du dépôt).

**Inscription automatique** (0.159.2) : `copy-build.mjs` (à chaque
publication) et `new-project.mjs` (si le module app existe déjà) ajoutent
l'entrée absente (`scripts/downloads-register.mjs`) ; source de version = le
gradle du module app, ou le `package.json` qu'il lit. Entrée existante jamais
modifiée. Recette : `_test_downloads_register.mjs`.

Un doc : entrée dans `docs[]` avec `project`, `id` (slug), `title`, `file`
(nom simple sous `builds/<project>/`) et `fallbacks` (chemins absolus).
Sans copie sous `builds/`, la source du projet est relue à chaque requête
(0.112.0, brouillon de mail `Ayor/mail-retour-reunion`) ; les repères
`[À COMPLÉTER : …]` / `[À VÉRIFIER : …]` sont mis en évidence (`mark.draft-gap`).
Recette : `_test_mail_draft_page.mjs`.

**Tout ou rien.** JSON cassé ou une seule entrée invalide ⇒ le fichier entier
est refusé, la dernière version valide reste servie (jamais de 500) et la
raison est journalisée une fois dans la console et `logs/server-debug.log`.
Si une modification « ne prend pas », c'est là qu'il faut regarder. Une app
sans `latest.apk` s'affiche « APK pas encore publié » au lieu d'un bouton mort.

## APK de l'app compagnon jamais en retard sur son code (0.236.0)

Question de l'utilisateur (2026-11-30) : « quelle est la version de l'App Orchestrateur ? est-ce
que le numéro est bien suivit sur l'affichage ? » — code en 1.17.1 (48), APK publiée 1.15.1 (46).

- `scripts/app-publish.mjs` : `status [--checkout] [--root]` (exit 1 si l'APK publiée est en
  retard sur le versionCode du gradle), `publish` (APK déjà construite à ce versionCode, sinon
  `gradlew assembleDebug`, puis copie versionnée `orchestrateur-v<version>-<date>.apk` et
  `latest.apk` remplacé par renommage ; jamais de rétrogradation), `publish --apk <fichier>`.
- Après chaque bond automatique en prod, `auto-release.mjs` lance `app-publish.mjs publish` de
  la copie de prod (le code du tag) si l'APK publiée est en retard ; échec ⇒ chef réveillé avec
  `APK_BEHIND`. L'issue de la mise en prod n'en dépend jamais.
- `copy-build.mjs` refuse (exit 2) une APK plus ancienne que la publiée ; `--apk <fichier>`.
- La carte de `/downloads` montre la version de l'APK servie, et « code en vX, APK pas encore
  publiée » quand le code est en avance (`cardVersion`).
- Recette : `_test_app_publish.mjs`.
