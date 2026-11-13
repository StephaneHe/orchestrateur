# Revue complète de l'orchestrateur (copie de développement) — Fable 5.2

Dates : 2026-11-12, reprise le 2026-11-13. Base relue : `dev` à 0.177.0 (commit 1f3afc7).
Corrections livrées dans `dev` en 0.177.2.

Demande de l'utilisateur : « demandes lui de faire une revue complète du projet
orchestrateur (version dev peut-être ?) et de faire des améliorations ou
corrections dans le code et l'UI ».

## 1. Méthode et limites

Quatre relectures indépendantes, en lecture seule, ont couvert :

| Zone | Fichiers |
|------|----------|
| Serveur | `server.js` et ses modules de sécurité (`file-access`, `network-guard`, `permission-store`) |
| Lancement des tours et outils | `dispatch.mjs`, `notify`, `queue`, `kill-stalled`, `todo`, `fleet-status-core`, `suite-lock`, `lanes`, `api-keys`, `local-secret`, `responses-gateway`, `turn-core.js`, `ssh-server.js`, hygiène du dépôt |
| Interface web | tout `public/` hors `vendor/` et `fonts/` |
| App Android | `android/app/src/main/java/com/orchestrateur/` |

Chaque constat retenu a été vérifié par lecture du code autour ; ceux que j'ai
corrigés ont été confirmés une seconde fois par moi avant correction, et chacun
a un test. Limites à connaître :

- Le moteur de pipeline (`pipeline-engine.mjs`, environ 5 000 lignes) et les
  suites de tests n'ont pas été relus ligne à ligne ; seul le passage qui
  vérifie les mots de l'utilisateur l'a été.
- L'interface web n'a pas été ouverte dans un navigateur pendant la revue : les
  constats d'affichage viennent des feuilles de style. Les plus gros fichiers
  (`app.js`, `salle.js`, `models.js`, `todo-panel.js`) ont été relus par
  recherche ciblée, pas ligne à ligne.
- L'app Android n'a été ni compilée ni lancée.
- Un seul constat a été confirmé par exécution (injection dans les
  notifications de bureau, avec une commande inoffensive). Les autres viennent
  de la lecture du code.

## 2. Ce qui est sain

- Les lancements de processus passent partout par un tableau d'arguments ; la
  clé `ANTHROPIC_API_KEY` et les clés des fournisseurs sont retirées de
  l'environnement des processus fils.
- Les noms de projets sont vérifiés contre `config.json` avant tout usage dans
  un chemin ou un lancement, dans toutes les routes relues.
- `file-access.mjs` : verdict rendu sur le texte seul (aucun indice sur
  l'existence d'un fichier), comparaison du chemin réel (liens, jonctions, noms
  courts refusés).
- `network-guard.mjs` : calcul d'appartenance aux plages correct, appliqué au
  HTTP et à la montée WebSocket.
- Interface web : aucun texte de model ou de serveur n'arrive dans la page sans
  échappement dans les chemins de rendu principaux ; aucune taille de police en
  pixels (la seule occurrence est la racine prévue par la règle).
- App Android : aucun composant exporté hors l'écran de lancement, sauvegarde
  coupée, aucun jeton dans les journaux.

## 3. Corrigé dans cette revue

Tout est commité dans `dev`, sans push, en version 0.177.2 (entrée du CHANGELOG).

### Sécurité

| # | Défaut | Conséquence | Correction | Test |
|---|--------|-------------|------------|------|
| 1 | Notification de bureau : le texte était collé dans une commande PowerShell, et les guillemets typographiques (’ ‘) ferment une chaîne PowerShell. | Le texte d'un musicien ou d'un appel à `/api/notify` pouvait exécuter une commande sur la machine, hors de toute autorisation. Un texte français ordinaire avec « ’ » cassait déjà la notification. Confirmé par exécution. | Titre et texte passent par l'environnement, jamais dans la commande. | `_test_network_guard.mjs` §6 (PowerShell réel) |
| 2 | Aucune vérification de l'origine sur le terminal central (WebSocket) ni sur la plupart des routes d'écriture. | Une page de n'importe quel site, ouverte dans un navigateur de la machine, pouvait taper dans le terminal central, lancer un dispatch, arrêter le tour du chef, ajouter un projet. La garde réseau ne voit que l'adresse 127.0.0.1. | Toute écriture et toute ouverture de WebSocket venant d'un autre site sont refusées, pour toutes les routes. Scripts, outils et app Android (qui n'envoient pas d'origine) ne sont pas concernés. | `_test_network_guard.mjs` §5 |
| 3 | `/api/media` résolvait le chemin sur le disque avant de le juger. | Un chemin réseau (`\\hôte\partage`) faisait ouvrir par le serveur une connexion vers cet hôte. | Chemin réseau refusé avant tout accès au disque. | `_test_network_guard.mjs` §6 |
| 4 | Le serveur SFTP (port 54782) écoutait sur toutes les interfaces, hors de la garde réseau. | Joignable depuis le réseau de la maison, contre la règle « boucle locale et Tailscale seulement » (l'authentification par clé restait exigée). | Connexion refusée avant toute authentification si l'adresse n'est pas autorisée. | `_test_network_guard.mjs` §4 |
| 5 | La vérification « l'utilisateur a bien écrit ces mots » découpait la conversation sur les lignes vides. | Un message de musicien contenant un paragraphe qui imite une ligne de l'utilisateur valait autorisation (tâche hors pipeline, opération irréversible). À l'inverse, une autorisation écrite au second paragraphe d'un vrai message de l'utilisateur n'était pas retrouvée. | Le moteur écrit un relevé structuré de la conversation, un message par auteur, et y lit les mots de l'utilisateur. | `_test_hors_pipeline_task.mjs` §3 |
| 6 | La lecture web de la passerelle (models NVIDIA) ne contrôlait que le début du nom d'hôte et suivait les redirections. | Une page publique pouvait renvoyer la lecture vers `127.0.0.1:7777` et faire sortir des données du serveur vers un model hébergé. | Chaque saut de redirection est contrôlé, les noms sont résolus, IPv6, formes mappées et plages Tailscale refusées. | `_test_responses_shim.mjs` |
| 7 | La copie temporaire du fichier des clés (`.env.<pid>.tmp`) restait sur le disque si le renommage échouait, et git ne l'ignorait pas. | Un `git add -A` de livraison aurait pu commiter les clés des fournisseurs. | Renommage avec nouveaux essais, copie supprimée dans tous les cas, motif ajouté à `.gitignore`. | `_test_api_keys.mjs` |
| 8 | « Autoriser une fois » : sans identifiant d'appel, une demande identique dans les 15 minutes recevait la décision précédente. | Une autorisation unique pouvait approuver des répétitions de la même commande. | Une décision n'est rendue qu'au même appel. | `_test_permission_prompt.mjs` |

### Robustesse

| # | Défaut | Correction | Test |
|---|--------|------------|------|
| 9 | Passerelle : un en-tête d'autorisation avec un caractère accentué, ou un fournisseur nommé `__proto__`, levait une exception ; la requête restait sans réponse. | Comparaison d'empreintes, recherche stricte du fournisseur, réponse 500 en cas d'erreur interne. | `_test_responses_shim.mjs` |
| 10 | Fichier des règles permanentes d'autorisation écrit par un renommage simple (échec possible sous Windows quand un autre processus le lit). | Renommage avec nouveaux essais. | `_test_permission_prompt.mjs` |
| 11 | Non-régression complète rouge sur 955ce3e : le contrôle « corps de carte de résultat sélectionnable » cherchait le code d'avant l'app 1.8.0. | Réparé entre-temps dans `dev` (0.177.1) ; ma correction, identique, n'a pas été reprise. | `_test_android_copy.mjs` |

### Interface web

| # | Défaut | Correction | Test |
|---|--------|------------|------|
| 12 | Le réglage système « réduire les animations » était ignoré presque partout (pulsations, clignotements, rotations permanents). | Règle globale dans la feuille principale. | `_test_html_output.mjs` §7 |
| 13 | « ↩ répondre » et « ✎ éditer » n'apparaissaient qu'au survol de la souris : invisibles au clavier et sur écran tactile. | Visibles au focus et sur les écrans sans survol. | idem |
| 14 | Le journal d'activité d'un musicien pouvait rester sur « en cours » après la fin du tour (rechargement perdu s'il arrivait pendant un chargement). | Le rechargement est rejoué. | idem |
| 15 | Adresse et nom de fichier des pièces jointes insérés sans échappement dans trois attributs ; un lien Markdown `//hôte` traité comme un chemin local. | Échappement ; `//hôte` neutralisé. | idem |
| 16 | Bouton d'envoi sans nom pour un lecteur d'écran ; zone de saisie et recherche sans libellé ; la recherche citait encore le concept supprimé « parkés ». | Libellés ajoutés, mention retirée. | idem |

### Reprise du 2026-11-13

| # | Défaut | Conséquence | Correction | Test |
|---|--------|-------------|------------|------|
| 17 | Le prompt entier passait en un seul argument de ligne de commande. | Au-delà d'environ 32 000 caractères (un réveil du chef avec plusieurs comptes rendus longs), le lancement levait une erreur après l'écriture de la demande : tour mort sans résultat, musicien « en cours » puis « bloqué ». | Au-delà de 12 000 caractères, le prompt part par l'entrée standard (chemin déjà utilisé pour les images). Un lancement qui échoue écrit maintenant un résultat d'erreur. | `_test_turn_logs.mjs` §4 |
| 18 | Le rechargement à chaud de `config.json` ne relisait que `projects`, `conductor` et `ui`. | `defaults` restait celui du démarrage, et chaque écriture du serveur le réécrivait : le retour arrière `"defaults": {"maxParallel": 1}` « sans redémarrage » pouvait être annulé par un clic. | Toutes les clés de premier niveau sont relues ; les écritures de `config.json` renomment avec nouveaux essais. | `_test_config_reload.mjs` |
| 19 | La fin d'une tâche de couloir cherchait `NEEDS_USER_INPUT:` n'importe où dans le texte. | Un compte rendu qui cite cette sentinelle bloquait le couloir « en attente de réponse » sans qu'aucune question ne s'affiche. | Même règle que le reste du système (début de ligne). | `_test_parallel_lanes.mjs` §5 |
| 20 | Envoi en échec dans le tableau de bord. | Pièces jointes, citation et pipeline choisi perdus ; la bulle restait affichée comme envoyée. | Tout est rétabli, la bulle est retirée. | navigateur `send-failed-keeps-all` |
| 21 | Onglet Mémoire : le rafraîchissement automatique reconstruisait le formulaire. | Le texte saisi dans « Corriger / Périmer / Rejeter » était effacé toutes les 30 à 60 secondes. | Saisie, focus et curseur gardés. | navigateur `kg-tab` |

### Les vérifications HTTP rouges du 2026-11-12

La non-régression ciblée du 2026-11-12 avait fini en « délai dépassé » avec quatre
vérifications HTTP rouges (processus encore vivant, file retenue, terminal routé,
pièce jointe de 500 Mo). Rejoué le 2026-11-13 sur les mêmes corrections, machine
au repos : étage HTTP entier vert (78 réussies, 0 rouge). Les quatre échecs étaient
des dépassements d'attente dus à la charge de la machine ce jour-là, pas à mes
corrections ; la garde d'origine n'intervient dans aucune de ces vérifications.

## 4. Trouvé, non corrigé : à faire dans des tâches dédiées

Corrigés depuis (0.177.2), gardés ici pour mémoire : serveur 1 et la partie
`config.json` de 4 ; lancement des tours 6 et 7 ; interface web 12 (envoi en
échec) et 13.

Classé par importance. Rien ici ne demande une décision de produit ; ce sont des
corrections à planifier.

### Serveur

1. **Rechargement à chaud de `config.json` incomplet** (`reloadConfigFromDisk`) :
   seuls `projects`, `conductor` et `ui` sont relus. `defaults` reste celui du
   démarrage, et chaque écriture du serveur dans `config.json` réécrit ces
   valeurs périmées. Le retour arrière documenté `"defaults": {"maxParallel": 1}`
   « sans redémarrage » peut donc être annulé en silence par un clic du tableau
   de bord. Confiance haute.
2. **Une demande « mettre en file si occupé » peut doubler la file** : la
   décision ne regarde pas si la file est déjà non vide ni si un drain est en
   attente. Entre la fin d'un tour et le lancement de la tête de file, une
   nouvelle demande part directement, devant les entrées qui attendent.
   Confiance moyenne.
3. **Routes asynchrones sans capture d'erreur** : une exception après le premier
   `await` laisse la requête sans réponse (le client attend indéfiniment).
4. **Écritures de la file et de `config.json` par renommage simple** : sous
   Windows, un lecteur concurrent fait échouer le renommage ; pour la file,
   l'erreur est avalée et une tâche déjà lancée peut repartir après un
   redémarrage.
5. **Terminal central** : pas d'écouteur d'erreur sur le WebSocket, appels au
   terminal hors capture.

### Lancement des tours (`dispatch.mjs`) et outils

6. **Un prompt long fait mourir le tour sans résultat** : le prompt entier passe
   en un seul argument ; au-delà d'environ 32 000 caractères, le lancement lève
   une erreur non capturée après l'écriture de la demande. Le musicien reste
   « en cours » puis « bloqué ». Un réveil du chef avec plusieurs comptes rendus
   longs peut atteindre cette taille. À corriger en envoyant toujours le prompt
   par l'entrée standard (déjà fait pour les images). Confiance haute sur le
   mécanisme.
7. **Couloir retenu à tort « en attente de réponse »** : la fin d'une tâche de
   couloir cherche `NEEDS_USER_INPUT:` n'importe où dans le texte, alors que le
   reste du système exige le début d'une ligne. Un compte rendu qui cite cette
   sentinelle bloque le couloir sans qu'aucune question ne s'affiche.
8. **Verrous de tour et de couloir** : le fichier de verrou est créé vide puis
   rempli ; un concurrent qui le lit entre les deux le croit abandonné et le
   prend aussi. Fenêtre de quelques microsecondes. Les verrous périmés ne
   reposent que sur « le PID est vivant » : un PID réutilisé par Windows peut
   faire attendre 4 heures (verrou de tour) ou sans fin (verrou de suite).
9. **`kill-stalled.mjs`** : le fichier de PID est cru sans vérifier que le
   processus est bien un tour ; après un redémarrage de la machine, un PID
   réutilisé pourrait faire tuer un autre programme. Il écrit aussi un résultat
   « arrêté » quand rien ne tournait.
10. **Fichier « dernier message » de codex partagé** entre les branches du mode
    double, les couloirs et les étapes d'un même projet : deux fins rapprochées
    peuvent échanger leurs réponses.
11. **Serveur SFTP** : descripteurs de fichiers jamais fermés si le client se
    déconnecte sans fermer ; taille de lecture fournie par le client non bornée.

### Interface web

12. **Envoi en échec** : les pièces jointes, la citation et le pipeline choisi
    sont perdus, et la bulle du message reste affichée comme envoyée.
13. **Onglet Mémoire** : le texte saisi dans « Corriger / Périmer / Rejeter »
    est effacé par le rafraîchissement automatique (30 à 60 s).
14. **Panneaux latéraux** (Requêtes, Git, Release, Mémoire) : contenu
    reconstruit à chaque rafraîchissement même sans changement ; le focus
    clavier et la sélection de texte sont perdus toutes les 10 à 30 secondes.
15. **Cibles tactiles sous 44 px sur téléphone** : envoyer (38), joindre (32),
    « Répondre via le chef » et « Marquer comme répondue » (environ 20),
    retour et onglets du volet d'un musicien (24 à 26), retirer une pièce
    jointe (18).
16. **Contraste** : la couleur `--fg-3` sert de couleur de texte dans environ
    86 règles, avec un rapport de 2,1 à 2,5 pour 1 (le minimum recommandé est
    4,5). Métadonnées et aides difficiles à lire.
17. **Clavier et lecteurs d'écran** : la fenêtre Briefing n'est pas utilisable
    au clavier ; les onglets du volet n'annoncent pas l'onglet actif ; « lire la
    suite » est un bouton placé dans un bouton ; focus peu visible sur les
    identifiants cliquables.

### App Android

18. **Question coupée** à sa première ligne et 140 caractères, puis à 160 dans
    la citation (déjà notée comme tâche séparée en 0.165.0).
19. **Résultats fantômes non reconnus** : après une reprise, un musicien en
    cours peut passer « prêt » au milieu de son tour, le coût est compté deux
    fois, et le fil du chef libère trop tôt les résultats retenus.
20. **Identifiants de messages aléatoires à chaque rechargement** : avec la
    lecture automatique, la dernière réponse du chef est relue à voix haute à
    chaque déverrouillage ; la position de défilement saute.
21. **Chargements** : une annulation est affichée comme une erreur rouge
    (« journal illisible ») ; les rafraîchissements périodiques continuent
    téléphone verrouillé (une requête toutes les 5 secondes).
22. **Envoi en échec** : même défaut que le web (bulle fantôme, pièces jointes
    perdues).
23. **Déverrouillage perdu à chaque rotation** de l'écran (l'empreinte est
    redemandée).
24. **Écran d'accueil bloqué sur « Chargement… »** quand le serveur est
    injoignable ou l'adresse fausse : aucune erreur, aucun bouton pour réessayer.
25. **Onglet Activité** : le défilement est ramené en bas à chaque événement ;
    impossible de relire plus haut pendant un tour.
26. **Boutons en symbole seul** sans description pour TalkBack, plusieurs sous
    48 dp.

Je n'ai pas modifié l'app Android : une tâche de couloir ne change pas le numéro
de version, et tout build de l'app exige un `versionCode` incrémenté.

## 5. Décisions demandées à l'utilisateur

1. **`/api/notify` sans source.** Aujourd'hui, un appel sans `source` écrit dans
   le fil un message indiscernable d'un message de l'utilisateur ; il compte
   alors comme « dit par l'utilisateur » pour les autorisations (hors pipeline,
   opérations irréversibles), et un musicien qui dispose de Bash peut faire cet
   appel. Choix : (A) refuser un appel sans source ; (B) l'accepter mais
   l'étiqueter « notification », jamais « utilisateur » ; (C) ne rien changer.
   Recommandation : B, qui ne casse aucun usage manuel.
2. **Ajout d'un projet par le tableau de bord.** La route accepte n'importe quel
   dossier existant et une liste d'outils libre, alors que la règle écrite dit
   « les projets vivent dans `I:\Dev` ». L'assouplissement semble volontaire.
   Choix : (A) revenir à `I:\Dev` seulement ; (B) liste de racines autorisées
   dans `config.json` ; (C) garder. Recommandation : B.
3. **Téléphone, navigateur web : boutons 🤖 et ⋮ cachés.** Sous 768 px,
   l'interrupteur de réponse automatique et le menu (autorisations permanentes,
   ajout de projet, briefing, téléchargements) sont inaccessibles. Les afficher
   charge la barre du haut. Choix : (A) les afficher tous les deux ; (B)
   seulement 🤖 ; (C) garder. Recommandation : A.
4. **Jeton dans les adresses ouvertes hors de l'app Android.** Sans effet tant
   que le contrôle par jeton est coupé. À traiter seulement si ce contrôle est
   réactivé un jour.
5. **Fichiers à retirer du dépôt.** `test_key.mjs` (script de débogage isolé, à
   la racine, avec une clé publique en dur, importé par rien) et
   `reports/PHASE_RUN_2026-05-09*.md` (comptes rendus d'une ancienne session).
   Je propose de supprimer le premier ; pour les seconds, supprimer ou déplacer
   dans `docs/`.
6. **Priorité des tâches restantes de la section 4.** Ma recommandation, dans
   l'ordre : les résultats fantômes et les questions coupées de l'app (18, 19),
   l'envoi en échec dans l'app (22), la demande qui double la file (2), les
   verrous et `kill-stalled.mjs` (8, 9), puis le reste.
7. **Travail mis de côté dans `dev`.** Une mise de côté git nommée
   « user-wip-android-copy (not mine, restore after 0.177.0 commit) » est restée
   dans la copie de développement (une modification de `_test_android_copy.mjs`).
   Je n'y ai pas touché. Son contenu semble repris par 0.177.1 ; à confirmer
   avant de la supprimer.

## 6. Suite donnée (2026-11-13, v0.179.0, app Android 1.10.0)

Réponses de l'utilisateur : « 1.B », « 2.B avec I:\Dev par défaut, liste
paramétrable dans l'interface », « 3. A », « 4. ok », « 5. fais au plus pressant
et au plus logique d'abord ».

- Décision 1 (B) : faite. Une notification sans source porte la source
  « notification ».
- Décision 2 (B) : faite. Dossiers autorisés dans `config.json`
  (`projectRoots`, `I:\Dev` par défaut), réglables dans « + Projet ».
- Décision 3 (A) : faite. 🤖 et ⋮ visibles sur téléphone.
- Décision 5 (fichiers) : faite. `test_key.mjs` et les cinq comptes rendus
  retirés du dépôt.
- Section 4, app Android : n° 18, 19 et 22 corrigés (app 1.10.0).
- Restent à faire, dans cet ordre : n° 2 (file doublée), 8 et 9 (verrous,
  `kill-stalled.mjs`), 20, 21, 23 à 26 (app), 3 à 5, 10, 11, 14 à 17.
- Sans réponse : décision 4 (jeton, rien à faire tant que le contrôle par jeton
  est coupé), décision 7 (mise de côté git « user-wip-android-copy »), et la
  mise en production.
