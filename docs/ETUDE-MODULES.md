# Étude : monolithe modulaire et sous-musiciens (pilote : l'orchestrateur)

Demande de l'utilisateur (2026-12-02), étude pilote validée (« ok ») : découper un
projet en modules aux frontières claires, un **sous-musicien** par module (session,
périmètre d'écriture et de tests limités au module), le musicien du projet comme
**intégrateur**, des contrats entre modules testés des deux côtés, et
`orchestrateur-android` rattaché comme sous-musicien. Aucun code modifié par cette
étude. Version mesurée : v0.247.5.

Sources des chiffres : `scripts/regression-perimeters.json` (10 périmètres,
309 suites), le graphe d'imports de `scripts/regression-targets.mjs`
(`referenceGraph`), `git diff` entre les 21 derniers tags (20 livraisons,
v0.240.0 → v0.247.5), les durées médianes par suite des rapports
`.regress/report-*.json` (dont les deux complètes du 2026-12-02 : 308 suites,
69–70 min chacune) et les 19 rapports de vérification de release
(`.regress/report-release-v*.json`) de la période.

---

## 1. Découpage proposé

Point de départ : les périmètres de la non-régression, qui sont déjà des modules
de fait (chaque fichier appartient à un périmètre, chaque suite aussi).

| Module | Contenu | Lignes | Suites | Temps suites (séquentiel) |
|---|---|---:|---:|---:|
| **noyau** | règles d'état partagées navigateur/Node (`turn-core`, `permission-core`, `fleet-status-core`, `queue-hold`, `html-text`) | 1,9 k | 0 | — |
| **serveur** | `server.js`, garde réseau, autorisations, passerelle, `/downloads`, publication APK | 15,5 k | 43 | 4,6 min |
| **client** | `public/**` + parcours navigateur | 23,4 k | 14 (+123 contrôles navigateur) | 0,2 min (+ étage navigateur) |
| **dispatch** | un tour : `dispatch.mjs`, file, couloirs, sessions, langue, models | 13,8 k | 61 | 16,5 min |
| **pipelines** | moteur, catalogue, classement, models par tâche **et** l'infrastructure de processus | 29,7 k | 114 | **73 min** |
| **routage** | tâches du chef, renvois, registre des demandes, balayage | 6,2 k | 32 | 5,0 min |
| **outillage** | non-régression, porte de livraison, sauts en prod, auto-release | 15,1 k | 27 | 3,1 min |
| **panneaux** | données TODO, release, git, artefacts, sites | 2,7 k | 12 | 0,3 min |
| **kg** | graphe de connaissances | 2,5 k | 5 | 0,4 min |
| **navigateur-distant** | Chrome distant par SSH | 0,5 k | 1 | 0,2 min |
| *(transverse)* | `git-run`, `atomic-file`, `no-window`, doublures `fake_claude`/`fake_codex` | — | — | changement ⇒ tout |

Ajustements nécessaires avant d'en faire des modules :

1. **Extraire un module `processus`** de `pipelines` : `bg-processes`, `folder-lock`,
   `isolated-copy`, `test-process`, `suite-lock`, `proc-tree`, `pause-diagnosis`,
   `run-index`… Ce sont eux que `serveur` (24 fichiers importés), `dispatch` (27) et
   `outillage` (9) vont chercher dans `pipelines` : ce n'est pas du moteur, c'est de
   l'infrastructure commune. Sans cette extraction, `pipelines` reste le nœud de
   tout le reste.
2. **Casser le cycle `dispatch ⇄ pipelines`** (27 fichiers dans un sens, 21 dans
   l'autre : `lanes`, `claude-limit`, `language`, `queue-requeue`, `test-catalog`).
   Tant qu'il existe, ces deux modules n'en font qu'un. Même chose, en petit, pour
   `dispatch ⇄ routage` (6 / 4).
3. **`noyau` devient le module des contrats partagés** (déjà sans suite propre,
   déjà importé des deux côtés navigateur/Node).
4. **`panneaux`, `kg`, `navigateur-distant`** sont trop petits pour un sous-musicien
   chacun : un seul module « annexes », ou aucun sous-musicien (le musicien du
   projet les garde).
5. **`orchestrateur-android`** (dépôt séparé) devient le module `android`.

Contrats (ce qu'un module expose, mesuré en fichiers importés par un autre module) :

| Consommateur → fournisseur | Fichiers importés | Nature du contrat |
|---|---:|---|
| dispatch → pipelines | 27 | moteur + processus (à scinder, point 1) |
| serveur → pipelines | 24 | processus, index des exécutions, diagnostic de pause |
| serveur → dispatch | 23 | file, couloirs, budget d'usage, spools |
| pipelines → dispatch | 21 | **cycle** (point 2) |
| routage → pipelines | 13 | moteur, classement, opérations typées |
| serveur → panneaux | 10 | données TODO, git, release |
| outillage → pipelines | 9 | processus, verrous de suites |
| dispatch → routage, serveur → routage | 6 + 6 | registre des demandes, tâches en attente |
| serveur → android | API HTTP | `docs/android-api-contract.json` (déjà testé des deux côtés) |

Un contrat = la liste des fichiers « exposés » d'un module + une suite de contrat
détenue par le fournisseur et rejouée par les consommateurs. Aujourd'hui seul le
contrat Android a cette forme.

---

## 2. Mesure sur les 20 dernières livraisons

Modules touchés : fichiers de code et suites, hors docs et numéro de version. Le
registre `regression-perimeters.json` (modifié à chaque nouvelle suite) est
neutralisé et les parcours navigateur sont comptés dans `client`, comme ils le
seraient avec un registre par module. « Lancées » = sélection actuelle par
périmètre ; « évitées » = suites lancées appartenant à un module **non touché**
(elles ne tournent aujourd'hui que parce qu'un autre module les « utilise »).

| Livraison | Modules touchés | Lancées (min) | Évitées | Min évitées | Vérif. release réelle (suites / min) |
|---|---|---:|---:|---:|---:|
| v0.240.0 | client, pipelines, panneaux, dispatch | 291 (102) | 87 | 11 | 185 / 41 |
| v0.240.1 | outillage | 86 (24) | 59 | 21 | 22 / 3 |
| v0.240.2 | (docs) | 5 (1) | 0 | 0 | 6 / 2 |
| v0.241.0 | client, pipelines, dispatch, serveur | 308 (103) | 71 | 8 | 248 / 52 |
| v0.242.0 | dispatch, client, pipelines | 292 (102) | 98 | 12 | 174 / 64 |
| v0.243.0 | client, pipelines, outillage | 292 (102) | 137 | 26 | 206 / 57 |
| v0.244.0 | serveur, pipelines, outillage | 296 (103) | 112 | 22 | 242 / 57 |
| v0.244.1 | outillage | 6 (1) | 0 | 0 | 242 / 60 |
| v0.244.2 | pipelines, dispatch, outillage | 288 (102) | 86 | 10 | 243 / 59 |
| v0.244.3 | client | 137 (36) | 118 | 35 | 246 / 56 |
| v0.244.4 | pipelines, outillage | 86 (24) | 34 | 8 | 17 / 2 |
| v0.245.0 | client, outillage, pipelines, dispatch, serveur | 308 (103) | 49 | 6 | 231 / 56 |
| v0.245.1 | pipelines | 279 (102) | 160 | 29 | 136 / 38 |
| v0.246.0 | client, outillage, pipelines, dispatch, routage | 309 (103) | 61 | 5 | 239 / 54 |
| v0.246.1 | outillage, pipelines | 284 (102) | 143 | 26 | 150 / 34 |
| v0.247.0 | serveur | 177 (47) | 129 | 41 | 99 / 29 |
| v0.247.2 | outillage | 86 (24) | 59 | 21 | 12 / 17 |
| v0.247.3 | pipelines, outillage (tests seuls) | 7 (1) | 0 | 0 | 7 / 2 |
| v0.247.4 | outillage | 86 (24) | 59 | 21 | 43 / 15 |
| v0.247.5 | dispatch, pipelines | 288 (102) | 108 | 12 | — |
| **Total** | | **3 911 (1 310 min)** | **1 570 (40 %)** | **316 (24 %)** | **2 748 / 698 min** |

Ce qu'il faut en retenir :

- **Demandes multi-modules : 12 / 20 (60 %)** ; 8 / 20 touchent 3 modules ou plus.
  Une seule livraison sur 20 n'a touché aucun code ; 7 n'ont touché qu'un module.
  Les nouvelles fonctionnalités sont presque toutes multi-modules (6 sur 7 : client
  + dispatch ou pipelines + serveur) ; les corrections sont plus souvent mono-module.
- Fréquence par module : `pipelines` 13, `outillage` 12, `client` 7, `dispatch` 7,
  `serveur` 4, `routage` 1, `panneaux` 1. Le module le plus touché est aussi le
  plus lourd (73 min sur 103 de suites).
- **Tests évités : 40 % des suites, mais seulement 24 % du temps** — les suites
  évitées sont surtout les petites suites des autres modules ; les lourdes (moteur)
  tournent dès que `pipelines` est touché, c'est-à-dire 13 fois sur 20. Sur les
  vérifications réelles (37 min en moyenne), cela représente de l'ordre de
  **~9 min par livraison**, en majorant.
- Ces 24 % sont un **plafond** : les suites « évitées » sont précisément celles qui
  détectent une casse entre modules. On ne peut les retirer qu'en les remplaçant
  par des tests de contrat — ou en ne les retirant que lorsque le changement ne
  touche aucun fichier exposé du module (voir étape 2).
- Les étages HTTP (98 contrôles) et navigateur (123) tournent sur 13 des 19
  vérifications réelles ; ils dépendent de `serveur`/`client` et ne baissent pas
  avec un découpage en modules.

---

## 3. Ce qu'il faut changer, par étapes

Le coût est estimé en livraisons ordinaires (une livraison ≈ un tour de
développement + sa vérification ciblée, 30 à 60 min de vérification).

| Étape | Contenu | Coût | Gain seul |
|---|---|---|---|
| **0. Modules déclarés** | Une entrée `modules` (id, fichiers, suites, **fichiers exposés**, consommateurs) à côté des périmètres ; une suite `module-boundaries` rouge si un module importe un fichier non exposé d'un autre ; les violations actuelles en liste d'attente qui ne peut que décroître. Registre des suites découpé par module (fin du bruit `outillage`). | 1–2 livraisons | rend les frontières visibles |
| **1. Désenchevêtrer** | Extraire `processus` de `pipelines` ; casser `dispatch ⇄ pipelines` et `dispatch ⇄ routage` (déplacer `lanes`, `claude-limit`, `language`, `queue-requeue` du bon côté). Déplacements de fichiers et d'imports, sans changement de comportement. | 3–4 livraisons | le moteur n'est plus le nœud de tout |
| **2. Contrats et sélection par module** | Une suite de contrat par arête fournisseur → consommateur (les 7 premières arêtes du tableau §1). Nouvelle règle de sélection : un changement qui ne touche **que des fichiers internes** d'un module lance les suites du module + ses contrats ; un fichier **exposé** modifié garde la règle actuelle (module + consommateurs). | 3–4 livraisons | jusqu'à ~24 % du temps de vérification, sans perte de couverture |
| **3. Sous-musiciens** | `dispatch --module <id>` : un couloir (worktree existant de `lanes.mjs`) lié à un module ; session propre `logs/<p>.<module>.session` ; règle injectée « tu n'écris que dans les fichiers du module » ; contrôle à l'intégration (diff hors module ⇒ rendu à l'intégrateur, jamais fusionné) ; tests ciblés restreints au module + contrats. Le musicien du projet devient intégrateur : il découpe une demande multi-modules en tâches de module (mécanique d'essaim existante), intègre, lance la ciblée inter-modules. Version et CHANGELOG : fragments `changelog.d/` des couloirs, inchangés. UI : sous-musiciens affichés sous leur projet (carte, file, journal), ligne de parité Android. | 5–8 livraisons | parallélisme borné par la machine et la fenêtre Claude |
| **4. Android rattaché** | Entrée `parent` + `module: "android"` dans la fiche de `orchestrateur-android` ; affichage sous l'orchestrateur ; tout changement de `docs/android-api-contract.json` côté serveur crée la tâche jumelle côté app (le contrat est déjà testé des deux côtés par `_test_android_contract.mjs` et sa copie dans l'app). Pas de couloir : dépôt séparé, déjà un musicien. | 1–2 livraisons | regroupement visuel, routage du contrat |

Total : **13 à 20 livraisons**, dont l'étape 3 représente à elle seule le tiers à
la moitié. Les étapes 0, 1, 2 et 4 sont indépendantes de la décision sur l'étape 3.

Limites qui s'appliquent à l'étape 3 : une seule vérification lourde à la fois
par projet (déjà imposée par `verify-job`), donc N sous-musiciens qui codent en
parallèle **attendent ensuite en file** pour leurs tests — et le module le plus
lourd (moteur) est celui qui est touché 13 fois sur 20. Le parallélisme utile est
donc de 2, pas de N, ce que les couloirs (`maxParallel`, défaut 2) offrent déjà.

---

## 4. Risques et recommandation

Risques :

- **Coût d'intégration** : 60 % des demandes sont multi-modules ; chacune devient
  2 à 5 tâches + une intégration, donc plus de tours, plus de fenêtre Claude
  consommée et plus de conflits de fusion (les couloirs en produisent déjà).
- **Perte de couverture** si l'on retire les suites des consommateurs sans contrats
  (les 24 % de gain sont exactement ces suites-là).
- **Invariants transverses** : les « passages obligatoires » de `CLAUDE.md` (git,
  processus, verrous de dossier, journaux) traversent tous les modules ; un
  sous-musicien qui ne voit que son module les respecte moins bien.
- **Charge machine** : plus de sous-musiciens actifs = plus de vérifications en
  file ; aucune ne peut tourner en parallèle d'une autre lourde.
- **Généralisation à la flotte** : les autres projets sont bien plus petits ;
  au-dessous de quelques milliers de lignes, le coût des contrats dépasse le gain.

Recommandation : **faire autrement** — faire les étapes 0, 1, 2 et 4 (frontières
déclarées, moteur désenchevêtré, sélection « changement interne ⇒ tests du module
et contrats », Android rattaché), qui rapportent l'essentiel du gain de tests sans
nouveau type d'agent ; ne pas créer de sous-musiciens à session propre (étape 3)
tant que la part des livraisons mono-module ne dépasse pas ~60 % (35 % aujourd'hui),
le parallélisme étant déjà fourni par les couloirs.

**Conclusion : le monolithe modulaire oui, les sous-musiciens pas encore — les
frontières et les contrats d'abord, parce que 60 % des demandes traversent
plusieurs modules et que le module le plus lourd est aussi le plus touché.**
