# Dashboard UI: panels, journal, text size, HTML output, ids, files, TTS, permissions UI, chef thread, artefacts, attachments

Page of the orchestrator's development notes, split out of `CLAUDE.md` (2026-11-26). Read it when touching public/*, a panel, a tab, the chef thread or any route that feeds the UI. `CLAUDE.md` keeps the rules that apply to every turn and the index of these pages.

The sections below were moved verbatim from `CLAUDE.md`, in their original language and order; each heading keeps the version that introduced it.

## Panneau latéral et TODO des musiciens (0.75.0)

Demande utilisateur (2026-10-13) : « Sur dev, je veux que l'on reprenne
l'implémentation de notre todo list et git visualisation sur pannel ». Ici la
partie TODO ; proposition du 2026-10-11 (`attachments/proposition-panneau-todo.html`
de la prod).

- **Panneau** (`public/side-panel.js` + `side-panel.css`) : tiroir pleine
  hauteur sous la barre du haut (plein écran sur mobile). On l'ouvre et le
  ferme par la pill « ☑ TODO », la touche `t`, l'onglet du bord ou Échap.
  L'état ouvert et l'onglet sont mémorisés. **Générique** :
  `SidePanel.register({id, label, icon, key, mount, onOpen, onClose})`, et
  tout élément `[data-sp-open="<id>"]` l'ouvre. L'onglet Git des musiciens
  viendra s'y brancher.
- **TODO** (`public/todo-panel.js`) : la liste de chaque musicien, en cases
  à cocher **désactivées**. Les **non faits sont en haut, les faits en bas**
  (0.76.2, demande « en haut les tâches non faites, en bas les tâches
  faites », qui remplace l'ordre de 0.75.0) ; dans chaque partie, du plus
  récent au plus ancien par date d'entrée. Le nom du
  musicien est à côté de chaque fait.
- **Lecture** : `GET /api/todo[?project=]`. Le `TODO_LIST.md` de chaque
  projet de `config.json` est lu sur le **disque**, jamais par git, avec un
  cache par mtime et taille. **Aucune route d'écriture.**
- **Écriture** : `scripts/todo.mjs` seulement (format dans
  `scripts/todo-core.mjs`) :
  - `add [--type]`, `start`, `done <id>|--match`, `list` ;
  - le nom (« → fait (date) par <musicien> ») vient de `ORCH_TURN_PROJECT`,
    jamais d'un argument ;
  - `done` et `start` sont refusés hors d'un tour ;
  - un musicien n'écrit que sa liste, sauf le chef ;
  - verrou et écriture atomique.

  `dispatch.mjs` ajoute `todoRule()` au prompt des musiciens. Les anciennes
  lignes sont lues telles quelles : sans date, c'est la date du fichier,
  affichée « ≈ » ; cochées à la main, elles affichent « ✓ — ».
- **Désactiver sans redéploiement** : `"ui": {"sidePanel": false}`, ou
  `?todo=0` pour un navigateur.
- Recettes : `_test_todo.mjs`, HTTP `todo-api`, navigateur `todo-panel` et
  `todo-panel-mobile`.
- **Overlay d'un item** (0.77.0, partie 1/5 de la demande « chaque item doit
  être clickable et afficher une overlay qui présente l'item complet […] ») :
  clic, Entrée ou Espace sur un item → `#todo-overlay` (`role=dialog`) avec
  l'item **complet**. `/api/todo` porte `detailFull` (quand `detail` est
  coupé à 400 caractères) et `more` (lignes indentées sous l'item, jusqu'à
  une ligne vide). Fermeture : ✕, Échap (écouteur en capture : le panneau
  reste ouvert), clic hors zone. Les parties suivantes (notes, rejet, envoi
  au chef) s'ajoutent par `TodoPanel.registerAction({id, label, when?,
  run(item, {close, reload})})` ; la barre est masquée sans action. Le
  glisser-déposer viendra sur les `.todo-item`. Recette : navigateur
  `todo-item-overlay` (bureau et mobile).
- **« Envoyer au chef… »** (0.79.0, partie 4/5, « lancer le contenu de
  l'item au chef, pour lancer l'execution ») : action de l'overlay
  (`send-chef`). Une confirmation montre le message exact (`TodoPanel.
  chefMessage` : item complet, notes s'il y en a, identifiant) et annonce le
  brouillon remplacé ; Annuler / Échap n'y touchent pas. Confirmé : le
  message va dans la saisie du chef (`App.prepareChefMessage`, contexte
  « Item TODO de … ») et part quand l'utilisateur l'envoie, par le même
  canal que tout message au chef. Cette action n'envoie rien au serveur elle-même. Recette : navigateur `todo-send-chef`.
- **« 💬 Discuter avec le chef… »** (0.96.0, demande « pas pour lancer mais
  en discuter, si j'ai besoin de reponse ») : action `discuss-chef`, même
  confirmation, message préfixé `/chef-discussion` (`TodoPanel.
  discussMessage`). `dispatch.mjs` (`scripts/chef-discussion.mjs`, avant la
  capture « TODO: ») lance alors le Routage du chef en mode `discussion`
  (Lire → Discuter → Rapporter, **aucune étape de lancement**), même si le
  chef n'est pas routé ; réponse dans le fil, aucun dispatch. Recettes :
  `_test_todo_discuss_chef.mjs`, navigateur `todo-discuss-chef`.
- **Notes d'un item** (0.81.0, partie 2/5, « Possibilité d'y ajouter des
  notes ») : section « Notes » de l'overlay (bouton ou Ctrl+Entrée, brouillon
  gardé par item, jamais effacé par le rafraîchissement ; « ✎ n » dans la
  liste). Ce sont les notes de **l'utilisateur** : elles vont dans
  `todo-notes.json` (racine, non versionné, `scripts/todo-notes.mjs`,
  écriture atomique, relu quand il change, jamais réécrit s'il est
  illisible), **jamais dans le `TODO_LIST.md` du musicien**. Route
  `POST /api/notes/todo/:projet/:item {text}` (`sameOriginOnly`, projet de
  config.json, item existant, 4 000 caractères et 200 notes par item au
  plus) ; `GET /api/todo` joint `notes` à chaque item. `/api/todo` reste sans
  route d'écriture. Interdiction de POST du panneau (exigence
  0.75.0) **entièrement levée** par l'utilisateur (2026-10-13, 0.85.1 : « L'accord
  POST couvre toutes les requetes necessaires a cette fonctionalite.
  L'interdication peut donc finalement etre entierement levee. ») ;
  `_test_todo.mjs` vérifie ce qu'écrit chaque route, plus ce qu'envoie le
  panneau. Recettes : `_test_todo_notes.mjs`, HTTP `todo-notes`,
  navigateur `todo-item-notes`.
- **Rejet d'un item** (0.85.0, partie 3/5 ; choix de l'utilisateur : « le
  rejet est marqué dans le TODO_LIST.md du musicien. Dans l'UI passe le dans
  la liste des "faits" mais barre, avec une marque « rejeté (date) par
  l'utilisateur » ») : action « Rejeter l'item… » de l'overlay (item non
  fait), avec confirmation. `POST /api/reject/todo/:projet/:item`
  (`sameOriginOnly`) réécrit **la seule ligne** de l'item : `[x] … → rejeté
  (date) par l'utilisateur` (`rejectItem` de `todo-core.mjs`), sous le verrou
  de la liste (`withListLock` de `todo-capture.mjs`, celui de `todo.mjs`),
  écriture atomique. C'est la **seule** écriture du dashboard dans un
  `TODO_LIST.md`. Relu `status: done` + `rejected {at, by}` : rangé avec les
  faits, barré, « ✕ rejeté (date) par l'utilisateur ». Déjà fait ou rejeté :
  409 ; liste verrouillée : 423. Recettes : `_test_todo_reject.mjs`, HTTP
  `todo-reject`, navigateur `todo-item-reject`.
- **Glisser-déposer** (0.83.0, partie 5/5, « Chaque item est drag & dropable,
  et les positions doivent persister ») : souris n'importe où sur l'item
  (seuil 6 px), doigt sur la poignée `.ti-grip` (44 px sur mobile), ou
  Alt+↑/↓. Un item ne quitte jamais sa partie (non faits en haut, faits en
  bas). Le glisser n'ouvre pas l'overlay (`suppressClickUntil`), le clic simple
  si. Ordre de **l'utilisateur** : `todo-order.json` (racine, non versionné,
  `scripts/todo-order.mjs`, écriture atomique, relu quand il change, jamais
  réécrit s'il est illisible), **jamais dans un `TODO_LIST.md`**. Un seul
  ordre global de clés `<projet>/<id>` ; `POST /api/order/todo {keys}`
  (`sameOriginOnly`, liste vide = tri par défaut) ; `GET /api/todo` applique
  `applyOrder` (items jamais placés d'abord).  Recettes :
  `_test_todo_order.mjs`, HTTP `todo-order`, navigateur `todo-item-drag`.
- **Onglet ⎇ Git** (0.76.0, même demande, partie git) : l'arbre git de chaque
  musicien, en **lecture seule** (`public/git-panel.js`, pill `#btn-git`).
  - On choisit le musicien ; les projets sans dépôt sont listés, désactivés.
  - Graphe SVG : un point par commit, une voie colorée par ligne
    d'historique, fusions et embranchements. Chaque ligne affiche branches
    (HEAD en évidence), branches distantes, tags, sha court, sujet, auteur
    et date. « Plus de commits » relit l'historique, par 80, jusqu'à 300.
  - Serveur : `GET /api/git-graph` et `GET /api/git-graph/:projet?n=`,
    cache de 15 s, projets de `config.json` seulement. **GET seulement.**
  - `scripts/git-graph-core.mjs` : la **seule** commande est `git log --all
    --topo-order --decorate=full` (argv en tableau, sans shell,
    `GIT_OPTIONAL_LOCKS=0` : l'index n'est jamais réécrit). Calcul des voies
    pur (`layoutGraph`). Ne jamais y ajouter de commande qui écrit.
  - Recettes : `_test_git_graph.mjs`, HTTP `git-graph`, navigateur
    `git-panel` et `git-panel-mobile`.
- **Serveur pas encore redémarré** (0.76.4, signalement « le pan git et vide,
  et sa liste de musiciens aussi ») : le front est lu sur le disque, donc un
  serveur lancé sur une version antérieure sert les nouveaux onglets sans
  leurs routes (404). `SidePanel.explainFailure` remplace alors le panneau
  vide par un message qui donne les deux versions (`/api/version`) et le
  redémarrage à faire ; la liste des musiciens affiche « indisponible ». Même
  chose pour la TODO (sa liste depuis 0.76.5, signalement « le pan todo et
  vide, et sa liste de musiciens aussi »). Recettes : navigateur
  `git-panel-musicians` et `todo-panel-musicians`.

## Onglet « 🧭 Requêtes » : découpage et progrès de chaque requête (0.100.0)

Demande utilisateur (2026-10-14) : « Je parle de voir comment une requete
utilisateur a ete decoupee en taches atomiques, et voir le progres de ces
taches, meme detachees ». Forme : la « carte du Routage » recommandée par la
recherche du 2026-10-14 (colonnes reliées par les dépendances).

- `scripts/request-map.mjs`, **lecture seule, sans model** : une requête =
  une exécution du Routage du chef (`logs/runs/<run>/run.json`, réveils
  exclus) ; chaque tâche est suivie là où elle est : son tour dans le log du
  musicien (`findTurn` : empreinte du texte complet après l'offset de
  lancement, fantômes ignorés, tour suivi d'un autre tour sans result =
  interrompu), sa file, `routage-pending.json`, son exécution de pipeline
  (`plan`/`index`), le tour du chef renvoyé ou son refus dans
  `logs/chef-actions.log`, ou ce qu'a noté le Routage.
- **Tâches détachées** : `releaseReady` ajoute chaque libération à
  `logs/routage-released.ndjson` (run, n, offset, empreinte).
- Routes GET `/api/requests[?n=]`, `/api/requests/:run`. Onglet
  `public/requests-panel.js`, pill `#btn-requests`, fenêtre
  `#requests-overlay`, rafraîchi toutes les 10 s ; colonnes empilées sur
  mobile. App Android non touchée.
- Recettes : `_test_request_map.mjs` (jeu de données partagé
  `tests/request-fixture.mjs`), HTTP `requests-map`, navigateur
  `requests-panel` et `requests-panel-mobile`.

## Onglet « 📰 Release » : la liste qui mène à la release note (0.97.0)

Demande utilisateur (2026-10-14) : « Je dois voir comme TODO ou GIT, une liste
qui augmente au fur et a mesure et qui conduira a la release note en fonction
de ce qui est pret » ; choix : source CHANGELOG, dernière release trouvée
seule (« l'orchestrateur est sensé connaître sa propre version »), langue du
CHANGELOG.

- `scripts/release-notes.mjs` : `parseChangelog`, `readyVersions` (prêt = ce
  qui est au-dessus de l'entrée publiée), `releaseList`, `releaseNote`
  (Keep a Changelog, texte verbatim), `lastRelease` (serveur → `PKG_VERSION` ;
  `devOf` → la release du projet développé ; sinon dernier tag `v*` ; sinon
  aucune).
- En cours = `[Unreleased]` + items TODO `[~]`. Routes GET `/api/release`,
  `/api/release/:projet`. Panneau `public/release-panel.js`, pill
  `#btn-release`, Copier / Télécharger `.md`.
- Recettes : `_test_release_list.mjs`, HTTP `release-list`, navigateur
  `release-panel`.
- **Groupes et détail** (0.98.0, demande « les items doivent etre regroupes
  par release, et chaque release est clickable et ouvrir une fenetre ») :
  `groupByRelease` → `groups` (« ⏳ En cours » d'abord, puis chaque version
  prête, la plus récente en haut) ; en-tête de bloc = bouton qui ouvre
  `#release-overlay` (chaque élément en entier, Markdown) ; Échap en capture
  (l'onglet reste ouvert), ✕, clic hors zone. Recettes :
  `_test_release_groups.mjs`, navigateur `release-groups`.

## Vue « Projets » et retour arrière (0.29.0)

- `#/projets` (`public/projets.js` + `projets.css`) : le statut de chaque
  projet en un coup d'œil. Conception : `docs/dashboard-status/SYNTHESE.md`.
  Elle lit `App.musicians` (l'état) et `/api/pupitre` (la santé et les champs
  additifs). Aucun poll supplémentaire.
- **Désactiver sans redéploiement** : `config.json` →
  `"ui": { "projectsView": false }`, relu à chaud. Les dashboards ouverts
  perdent la pill et `#/projets` renvoie au fil. Pour un seul navigateur :
  `/?projets=0` (`?projets=1` rétablit). Défaut : activée.
- **Retour arrière complet**, exécuté par le chef :

      git -C I:\orchestrateur revert --no-edit pre-status-view-v0.28.0..v0.29.0   # tous les commits de la release, figés par tags
      # ou : git -C I:\orchestrateur checkout pre-status-view-v0.28.0 -- server.js public scripts/fleet-status-core.mjs package.json
      node I:\orchestrateur\scripts\restart-orchestrateur.mjs

  puis la non-régression dans `I:\Dev\orchestrateur-dev`, jamais dans la prod
  (section « Jamais de non-régression dans la prod »).

- `ssh-server.js`, `src/*.mjs` et `templates/` sont désormais versionnés
  (constaté le 2026-10-10 en clonant la dev) : un checkout propre a tout le
  code. Un clone a seulement besoin de `npm install`, d'un `config.json` et
  d'un `.token`.

## « Vu », arrêt par le chef, journal d'activité, cadres du Pilotage (0.31.0)

Retours utilisateur : un échec restait dans « À examiner » sans moyen de le
marquer vu ; un arrêt volontaire du chef passait pour un échec ; le volet ne
donnait qu'un accès au log brut.

- **Règles partagées** : `public/turn-core.js`, un seul fichier chargé par le
  navigateur et importé par Node (`fleet-status-core.mjs`, `server.js`). Il ne
  contient ni import ni export et pose `globalThis.TurnCore`. Tout réducteur
  d'état passe par ces règles : `deriveState`, `scanProjectState`,
  `reduceMusician`, `Musician.transition`.
- **« Vu »** : `POST /api/ack/:project {note?, by?, auto?}`.
  - `error` (échec ou arrêt) : ajoute `notification/acknowledged` au log
    (même conception que `question_resolved`), puis l'état passe à `idle`.
  - `unread` (y compris attente du chef) : pose le marqueur de lecture.
  - `input`, tour en cours ou rien à acquitter : 409.
  - **Règle choisie** : ouvrir le volet vaut « vu » pour un échec, un arrêt ou
    un résultat. Une question n'est jamais acquittée ainsi : elle attend une
    réponse ou un « Marquer comme répondue ».
  - Boutons « ✓ Vu » ou « ✓ Répondue » sur chaque ligne de « À examiner »,
    « ✓ Marquer vu » dans la bande d'attention et sur l'état du volet.
- **Arrêt par le chef** : `kill-stalled.mjs <p> [--reason "…"]` écrit
  `result/error_killed_by_conductor` (`stopped_by`, `reason`). L'état reste
  `error` (vocabulaire verrouillé), avec l'attribut additif `stopped`, affiché
  « ■ Arrêté par le chef ».
  - kill-stalled pose `logs/<p>.killed` avant de tuer.
  - `dispatch.mjs` (`killedByConductor`) clôt alors le tour sans rien écrire
    d'autre. Avant, un `error_model_unavailable` masquait l'arrêt.
  - Les réducteurs ignorent tout result qui suit un arrêt dans le même tour,
    pour les anciens logs.
- **Journal** : `GET /api/project/:name/journal?n=` renvoie les tours, du plus
  récent au plus ancien : demande sans boilerplate, 1 à 3 lignes de résultat,
  commits, versions, URL, issue, durée, coût et model. Aucun LLM.
  - Seule la fin du log est lue (4 à 64 Mio), en asynchrone, avec un cache
    incrémental et une requête à la fois par musicien.
  - Le client redemande le journal à chaque événement de bord du musicien
    ouvert (`public/activite.js`). Le log brut reste dans l'onglet « Log brut ».
  - **Plié / déplié** (0.33.0) : chaque tour porte aussi `promptFull` et
    `resultFull` (`{text, cut}`, plafonnés à 12 000 caractères). Ils sont
    rendus en Markdown via `mdToHtml` seulement quand l'entrée est dépliée.
    Les contrôles « ▸ Afficher tout / ▾ Réduire » ont `aria-expanded`, et un
    « ▴ Réduire » en bas ramène l'entrée à l'écran. Les entrées dépliées sont
    gardées par musicien, et le focus clavier est rendu au même contrôle après
    chaque rafraîchissement temps réel.
  - `turn-core.js` est chargé par le **serveur au démarrage** : une
    modification de ce fichier demande un redémarrage pour le journal servi.
    Sans ces champs (ancien serveur), le contrôle n'apparaît pas.
- **Cadres** : 2ᵉ partie verticale du Pilotage, un cadre par musicien. Tri : tours en cours d'abord, puis `lastActivityAt` de
  `/api/pupitre`. Depuis 0.32.0, il n'y a plus de bloc « En cours » au-dessus
  (il doublonnait les cadres) : le haut ne montre que « À examiner ». Le cadre
  d'un tour en cours porte la durée du tour (« tour N min »), sa file (⏳ n) et
  « données anciennes » si l'instantané date. Le bloc revient seulement si
  `ui.railCards` est désactivé. La sorte et le mot
  viennent de `Projets.describe` (une seule classification avec la vue
  Projets). L'âge est affiché à la minute, et chaque partie du rail a son
  propre cache pour qu'un cadre ne soit pas recréé sous le pointeur.
- **Désactiver sans redéploiement** : `config.json` →
  `"ui": { "activityJournal": false, "railCards": false }` (à chaud), ou
  `?journal=0` / `?cadres=0` pour un seul navigateur.
- Recettes : `node scripts/_test_activity_journal.mjs` (dont kill-stalled
  contre le vrai dispatch.mjs), parcours HTTP `ack-stopped` et `journal`,
  parcours navigateur `examine-*`, `journal-*`, `cards-order`, `flags-031`,
  `mobile-journal`.

## Taille du texte (0.34.0)

Demande utilisateur : « donne la possibilité d'augmenter ou diminuer la taille
de la police ».

- **Toutes les polices sont en `rem`** (`font-size` en px converties : N px →
  N/16 rem). La racine vaut `html { font-size: calc(16px * var(--text-scale)) }`,
  et `body` garde ses 14 px (0.875rem). À 100 %, le rendu est identique à avant.
  **Toute nouvelle règle doit écrire `font-size` en `rem`**, jamais en px :
  sinon elle ne suit pas le réglage.
- `public/text-size.js` est chargé dans `<head>` sans `defer`, pour appliquer
  l'échelle avant le premier rendu.
  - Crans : 85, 90, 100, 110, 125 et 150 %.
  - Mémorisé dans `localStorage` (`ui.textScale`, absent = 100 %).
  - Réglage A− / A / A+ dans la barre du haut, avec `aria-label`. Il reste
    visible sur mobile (⋮ et ⚙ y sont masqués), avec des cibles de 44 px.
- Raccourcis : `Ctrl+Alt+=` (ou `+`), `Ctrl+Alt+-`, `Ctrl+Alt+0`. `Ctrl+/-`
  reste au zoom du navigateur. Sous Windows, AltGr = Ctrl+Alt (AZERTY :
  AltGr+0 = « @ ») : les raccourcis sont ignorés dans un champ de saisie et
  quand AltGr est enfoncé.
- Recettes : parcours `text-size` (bureau) et `text-size-mobile`, avec
  captures à 85 % et 150 %. Ils vérifient l'absence de débordement, les bords
  réels de la barre et les libellés du rail qui ne passent pas sous les boutons.

## Sorties HTML des models (0.105.0)

Demande utilisateur (2026-10-16) : « il faut qu'elles soient au format html (et
que le client web soit capables de les afficher correctemetn) ». La consigne
côté models est une autre tâche ; ici, le rendu.

- `public/html-render.js` (`HtmlRender`, sans import ni export, testé sous
  Node) : `isHtml` (fragment HTML ou Markdown/texte ; code en ligne et blocs
  ignorés), `sanitize` (liste blanche, re-sérialisation sans DOM), `toPlain`
  (texte façon Markdown pour la lecture audio et les résumés).
- **Tout passe par `mdToHtml`** (app.js) : HTML → `sanitize`, sinon le chemin
  Markdown d'avant. Les demandes de l'utilisateur : `mdToHtml(t, {html:
  false})`, jamais interprétées comme HTML.
- **Liste blanche** : balises de texte, listes, tableaux, `pre/code`,
  `details`, liens. Supprimés avec leur contenu : script, style, iframe, svg,
  math, object, embed, template, textarea… Attributs : `title`, `lang`, et
  quelques-uns par balise (`href`, `colspan`, `start`, `open`, `class`
  `language-*` sur code/pre). Liens : http(s), mailto, `/`, `#` seulement,
  jugés après décodage des entités et retrait des caractères de contrôle,
  ouverts avec `rel="noopener noreferrer"`. Toute balise est refermée, une
  fermeture parasite est ignorée : un fragment ne sort jamais de sa bulle.
  **N'ajouter à la liste blanche ni balise active ni attribut d'événement.**
- `turn-core.js` (résumés du journal) retire aussi les balises côté serveur
  (sans html-render.js) : redémarrage nécessaire pour le journal servi.
- Recettes : `_test_html_output.mjs` (dont 20 injections refusées),
  navigateur `html-output`.

## Identifiants cliquables et leur overlay (0.107.0)

Demande utilisateur (2026-10-16) : « il faut que toutes references a un
identifiant quelconque soit un lien qui ouvre un overlay qui decrit ou explique
ce qu'est cet identifiant ».

- **Client** (`public/id-links.js` + `id-links.css`, `IdLinks`, testé sous
  Node) : `mdToHtml` passe sa sortie assainie à `IdLinks.linkify` (option
  `{idrefs: false}` pour s'en passer). Liens : balises `[[valeur]]` /
  `[[type:valeur]]` des models, et formats connus (`t-…`, `p-…`, `q-…`,
  `vX.Y.Z`, chemin de fichier avec `:ligne`, case **exacte** de la page Models,
  hex de 7 à 40 avec au moins une lettre, noms de projets). Jamais dans `<a>`
  ni `<pre>`. Un nom en minuscules n'est pas lié après un déterminant (« la
  garde »), les mots génériques (`COMMON_WORDS`) et le chef seulement balisés,
  un identifiant en chiffres seuls aussi. Vocabulaire : `GET
  /api/identify/vocab` (projets, cases). Clic → `#idref-overlay` (✕, Échap en
  capture qui ne ferme que lui, clic hors zone), liens utiles : volet,
  onglets TODO / Git / Release / Requêtes, page Models.
- **Serveur** (`scripts/id-resolve.mjs`, `resolveId`) : `GET
  /api/identify?id=&kind=&project=`, **lecture seule** : TODO_LIST.md, run.json,
  file, `routage-pending.json`, `git log -1` (argv, `GIT_OPTIONAL_LOCKS=0`),
  CHANGELOG.md, config.json, `stat` d'un fichier **dans** un dossier de projet
  (jamais son contenu), cases de la page Models. Inconnu : `known: false` et un
  message clair, jamais une erreur.
- **Consigne** (`idRefRule` de `dispatch.mjs`) : tout tour dont le texte va au
  lecteur (musiciens, chef, étapes `ID_MARK_STEPS` = Rapporter et Répondre ;
  pas les branches du mode double ni les autres étapes) ; jamais de balise dans
  du JSON, du code, une commande ou une valeur lue par un programme.
- La lecture audio, les résumés du journal (`turn-core.js`) et
  `report-check.mjs` tiennent compte des balises. **L'app Android affiche
  encore les balises brutes.** Redémarrage nécessaire (routes, journal).
- Ids de la mémoire, des notes, des messages et des requêtes (0.255.6) : `f-`, `k-`, `s-` (faits,
  conflits, lignes d'index périmées), `n-<ms>-<hex>` (message), `n-<hex>` (note de TODO), `r-`
  (requête du Routage). Leurs motifs viennent des modules qui les produisent
  (`kg-ids.mjs`, `notify-spool`, `todo-notes`, `requests`, `todo-core`) et sont servis au client par
  `/api/identify/vocab` (`patterns`) : `id-links.js` n'en copie aucun. Le serveur ne charge jamais
  `kg.mjs` : `f-/k-/s-` passent par son verbe de lecture `ident` (processus enfant). Non lus : les
  ids `s-<horodatage>-<hex>` du journal d'ombre du chef et `c-` (paires de règles). Recette :
  `_test_id_kinds.mjs`.
- Recettes : `_test_id_links.mjs`, HTTP `identify`, navigateur `id-links`.

## Ouvrir un fichier cité (0.163.0)

Demande utilisateur (2026-11-05) : « Je voudrais que si c'est un identifiant, que
ca remonte les informations, mais que de toutes facons ca me fasse un lien pour
ouvrir le fichier (local ou web) ».

- **`scripts/file-access.mjs`, seule source** de la liste d'autorisation et des
  refus : `pathVerdict` (sur le texte seul, aucun accès disque : un chemin refusé
  ne révèle jamais s'il existe), `accessFile` (compare le chemin réel au chemin
  demandé : lien, jonction, nom court 8.3 refusés). Utilisé par `GET /api/file`,
  `GET /api/media` (ses propres pièces jointes exceptées) et le bloc `file` de
  `GET /api/identify`. **Ne jamais créer de seconde liste.** Aucune variable
  d'environnement ne l'élargit ; `ctx.fileRoots` et l'option `roots` servent aux tests.
- `file {status: ok|directory|missing|refused, path, open?, reason?, code?}`.
  `known` reste faux pour un chemin absent ou refusé ; c'est `file` qui dit lequel
  des deux, et le client n'affiche plus « Identifiant inconnu » dans ces cas.
- Chemin relatif : dans le projet du fil ; sans projet (fil du chef), le premier
  projet qui l'a. Identifiant adossé à un fichier : `filePath` du résolveur.
- `/api/file` : texte = `text/plain` quelle que soit l'extension (un .html ou un
  .svg ne s'exécute jamais), jusqu'à `TEXT_VIEW_MAX` (2 Mio) ; sinon pièce jointe.
- Visionneuse : `mdToHtml(text, {html: false, idrefs: false})`. URL :
  `a.idref-url`, http(s) seulement, y compris côté serveur (`kind: 'url'`).
- Redémarrage nécessaire (routes).
- Recettes : `_test_file_open.mjs` (données fictives uniquement), HTTP et navigateur
  `file-open`.
- **Depuis Tailscale et l'app Android** (0.175.0, demande « les fichiers qui peuvent
  s'ouvrir doivent pouvoir l'etre depuis Tailscale aussi pour être accessible de
  l'application ») : même serveur, même port 7777, joint par l'IP Tailscale (garde réseau) ;
  l'URL https `*.ts.net` par défaut (port 443) publiée par `tailscale serve` n'est PAS
  l'orchestrateur (elle sert un autre projet) ; **seul `https://<machine>.ts.net:8445`
  l'est** (0.226.2, ci-dessous). Racine ajoutée explicitement : `I:\Recovery` ; refus en plus :
  tout segment contenant `cookie`. App 1.8.0 : `data/FileOpen.kt` (bloc `file` →
  `/api/file` texte, `/api/media` image / vidéo / son, `/api/file?download=1` remis à
  Android), `ui/common/FileViewer.kt` (visionneuse, `VideoPlayer` avec barre et plages
  d'octets ; la vidéo citée dans le fil s'y lit aussi). Recettes : HTTP
  `file-open-tailscale` (NA sans IP Tailscale), JVM `FileOpenTest`.

## Site des documents de la flotte (0.192.0)

Demandes utilisateur (2026-11-20) : « Il faut, quand c'est ce genre de fichier, me le servir
en http, ou le montrer en html. Il faut que je puisse le parcrourir et naviguer s'il contient
des liens. » puis « … l'orchestrateur peut avoir un serveur web, donc le répertoire racine à
servir contiendrait des liens symboliques (ou équivalent windows) dans un répertoire spécifique
par musicien. […] Toutes les documentations, écritures, ... sauf code (équivalent des artefacts
en fait) doivent apparaitre ici ».

- `scripts/doc-site.mjs` : UN serveur http du processus de l'orchestrateur, sur **son propre
  port** (`config.json` → `docSite.port`, défaut **7790** ; `docSite.enabled: false` le coupe ;
  `ORCH_DOC_PORT`, 0 dans le bac à sable) : autre origine que le tableau de bord. Port pris ⇒
  journalisé, site coupé, le tableau de bord tourne. Même garde réseau (boucle + Tailscale).
- Racine `docs-site/` (gitignorée) : un dossier par musicien fait de **jonctions** (sans droits
  admin) vers ses dossiers de documents : `docs/`, `builds/<p>`, dossiers de ses livrables cités
  (index des artefacts), dossier d'une page HTML citée (à la demande). **Jamais la racine du
  projet, jamais un dossier du code** (`EXCLUDED_DIRS` d'`artifacts.mjs`), jamais sensible.
  Rafraîchi 30 s après le démarrage puis toutes les 10 min. **Une jonction ne se retire que par
  `removeLink` (unlink), jamais par une suppression récursive** : elle viderait le projet.
- Servi : pages HTML rendues avec leurs ressources relatives ; dossier ⇒ son `index.html`, sinon
  la liste de ses documents (jamais css / js / json ni code ; `?liste` force la liste) ; racine =
  les musiciens. **Contenu non fiable** : CSP `sandbox` **sans `allow-same-origin`**, `connect-src
  'none'`, `form-action 'none'`, ressources du site seulement ; GET / HEAD ; `SERVED_TYPES` seuls ;
  chemin résolu par NOS jonctions seulement (jonction plantée refusée), puis `file-access.mjs`.
  **N'ajouter ni `allow-same-origin` ni `connect-src`, ni lier un dossier racine.**
- `/api/identify` : `file.view` (adresse sur le site, calculée à chaque requête sur l'hôte du
  client) ; overlay « Ouvrir la page » + « Texte brut ». `GET /api/doc-site` (`?go=1` : menu ⋮
  « Documents des musiciens »), `docSite` des artefacts (lien de l'onglet). App 1.15.0 : page et
  dossier dans le navigateur du téléphone (hôte de l'orchestrateur seulement).
- Limite : un document à la racine d'un projet (README.md…) n'y est pas.
- Redémarrage nécessaire (serveur du site, routes). Recettes : `_test_doc_site.mjs`, navigateur
  `html-page-view`, JVM `FileOpenTest`, `ArtifactsTest`.

## Lecture audio des réponses du chef (0.35.0)

Demande utilisateur : « implémente une fonction de lecture audio des réponses,
déjà du chef ».

- `public/tts.js` : Web Speech API du navigateur (`speechSynthesis`),
  100 % local et gratuit, sans service cloud ni clé. Comme `turn-core.js`,
  le fichier n'a ni import ni export et pose `globalThis.Tts`. Sa partie pure
  est testée sous Node par `scripts/_test_tts_text.mjs` :
  - `toSpeech(md)` retire le Markdown, ne lit jamais les blocs de code (« bloc
    de code »), remplace les liens par leur texte (« lien vers domaine » pour
    une URL nue), les chemins par leur dernier segment, les SHA et longs
    identifiants par « identifiant » ; il annonce les tableaux (et les lit
    s'ils ont au plus 8 lignes) ;
  - `chunks()` découpe en morceaux de 220 caractères au plus, aux fins de
    phrase (une ponctuation suivie d'un espace) ;
  - `guessLang()` repère l'anglais nettement dominant et lui donne une voix
    anglaise.
- **Lecteur** : un énoncé par morceau, le suivant sur `onend`. Les moteurs
  coupent les longs énoncés, et la pause n'est pas fiable sur Android : pause
  = arrêt en mémorisant le morceau, reprise = relecture de ce morceau.
  - Bouton « 🔊 écouter / ⏹ arrêter » dans l'en-tête de chaque bulle du chef
    (`Tts.buttonHtml`, état posé par `Tts.sync()` après chaque `renderChat`).
  - Barre ⏸/▶ et ⏹ (`#tts-bar`).
  - Raccourci `Ctrl+Alt+L` : écouter la dernière réponse, ou arrêter. Il est
    ignoré dans un champ de saisie et avec AltGr.
- **Lecture automatique** (désactivée par défaut) : appelée depuis
  `onConductorEvent` quand une bulle du chef arrive en direct. Le SSE ne
  rejoue pas l'historique, donc rien d'ancien n'est relu au chargement.
- **Réglages** dans le panneau ⚙ (rendu visible sur mobile pour cela) : voix
  (par défaut la meilleure voix française, « Natural » / « Online » d'abord),
  vitesse, lecture automatique, voix anglaise pour l'anglais. Mémorisés dans
  `localStorage` (`tts.*`).
- **Désactiver sans redéploiement** : `config.json` → `"ui": {"tts": false}`
  (à chaud ; ce drapeau est servi par `uiFlags()` de server.js, depuis le
  redémarrage qui suit la 0.35.0), ou `?tts=0` pour un navigateur.
- Recettes : `_test_tts_text.mjs` et les parcours `tts`, `tts-settings`,
  `tts-mobile`, avec une doublure de `speechSynthesis` injectée par
  `addInitScript`. Elle enregistre chaque énoncé, ce qui permet de vérifier
  le texte réellement envoyé au moteur.

## Refus d'autorisation : nature, « Vu », plus de retour (0.37.0)

Exigence utilisateur : « fais en sorte que les demandes d'autorisations s'en
aillent après validation ».

- **Trois natures de refus** (`PermissionDenial.classify`, public/permission-denial.js),
  relevées dans les logs de la flotte :
  - `tool` : « Claude requested permissions to use X, but you haven't
    granted it yet ». C'est le **seul** refus que « + Autoriser X » règle
    (`add-tool` : settings.json + confiance).
  - `path` : écriture ou lecture hors du projet, fichier sensible,
    `workingDir`, « may only access files ».
  - `command` : analyse de sécurité du CLI (`subcommandResults`,
    `safetyCheck`, `rule`) : opérations multiples, `$( )`, script, .NET,
    tâche planifiée… L'outil est déjà accordé : **jamais de bouton
    « Autoriser »**, une explication et « ✓ Vu ».
- Le motif vient de `system/permission_denied` (`decision_reason_type`,
  `message`) ou de la `tool_result` en erreur du même appel
  (`PermissionDenial.enrich`). Le `result` ne donne que l'outil.
- **Refus traités** : `POST /api/project/:name/denials/ack {toolIds, action:
  seen|granted, tool?}` ajoute `notification/denials_acknowledged` au log.
  Le volet et le panneau ne ré-affichent jamais un `tool_use_id` acquitté.
  « + Autoriser » accorde l'outil puis acquitte. Repli : `localStorage`
  (`perm.acked`) si la route est absente (serveur pas encore redémarré).
- Cause du signalement : l'ancien volet comparait l'outil aux `tools` de
  config.json. Un outil accordé par settings.json (PowerShell) y paraissait
  « manquant », et le volet ré-affichait sans fin les refus du dernier tour.
  Ces refus dataient d'avant la confiance du dossier (0.30.0). Testé le
  2026-10-05 : dans un dossier de confiance avec `PowerShell` autorisé,
  `Get-Content @(…)` et `Get-Content $(…)` passent ; une règle de préfixe
  `PowerShell(Get-Content:*)` n'apporte rien, et n'est donc pas ajoutée.
- Sans motif connu (événement du CLI hors de la fenêtre chargée, seul le
  `result` reste), un refus **Bash ou PowerShell** est classé `command` ; les
  autres outils sont classés `unknown`. Jamais `tool` par défaut (0.37.1).
  Fixture : la commande réelle `Get-Content README.md,CHANGELOG.md,…`.
- `dispatch.mjs` ajoute `simpleCommandsRule()` au prompt des musiciens :
  préférer Bash ou des commandes PowerShell simples.
- Recettes : `_test_permission_denial.mjs` (classification, enrichissement,
  acquittements), parcours HTTP `denials-ack` et navigateur `denial-ack`,
  scénario 7c de `_test_pool_chef_dispatch.mjs`.

## Plus de « mis de côté » (0.38.0)

Demande utilisateur : « Ce concept de mis de cote n'a plus d'interet. Fais une
etude du code, et supprime le concept. Fais attention a ne rien supprimer
d'autre ». Un projet remis en activité restait hors de la liste principale.

- Supprimés : le champ `parked` (config.json, `/api/config`,
  `/api/pupitre`), `healthTracked`, le cache de 60 s des projets parqués, la
  route `POST /api/project/:name/park`, le bouton ⊟ et le menu « Mettre de
  côté / Remettre en avant », le groupe « Mis de côté » du rail, le groupe
  « Parqués » de la vue Projets, les badges PARQUÉ / MIS DE CÔTÉ / PARKED,
  l'étagère « En attente » (code mort), et leur équivalent dans l'app Android
  (0.8.0).
- **Tous les projets sont traités pareil** : liste principale, cadres,
  attention et santé (stall, processus perdu).
- Un ancien `"parked": true` resté dans un config.json est **ignoré**. Les
  fixtures de régression le gardent sur zeta et eta pour le prouver.
- Ne pas réintroduire de notion équivalente sans demande explicite.
  Recettes : `_test_projects_view.mjs` (section 4), parcours HTTP `no-parked`
  et navigateur `groups`, `tiles`, `only`, `cards-order`.
- Retour arrière : `git revert` jusqu'au tag `pre-remove-parked-v0.37.2`. La
  copie du config.json d'avant est dans
  `.tmp/config.before-remove-parked.json` (locale, non versionnée).

## Rouge = vrai incident ; arrêts, essais et attentes neutres (0.47.2)

Remarque utilisateur : « Si il n'y a pas eu de probleme, ca n'aurait pas du
etre affiche en rouge: piplineLab ne repond pas ou processus perdu ».

- **Rouge réservé** à un PID mort sans result et à un stall réel :
  `Salle.alarming(r)`. Le rail, les cadres, l'attention, le bandeau, la vue
  Projets, le pupitre et le volet passent tous par là (ou par
  `healthFlag(r).neutral`).
- **Arrêt volontaire** : `kill-stalled.mjs <p> --by chef|supervision|test|utilisateur
  --reason "…"` écrit `stopped_by`. Les libellés viennent de
  `TurnCore.stopWord` et `stopText` (« ■ Arrêté par la supervision — motif »).
  L'état reste `error`, en gris.
- **Tour d'essai** : `dispatch.mjs … --test "<libellé>"` (ou
  `ORCH_TEST_LABEL`, retiré de l'env des fils) pose `user_prompt.test`. Le
  champ additif `testRun` est affiché « 🧪 test en cours » ou « 🧪 test
  interrompu », jamais en rouge. **Tout tour lancé pour essai par un Claude
  ou un test doit porter `--test`.**
- **Battements** (`runCodex`) : `system/heartbeat {provider, waitingMs,
  intervalMs, text}` quand codex se tait depuis `ORCH_HEARTBEAT_MS` (30 s).
  `lastMeaningful` les ignore. `scanProject` en tire `waitingProvider` : avec
  un battement frais (moins de max(2,5 × intervalle, 90 s)), il n'y a pas de
  stall jusqu'à `PROVIDER_WAIT_MAX_MS` (20 min).
- **Échec fournisseur** : `providerFailureText()` met « ✕ échec : NVIDIA 504
  après 5 min 00 s » en tête du result. La passerelle ajoute « (après N) » à
  ses erreurs.
- Recettes : `_test_neutral_stop.mjs` charge les vrais `salle.js`,
  `projets.js` et `pupitre-row.js` dans un bac à sable vm, et fait tourner le
  vrai dispatch avec une doublure de codex. S'y ajoute la section 3 de
  `_test_responses_shim.mjs`.

## Reprise d'une pause : plus aucune « réponse attendue » (0.134.0)

Signalement (2026-10-22) : « [projet] est toujours marqué avec "votre réponse
attendue" ».

- Moteur : à la reprise (toute réponse), `question` quitte `run.json`
  (historique `answeredQuestions`). `/api/pipeline-runs` : `question` et
  `pause` seulement pour une exécution en pause.
- **Une question n'attend plus dès qu'un tour du même musicien s'est ouvert
  après elle** (`TurnCore.questionOpen`, `QuestionRule` côté Android) : bulle du
  fil « ↻ reprise — plus de réponse attendue », sans bouton. Source du début de
  tour : flux en direct, `lastTurnStartAt` de `/api/config` et `/api/pupitre`.
  Redémarrage nécessaire (routes, `turn-core.js`).
- Recettes : `_test_resume_clears_question.mjs`, HTTP `resume-no-question`,
  navigateur `question-superseded`, JVM `QuestionRuleTest`.

## Cartes à jour en direct, pipelines et coupures du flux compris (0.135.0)

Signalement (2026-10-22, app 1.1.0) : « a l'instant je ne vois dans pilotage sur
l'application : 1 en cours » / « après avoir relancé l'application je vois bien
les 2 tâches en cours ».

- **Ouverture de tour** : partout la règle du serveur (`TurnCore.isTurnStart`,
  `stateAtTurnStart`). Une exécution de pipeline lancée ou reprise par le chef
  n'écrit ni `init` ni message assistant dans le journal du musicien : l'app
  Android (`Musician.ingest`, `LiveStateRule.stateAtTurnStart`) l'ouvre sur
  `pipeline_start`, comme le dashboard.
- **Rattrapage par le relevé** (`TurnCore.snapshotState`, miroir
  `data/LiveStateRule.kt`) appliqué à chaque `/api/pupitre` : départ vu par le
  serveur (`lastTurnStartAt` plus récent) ⇒ aussitôt ; autre écart (en cours,
  question, échec) ⇒ au 2ᵉ relevé consécutif ; non lu / prêt et en cours /
  réflexion jamais. L'app relit `/api/config` au retour au premier plan.
- Recettes : `_test_live_state.mjs`, navigateur `snapshot-live`, JVM
  `LiveStateRuleTest`. Redémarrage nécessaire pour `turn-core.js` servi.

## Fil du chef : chaque message porte ses musiciens (0.182.4)

Remarque utilisateur (2026-11-16) : « Les tags sur les messages ne sont pas exactes
du tout. Je vois par exemple très peu de message dédiés à [projet], et aucun ne lui
correspond » (filtre « Messages de » de 0.179.0).

- `scripts/chat-tags.mjs` (`tagEvents`, pur) : `/api/conductor-chat` sert `projects`
  sur chaque message, sur des données attachées : source d'un musicien ; réveil
  (lignes « — X ✓ » de `buildWakePrompt`) ; notification système (`about`, identifiant
  d'exécution → `run.json`, sinon en-tête fixe de `LEGACY_HEADERS`) ; tour du chef →
  tâches lancées par ce tour dans le **registre des demandes** (`logs/requests/`, par
  `orch_turn` : le chef lance par ses propres scripts, `dispatch.mjs` est rarement
  dans la commande), relais `[NEEDS_CHEF_INPUT_FROM:X]`, @X, liens `[[projet:X]]`.
  **Jamais une recherche de mots dans le texte.** Réponse à un réveil : `wake: true`.
- Fil lu sur 2, 6 puis 16 Mo de journal (`readConductorChatEvents`, `stream_event`
  sautés) jusqu'à `n` messages ; client : 120 (`CHAT_HISTORY_N`).
- Filtre (`chat-filter.js`, `ChatFilterRule.kt`) : `projects` d'abord, règles de
  0.179.0 seulement sans eux ; entrées en direct ré-étiquetées après chaque tour et
  chaque rapport (`withServerTags`). Toute nouvelle notification système passe
  `about` (`notify.mjs --about <projet>`).
- Redémarrage nécessaire (route, `/api/notify`) ; le client est lu sur le disque.
- Recettes : `_test_chat_tags.mjs`, HTTP `chat-tags`, JVM `ChatFilterRuleTest`.
- **Historique filtré** (0.186.2, « aucun musicien ne filtre en fait ») : le fil chargé ne couvre que
  ~6 h ; `GET /api/conductor-chat?project=X` (toute casse, inconnu 404) remonte le journal
  (jusqu'à 48 Mo) jusqu'aux `n` derniers messages de X. Web et app (1.12.1) les affichent avant le
  fil chargé quand le filtre est actif (`applyWithOlder`), sans doublon. Recettes : `_test_chat_tags.mjs`
  §4b, HTTP `chat-project-filter`, JVM `ChatHistoryFilterTest`.
- **Héritage** (0.186.1, « Et pourquoi ce message (ta question) n'est pas taggé
  [projet] ? ») : une réponse du chef qui ne nomme aucun musicien prend ceux du
  message qui a ouvert son tour ; un message de l'utilisateur qui n'en nomme aucun
  et cite un message (préfixe de réponse du web ou de l'app) prend ceux du message
  cité, retrouvé par son texte. Nommer = @X, « X : » en tête (nom de la flotte),
  préfixes du composer « Réponse pour X » / « À propos de X », lien `[[projet:X]]`.
  Nommés d'abord ; rien de déductible ⇒ rien. Recette : `_test_chat_tags.mjs` §1b.

## Fil du chef : les messages du serveur ne sont pas ceux de l'utilisateur (0.188.0)

Retour utilisateur (2026-11-19) : « Je ne pense pas que je devrais voir ce genre de
message ([ALERTE n=1] ...) ».

- **Tout message du serveur au chef porte la source `supervision`** (alertes, question
  d'un musicien relayée, avis de réponse de pause) : `source: ChefAlerts.SUPERVISION_SOURCE`
  sur le ticket. **Toute nouvelle mise en file du serveur vers le chef fait de même**
  (`_test_supervision_thread.mjs` §5 le vérifie dans `server.js`).
- Règle unique `TurnCore.machinePrompt` / `chefReplyShown` / `stripForUserMark`
  (`public/turn-core.js`, miroir `data/SupervisionRule.kt`) : source `supervision` /
  `wake`, ou préfixes fixes des anciens journaux. Fil web et app : une ligne « ⚙
  supervision · … » repliée ; la réponse du chef à une alerte (ou un avis) y reste
  rangée sauf question à l'utilisateur, marque `[POUR_UTILISATEUR]` en tête, ou tâche
  lancée par le tour. `/api/conductor-chat` : `machine {kind, label, summary, reply?}`.
- **Ciblée gérée par le musicien** (`targetedHandledByMusician`) : une non-régression
  ciblée KO / interrompue ne réveille pas le chef tant que le musicien qui l'a lancée
  (ou celui de la copie, couloirs compris) est en tour, ni si une relance a démarré ;
  signalée au balayage suivant la fin du tour si rien n'a repris. Complète, par
  périmètre et a posteriori : inchangées.
- Redémarrage nécessaire (route, `turn-core.js`, source des tickets).
- Recettes : `_test_supervision_thread.mjs`, HTTP et navigateur
  `chef-thread-supervision`, JVM `SupervisionRuleTest`.

## Fil du chef : chaque réponse est montrée (2026-12-16)

- Un tour peut porter plusieurs `result` (une commande d’arrière-plan finit après la réponse),
  et le journal écrit le premier APRÈS le texte du second (retenue du contrôle de langue).
  Règle unique `TurnCore.resultText` : un `result` affiche son propre champ `result`, le
  dernier texte seulement s’il est vide ou en erreur (API du fil et direct). Une réponse repliée
  avec sa supervision entraîne les suivantes du même tour. Recette :
  `_test_chef_answers_never_lost.mjs`.
- **Aucune suite ne publie en production** : `runNode` impose `ORCH_PORT=9` ; une racine sous
  le dossier temporaire sans port demandé met l’avis en attente (`notify-spool.mjs`).

## Fil du chef : les messages de service sont repliés (0.222.0)

Demande utilisateur (2026-11-26) : « Je ne veux pas voir les messages de service. Il faut
ne pas afficher les messages qui ne m'apportent aucune information, ou qui n'ont pas
besoin de moi ».

- **Une seule règle**, `TurnCore.isServiceMessage` (`public/turn-core.js`, miroir
  `SupervisionRule.isServiceCard` côté app) : tout message du serveur au chef (alerte,
  `[CALLBACK_WAKE]`, `[NEEDS_CHEF_INPUT_FROM:…]`, `[RÉCAP REGISTRE]`, avis de pause ; la
  ligne « pause pour limite » exceptée, qui dit pourquoi un musicien s'est arrêté), et toute
  carte de processus qui dit qu'aucune décision de l'utilisateur n'est attendue (formulations
  fixes du moteur « pause de processus, transmise au chef » / « tranchée par le programme »,
  source `pipeline-code-decision`).
- **Réponse du chef à un tour interne** : rangée avec son message (`chefReplyShown`) pour
  tous les types, réveil et question d'un musicien compris, sauf question à l'utilisateur,
  `[POUR_UTILISATEUR]` en tête (retiré à l'affichage) ou tâche lancée par le tour. **Le chef
  doit donc marquer `[POUR_UTILISATEUR]` un point de réveil qui informe l'utilisateur**.
- **Rien n'est supprimé** : `/api/conductor-chat` sert ces messages avec `service: true`
  (le réveil compris, servi désormais comme ligne de supervision au lieu d'être omis) ; le
  journal du chef n'est pas réécrit. Tableau de bord : un bouton « ⚙ N messages de service
  masqués — afficher » en tête du fil, replié par défaut, mémorisé par navigateur
  (`chat.showService`). App : les messages `service` ne sont pas affichés.
- Recettes : `_test_service_messages.mjs` (serveur réel), `_test_supervision_thread.mjs`,
  HTTP `chef-thread-supervision` / `chat-tags`, navigateur `chef-thread-supervision`, JVM
  `SupervisionRuleTest#serviceMessagesAreNotShown`.

### Entries of the thread never shrink (2026-11-28)

User: « A quoi correspondent ces lignes marron horizontales sur l'ui web de l'orchestrateur ?
J'ai l'impression que ce sont des blocs qui manquent ». Not the service messages (they leave no
node): `#cv-scroll` is a flex column, and once the thread overflowed flex shrank its entries; a
« Résultats reçus » basket (`overflow: hidden` ⇒ min-height 0) fell to its 2 px border. Rule:
`.cv-scroll > * { flex-shrink: 0 }` — never give a thread entry `overflow: hidden` without it.
Same day: `.cv-body.md` is `white-space: normal` (pre-wrap showed the newlines between the
rendered `<p>`/`<ul>`/`<li>` as a blank space at the head of a chef message). Browser check
`chef-thread-no-flat-lines`.

## Onglet « Artefacts » d'un musicien (0.186.0)

Demande utilisateur (2026-11-19) : « Orchestrateur: dans chaque onglet musicien, un
panel artefact : tous les liens et les téléchargeables (apk, images créés, emails
rédigés, ... pas de code source ! ) ».

- `scripts/artifacts.mjs`, **seul juge** de ce qui est un artefact : liens des
  `result` des tours, fichiers cités par eux ou écrits par l'outil Write, APK de
  `builds/<projet>/`. Journal (et couloirs) lu une fois sur 64 Mio puis
  incrémentalement, index gardé dans `logs/artifacts-index/<projet>.json` (0.190.0 :
  un redémarrage ne perd rien) ; seuls les fichiers cités sont relus sur le disque ;
  **jamais de parcours d'un dossier de projet** : un dossier n'est lu que s'il est cité
  COMME dossier par un result (entre guillemets ou backticks, terminé par un séparateur),
  ses livrables directs seulement (`DIR_MAX_FILES` 60, 20 dossiers au plus, jamais
  récursif, chaque fichier jugé comme un fichier cité).
- **Liste blanche de types** (`KIND_EXTENSIONS` : apk, images, vidéos, sons,
  documents) : le code source est exclu par construction, lien vers du code compris.
  Refusés en plus : dossiers du code / tests / dépendances (`EXCLUDED_DIRS`), refus
  de `file-access.mjs` (secrets, jonctions, `..`), tout segment `psyprofile-data` ou
  « privé », documents du dépôt (`REPO_DOC`), internes d'exécution. Paramètres
  secrets retirés des liens. **N'ajouter à la liste blanche aucun type de code ou de
  configuration.**
- Routes GET `/api/project/:name/artifacts` et `…/artifacts/file?id=` (aperçu ou
  `&download=1`, **par id d'un artefact listé, jamais un chemin du client**). Onglet
  « Artefacts » du volet (`salle.js`). Redémarrage nécessaire (routes).
- **App Android 1.14.0** (signalement 2026-11-20 « je ne vois pas d'onglet artefact ») :
  onglet « Artefacts » du détail d'un musicien (`ui/fleet/ArtifactsTab.kt`, règles pures
  `data/Artifacts.kt`), mêmes routes ; PDF rendu dans l'app (`PdfRenderer`), images en
  plein écran avec zoom, « Ouvrir avec une app » (cache `artifacts/` partagé par le
  FileProvider), « Télécharger ». **Une adresse 127.0.0.1 n'est jamais donnée au
  téléphone** : `phoneUrl` du site (même chemin), sinon « accessible seulement depuis le
  PC ». L'onglet « File d'attente » (ex-« File ») est la file du musicien, pas des fichiers.
- Recettes : `_test_artifacts.mjs`, HTTP `artifacts`, navigateur `artifacts-tab`, JVM
  `ArtifactsTest`.
- **Adresses du projet, en tête, toujours** (0.189.0, « le panel Artefacts ne donne pas
  l'url du site créé en local pour sa gestion. C'est necessaire ») :
  `scripts/project-sites.mjs`, fusion par port local de : `operations.services` de
  `.orchestrateur/pipeline.json` (tâche planifiée comprise), URL locales et « port NNNN »
  des README*.md / CLAUDE.md du projet (racine seulement ; nom = cellule du tableau ou
  titre de section), URL locales citées dans les résultats et le texte du model sur TOUT
  l'historique (lu une fois puis par incréments, état `logs/artifacts-sites/<p>.json` ;
  jamais la sortie d'un outil ; 7777/7778 réservés à l'orchestrateur ; ports éphémères
  ignorés). Téléphone : `tailscale serve status --json` (https publié), sinon adresse
  MagicDNS (« vérifiée » si netstat la montre à l'écoute sur le réseau ; liée à 127.0.0.1
  ⇒ aucune, avec l'explication). État : sonde HTTP (toute réponse = répond). Champ `sites`
  de la même route ; une première lecture longue ne retarde jamais la réponse
  (`sitesScan: 'en cours'`). Jamais de jeton (`cleanSiteUrl`). Recettes :
  `_test_project_sites.mjs`, HTTP `project-sites`, navigateur `artifacts-tab`.

## Attachments

Images uploaded via the dashboard (paste / drag-drop / file picker) land in
`I:\orchestrateur\attachments\` as `att-<timestamp>-<random>.<ext>`.
The folder is gitignored. **No automatic cleanup is implemented (v1).**
Purge manually when it grows large, or wire a scheduled task in a future iteration.

Types and cap (0.108.0, « Acceptes les mkv et les fichiers jusqu'à 500Mo ») :
single source `public/attach-policy.js` (`AttachPolicy`, browser + server):
PNG/JPG/WEBP/GIF, MP4/WEBM/MOV/MKV (`.mkv` also by extension), 500 MB per
file; HTTP `requestTimeout` 1 h. Recettes : `_test_attach_policy.mjs`, HTTP
`attach-mkv-500` (500 MB accepted, +1 byte refused), navigateur `attach-mkv`.

Documents (0.184.0, « Oui rajoutes ça, au plus vite. J'en ai besoin en prod ») :
PDF, DOCX, TXT, MD, XLSX, CSV, same cap; the extension wins over a vague or
wrong type. They ride the `videoPaths` channel (by path, never an image block):
`dispatch.mjs` adds `attachedFileNote` (`scripts/attach-note.mjs`, « read with
Read ») for Claude and codex. Android 1.12.0: `data/AttachTypes.kt` (mirror).
Recettes : `_test_attach_documents.mjs`, HTTP et navigateur `attach-documents`, JVM
`AttachTypesTest`.

- **Bandeau système « prod en retard »** (0.218.1) : kind `prod-late` de `renderSysBanner`
  (`public/salle.js`), texte construit par le serveur (`snap.prodLag.text`, `scripts/prod-lag.mjs`),
  affiché tant que la prod a plus de 6 h de retard sur la dev. Détail : [dev-prod.md](dev-prod.md).

## Jauge de consommation de la barre du haut (2026-11-28)

Demande : « un petit indicateur de l'état de la consommation des tokens openai et anthropic pour
surveiller la fin des 5 heures et de la semaine », puis « un indicateur visuel qui prendrait moins
de place ».

- `public/usage-meter.js` + `usage-meter.css`, élément `#usage-meter` (et `#usage-meter-pop`) à
  gauche de `#conn-status`. Par fournisseur (Claude, puis OpenAI/codex) deux micro-jauges : 5 h et
  semaine. Couleur : vert < 70 %, orange < 90 %, rouge au-delà (`LEVELS` de `usage-meter.mjs`).
  Trait fin = part du temps écoulé de la fenêtre (remplissage au-dessus du trait = consommation plus
  rapide que l'horloge). Inconnu = contour pointillé, aucun remplissage. Aucun texte permanent : le
  détail est dans `title` (survol) et dans la boîte ouverte au clic/toucher.
- Variantes `barres` (défaut, la plus compacte) et `anneaux` ; choix mémorisé dans `localStorage`
  `usageMeter.variant`, forçable par `?jauge=`.
- Données : `GET /api/usage-meter` (`scripts/usage-meter.mjs`), interrogée chaque minute et au
  retour de l'onglet. Claude : `logs/claude-usage.json` (champ `sevenDay` ajouté par `recordUsage`
  de `usage-budget.mjs`). codex : fin des fichiers `rollout-*.jsonl` les plus récents de
  `ORCH_USAGE_CODEX_HOME` / `CODEX_HOME` / `~/.codex` (`rate_limits.primary|secondary`, fenêtre
  reconnue par `window_minutes` 300 / 10080). Une fenêtre réinitialisée depuis le relevé est
  « inconnue », jamais l'ancien chiffre.
- Tests : `scripts/_test_usage_meter.mjs` (navigateur compris, `--shots <dir>` pour les captures),
  contrôle HTTP `usage-meter` de `regression.mjs`. App Android : ligne 82 de `ANDROID-PARITY.md`.

## Toute activité visible du premier coup d'œil (2026-11-26)

Plainte utilisateur : « je dois voir tout ce qu'il se passe. Ce n'est toujours pas le cas. Ce qui a
été fait dans ce sens ne suffisait pas ou est défaillant ? », puis « Je veux pouvoir être sûr de savoir
s'il y a une activité du premier coup d'oeil » (trois musiciens « au repos » pendant une vérification
détachée qui retenait 12 tâches et une chaîne GPU lancée par `cmd /c`).

- **`scripts/live-activity.mjs`, seule règle** (`collectActivity`, lecture seule) : tours (copie
  principale et couloirs, pid + heure de démarrage), vérifications détachées vivantes, processus de
  fond inscrits (`bg-processes.mjs`), pipelines en cours (`waiting` s'ils sont en pause), processus
  non inscrits du filet. État par musicien `turn | background | waiting | rest`, titre (« file
  retenue par la vérification X, N tâches »), compteur `total` (travaux vivants ; une pause n'en est
  pas un). **Toute nouvelle source d'activité y entre** (et dans `_test_live_activity.mjs`).
- **Tâche détachée d'un musicien** : `node scripts/bg.mjs run --label "…" [--eta-min N] -- <commande>`
  (type `musician-task`, `bg-task.mjs` sous le superviseur), `progress <id> "<texte>"`, `list`. Journal
  `logs/bg-processes/<id>.log`, fin notifiée comme tout processus de fond. Consigne de fin de tour
  (`backgroundRule` de `dispatch.mjs`) : obligatoire, plus de `cmd /c` ni WMI seul.
- **Filet** (`createProcessWatch`, balayage du serveur toutes les 60 s, `ORCH_ACTIVITY_WATCH_MS`,
  table lue par `listProcessesAsync`, jamais sur la boucle ; mémoire `logs/activity-watch.json`) : un
  processus de plus de 5 min resté après la fin du tour dont il descend, ou lancé pendant un tour et qui
  nomme le dossier du musicien, non inscrit (ni descendant d'un inscrit, ni auxiliaire de
  l'orchestrateur) ⇒ « processus non inscrit » sur la carte. Rien n'est tué.
- **Indicateur unique** `public/activity-core.js` (`ActivityCore.indicator`, miroir
  `data/Activity.kt#ActivityRule`) : ● ACTIF (vert, animé) / ◐ ACTIF EN FOND (bleu, animé) /
  ❓ TA DÉCISION (ambre) / ○ au repos. Cadres (`salle.js`, `data-activity`), vue « Activité en
  cours » `#activity-board` et compteur `#activity-count` (`public/activity-board.js`, 10 s) ; app :
  `PilotageSheet` (« En cours » compte le fond) et en-tête.
- **Rangement** (2026-12-16, « Je veux voir tout ce qui tourne ») : on ne masque rien, on range.
  Ce qui tourne dans un Windows Terminal ouvert depuis l’explorateur est le terminal de
  l’utilisateur (élément `user-terminal`, `project: null`, listé avec sa durée, hors `total` et
  hors cartes). Un service appartient au projet qui le déclare (script en chemin absolu ou dans son
  dossier), sinon à celui dont la ligne de commande nomme le dossier, avant le tour dont il semble
  descendre : la mémoire du filet ne clôt pas les tours et Windows réutilise leurs numéros de
  processus. Un service déclaré par un script est reconnu quand la commande EXÉCUTE ce script
  (directement ou par la commande en texte d’un shell, `cmd /c "node <script> >> journal"`), pas
  quand elle le cite (`bash -c "tail -f …"`, `node -e`, `-m`, `--check`) : le processus qui le cite
  reste listé comme non inscrit. Un processus qui nomme le script et écoute le port déclaré est le
  service quelle que soit la forme de sa commande. Dans le terminal
  de l’utilisateur, ce que lance un tour qui y tourne reste au musicien (reste du tour, fenêtre) ; un
  programme long nommant un dossier de projet, lancé pendant un de ses tours, reste listé, et un
  serveur dans un dossier de projet reste dans ses services ; une invite du terminal ne tient jamais
  lieu de ce qu’elle lance. Tests : `scripts/_test_activity_filing.mjs`,
  `scripts/_test_activity_terminal.mjs`.
- Route `GET /api/activity[?project=]`. Redémarrage nécessaire (route, filet) ; `bg.mjs` et la
  consigne sont actifs tout de suite.
- Recettes : `_test_live_activity.mjs`, HTTP `activity-api`, JVM `ActivityTest`.

### Services permanents, à part de l'activité (0.241.0)

Constat (2026-12-01) : « Je vois toujours 3 projets en "Actif en fond". psyAI, Ayor et Bookhaven. Que
sont-ils en train de faire ? » — un serveur (Ayor `serve_review`, psyAI `psyai-service.mjs`) et un
gardien (BookHaven `bookhaven-watchdog.mjs`), pas du travail.
- **Reconnaissance** (`withServices` dans `createProcessWatch`, `live-activity.mjs`) : une trouvaille
  du filet est un service si sa ligne de commande contient le `process` d'un service que le projet
  déclare (`.orchestrateur/pipeline.json` → `operations.services.<nom>` : `process`, `port` ; port
  sinon tiré de `check.url` / `versionUrl` ; `declaredServicesOf`, `readDeclaredServices`, relus au
  changement du fichier) et nomme le dossier du projet ; sinon, non déclarée, si elle vit depuis
  `SERVICE_MIN_AGE_MS` (1 h) **et** a été lancée par le Planificateur de tâches (ancêtre `svchost … -s
  Schedule`) ou écoute un port TCP (elle ou un descendant ; `proc-tree.mjs listListeningAsync`,
  `netstat -ano`). Un service déclaré sans processus est listé « arrêté ». Pas de mot-clé sur les noms.
- **Jamais une activité** : `collectActivity` met les services dans `byProject[p].services` (`serviceRow` :
  nom, `running|stopped`, port, depuis quand, déclaré ou reconnu) et les fenêtres visibles dans
  `byProject[p].windows` ; ni `items`, ni l'état, ni le compteur `total`. Une fenêtre d'un vrai
  travail reste aussi un élément `window` d'activité.
- **Affichage** : voir « Services du serveur, à part du travail des musiciens (0.243.0) » ci-dessous
  (la section du volet Activité et la puce `⚙ N` de la carte de la 0.241.0 n'existent plus).
- **Lancer un service** : `node scripts/bg.mjs service [--project p] [--cwd dir] -- <commande>` —
  Win32_Process Create avec fenêtre cachée, hors registre du travail (`NOT_RECORDED`) ; consigne des
  musiciens (`backgroundRule`).
- **Toute la flotte, même règle (0.242.0)** — « Pourquoi Ayor comme service ? Et pourquoi pas Soundhive
  et vuBox ? » : soundhive et vuBox tournaient sans fenêtre et n'étaient vus nulle part. Les services
  déclarés sont cherchés dans toute la table des processus, fenêtre ou non, quel que soit le lanceur :
  le fragment `process` correspond si la ligne nomme le dossier du projet, si le fragment est un
  chemin absolu (`I:\Dev\vuBox-win\server.js`), ou — fragment avec un séparateur — si ni le processus
  ni ses ancêtres ne nomment un dossier de la flotte (gardien lancé par nssm avec un script relatif ;
  un script relatif lancé sous un tour d'un autre projet n'est jamais attribué). Une déclaration avec
  `port` sans `process` est rapprochée par le port (écouteur système ou proxy `tailscaled` écarté).
  Une tâche `bg.mjs run` dont la commande lance un service déclaré du projet est ce service, pas du
  travail. Champs : `tooling: true` (serveur d'outillage, « service d'outillage » à l'écran : le serveur
  des brouillons d'Ayor), `checkout: "prod"` (service de la copie de production seulement, jamais
  « arrêté » sur une copie dont `.orchestrateur-instance.json` dit `role: dev`). Non déclaré, un
  processus lancé par nssm/srvany/winsw compte comme une tâche planifiée. L'orchestrateur déclare
  les siens (`orchestrateur-server`, `orchestrateur-watchdog`) dans son `.orchestrateur/pipeline.json`.
- Recette : `_test_permanent_services.mjs`.

### Services du serveur, à part du travail des musiciens (0.243.0)

Demande (2026-12-01) : « Il faut faire la différence entre les services lancés sur le serveur
(bookhaven, soundhive, vubox, ...) et les musiciens qui tournent. Il faut une distinction beaucoup plus
nette ». Deux notions, jamais mélangées :
- **Travail des musiciens** (tours, vérifications, mises en prod, tâches détachées) : seul compté par
  `#activity-count` (`total` de `/api/activity`), seul montré dans le volet « Activité en cours — travail
  des musiciens » (`activity-board.js`) et sur les cartes (`salle.js` `cardHtml` : aucune marque de
  service). Une fenêtre d'un vrai travail reste un élément `window` d'activité.
- **Services du serveur** : leur compteur `#services-count` (violet, bordure pointillée, « ⚙ N en
  marche ⊘ M arrêtés », caché s'il n'y en a aucun ; `ActivityCore.serviceCounts` /
  `servicesCounterText`) et leur volet `#services-board` « ⚙ Services du serveur »
  (`public/services-board.js`, même relevé que l'activité, aucune requête en plus) : tableau service,
  projet, état, port, depuis quand, lien de santé, fenêtre visible (`ServicesBoard.tableHtml`). Un seul
  volet ouvert à la fois (`ActivityBoard.close` / `ServicesBoard.close`). Téléphone : chaque service en
  bloc de lignes « libellé | valeur ». La page du musicien montre ses services avec le même tableau sous
  son propre titre violet, jamais dans l'occupation.
- **Lien de santé** : `health` d'un service déclaré = `check.url`, sinon `versionUrl` (http(s) seulement,
  `declaredServicesOf`) ; `ServicesBoard.healthHref` remplace une adresse locale (127.0.0.1, localhost)
  par l'hôte du tableau de bord quand la page est ouverte d'une autre machine (Tailscale).
- `/api/activity` : `serviceCounts` {running, stopped}, jamais ajouté à `total`.
- Recettes : `_test_services_apart.mjs` (navigateur compris, `--shots <dir>`), contrôle HTTP
  `activity-api`.

### Occupation des couloirs et des files (0.233.0)

Demande (2026-11-27) : « un affichage clair sur le dashboard et dans la page du musicien, de
l'occupation des files… ».
- `occupancyOf` (`scripts/live-activity.mjs`, pur) donne `byProject[p].occupancy` dans
  `/api/activity` : `lanes` (couloir 0 = copie principale ; occupé par un tour vivant — verrou
  `turnlock` — ou par une tâche garée `<k>.task.json`, avec titre, état, durée), `mainCopy` (la
  vérification détachée qui tient la copie principale, décidée par `holdsMainCopy` de
  `queue-requeue.mjs`, la même règle que la retenue `verifying` : jamais celle d'un couloir, ni un
  coureur mort ; une livraison commitée depuis moins de 2 min la tient encore), `queue` (chaque tâche
  « prête » ou « retenue » avec `heldBy.kind`, la référence et la raison), `counts`.
- Un seul rendu, `ActivityBoard.occupancyHtml` (`public/activity-board.js`) : section « Couloirs et
  files » du volet « Activité en cours » (un bloc par musicien qui a un couloir pris, une copie tenue
  ou une file) et bloc `.dive-occupancy` de la page du musicien (`Salle.renderDiveOccupancy`,
  rafraîchi à chaque relevé de 10 s, sans requête en plus).
- Recette : `_test_occupancy.mjs`.

## Atelier vocal (2026-11-29)

Demande : « avoir ce qui se raproche le plus d'une discussion orale avec toi. Je voudrais pouvoir te
décrire un projet et que tu m'aides à le creuser et le facçonner », puis « fais en sorte qu'il soit
facile de changer de modèle ».

- Page autonome `/atelier` (`public/atelier.html`, `atelier.js`, `atelier.css`), lien dans le menu ⋮.
  Aucune ressource externe ; s'ouvre aussi dans le navigateur du téléphone.
- **Voix** : modèle temps réel OpenAI (`VOICE_MODELS` de `scripts/atelier.mjs` : gpt-live-1.1 par
  défaut, gpt-live-1, gpt-realtime-2). Audio en WebRTC direct navigateur ↔ OpenAI ; l'offre SDP part
  vers `POST /api/atelier/sessions/:id/offer`, le serveur la porte à OpenAI (`exchangeOffer`, repris de
  `src/openai.mjs` de psyAI : `/v1/live/sessions` ou `/v1/realtime/calls`) et renvoie la réponse SDP.
  **La clé n'est jamais envoyée au navigateur** (pas même un jeton éphémère), ni journalisée, ni mise
  dans l'environnement d'un enfant : `loadOpenAiKey` lit `secrets/openai.key` de l'orchestrateur, sinon
  le fichier de psyAI (`I:\psyprofile-data\psyai\openai.key`) ; l'instance de test (catalogue hors
  ligne) ne lit que `ORCH_ATELIER_KEY_FILE`. Les erreurs d'OpenAI ne sont rendues que par leur statut
  et leur code (`describeVoiceError`).
- **Fond** : un modèle de réflexion (Claude Opus 5.5 par défaut ; Opus 5.5, Fable 5.2, Sonnet 5.5 par
  le CLI — `oneShotClaude` — ou un modèle texte OpenAI par codex — `oneShotCodex`, via `callerFor`).
  `POST …/analyze` lui donne la flotte (noms de `config.json` sans le chef), la doc README/CLAUDE.md
  des projets qu'il a demandé à lire (`lire`), la fiche et la transcription (prompt borné à ~24 000
  caractères, la fin gardée). Il répond en JSON : un correctif de fiche (`ajouter` / `retirer`) et au
  plus deux notes `pour_la_voix`, envoyées à la voix sur le canal de données préfixées `[FOND]`
  (`session.instructions.append` pour gpt-live, `conversation.item.create` système pour
  gpt-realtime). Une note déjà soufflée ne l'est pas deux fois. Un tour à la fois par session (409).
  Déclenché par la page à la fin d'un tour de parole de l'utilisateur, au plus toutes les 30 s, et par
  « 💭 Réfléchir ».
- **Changer de modèle** : sélecteurs Voix et Fond en tête de page. La voix change entre deux
  conversations (409 pendant) ; le fond à tout moment (le tour suivant l'utilise). Défauts : cases
  `atelier.voix` et `atelier.fond` de la page Models (onglet « Atelier vocal », `model-pipelines.mjs`),
  lues par `atelierDefaults`. Les voix sont au catalogue OpenAI avec la seule capacité `voice-live`,
  donc proposées dans la case voix et nulle part ailleurs. L'onglet n'est jamais un choix du Routage
  (`NOT_ROUTED`).
- **Fiche** : `normalizeSheet` / `applySheetPatch` (pures), corrigeable au clavier (`PATCH`), session
  enregistrée dans `logs/atelier/<id>.json` (non versionné). Coût : minutes de voix
  (`session.usage.updated` de gpt-live, sinon l'horloge du navigateur).
- **Confier au chef** : `POST …/handoff` écrit fiche + transcription complète dans
  `attachments/att-….md`, puis la page envoie au chef par `/api/dispatch` (la route du composer, pièce
  jointe dans `videoPaths`) et confirme (`{confirm:true}`).
- Micro : les navigateurs ne l'ouvrent qu'en HTTPS ou sur `127.0.0.1`. Depuis le téléphone :
  `https://<machine>.ts.net:8445/atelier`, le port HTTPS du tailnet publié par
  `tailscale serve --bg --https=8445 http://127.0.0.1:7777` (réglage de la machine hors du code,
  voir « HTTPS sur le tailnet, port 8445 » de `server-runtime.md`) ; le port 443 par défaut du
  `*.ts.net` sert un autre projet.
- Tests : `scripts/_test_atelier.mjs` (navigateur avec un faux WebRTC compris, `--shots <dir>`), HTTP
  `atelier` de `regression.mjs`. App Android : ligne 84 de `ANDROID-PARITY.md`.
- **Avis périmés ou sans objet (0.247.0)** — demande du 2026-12-02 : « Fais en sorte que je ne vois pas les messages dont je n'ai pas besoin ou qui sont out of date ». Seconde règle, à côté de `TurnCore.isServiceMessage` : `scripts/stale-notices.mjs` (`flagStaleNotices`), appliquée par `/api/conductor-chat` (statut de l'exécution relu à chaud dans `logs/runs/<run>/run.json`). Elle marque `service: true` : l'avis de PAUSE (`pipeline-limit`, `pipeline-chef-pause`, ou source `pipeline` dont le texte s'ouvre par « ⏸ ») d'une exécution qui n'est plus en pause (reprise : `running`, ou close : `done`, `failed`, `abandoned` ; statut inconnu : l'avis reste) ; tout avis de pause d'une exécution qui n'est plus le dernier de cette exécution (la question a été acquittée) ; une pause « tranché par : chef » ; la copie d'un avis d'exécution déjà vu (même source, même texte). Le compte rendu de résultat d'une exécution (source `pipeline`) et les messages tapés par l'utilisateur ne sont jamais masqués. Recette : `_test_stale_notices.mjs`.
