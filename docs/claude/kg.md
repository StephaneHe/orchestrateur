# Knowledge graph (Memory tab)

Page of the orchestrator's development notes, split out of `CLAUDE.md` (2026-11-26). Read it when touching kg.mjs, the Memory tab or its switches. `CLAUDE.md` keeps the rules that apply to every turn and the index of these pages.

The sections below were moved verbatim from `CLAUDE.md`, in their original language and order; each heading keeps the version that introduced it.

## Graphe de connaissances, phase 0 b : l'index par le programme (0.124.0)

Décisions de l'utilisateur du 2026-10-20 (« tout comme recommandé ») :
`docs/KG-SYNTHESE.md` §6. Une phase qui s'en écarte demande une nouvelle
décision.

- **`scripts/kg.mjs`, seul écrivain**, seulement sous `logs/kg/` (hors git) :
  `derived.json` (couche dérivée, jetable), `build.json` (empreintes des
  sources, faits rejetés), `contradictions.md`. **Aucun model, aucune
  injection** dans un tour à cette phase : ni `dispatch.mjs`, ni `server.js`, ni
  le moteur n'importent ce module (vérifié).
- **Sources** : config.json, model-routing.json (`--state <racine>` pour lire
  celles de la prod, en lecture seule), mémoires et CLAUDE.md du chef (dossier
  `~/.claude/projects/<chemin>/memory`, `ORCH_KG_CLAUDE_HOME`), table des ports,
  sections « Décisions de l'utilisateur » des `docs/*-SYNTHESE.md`, registre
  des exigences, CHANGELOG, TODO, 50 commits, `logs/runs/*/run.json`
  (`--runs`), couverture des suites, ports à l'écoute (`netstat`). Jamais :
  `.env`, `secrets/`, `.token`, `logs/<p>.jsonl` (`forbiddenSource`).
- **Schéma fermé** (`NODE_TYPES`, `PREDICATES`) ; **provenance vérifiée**
  (`validateFact` : citation ≤ 200 caractères retrouvée, ligne recalculée,
  pointeur JSON, commit connu) ; secrets masqués avant écriture.
- **Affirmations reconnues dans la prose** : liste fermée `CLAIM_PATTERNS`
  (model par défaut, politique de routage, nombre de projets, Routage du chef,
  « tourne en Windows natif ») ; le texte barré et les « citations » ne
  comptent pas ; une ligne datée remplace une ligne non datée ou plus ancienne
  de la même source. Liens `[[…]]` des mémoires : `supersedes`
  (« supersede », « remplacé par », « caduc »), `exception_to`, `cites`.
- **Contradictions** : prédicats fonctionnels ; autorité `live` (état vivant)
  > `user` (décisions écrites) > `document` ; contredit par plus haut = « à
  revoir », même autorité et valeurs différentes = conflit (montré, jamais
  tranché) ; ligne de MEMORY.md d'une mémoire remplacée qui ne le dit pas ;
  port déclaré muet ou déclaration de plus de 60 jours. Un port tenu par un
  portproxy « écoute » même si le service derrière est mort.
- **Requêtes** (< 100 ms, `QUERY_BUDGET_MS`) : `node scripts/kg.mjs fiche <p> |
  regles [--projet p] | impact <fichier> | explique <id> | historique <case> |
  contradictions | perimes | port-libre [--from n]` (`--json`). `impact` refait
  les règles de `selectTargets` sur une couverture précalculée.
- **Interrupteur** : `node scripts/pipeline-enforce.mjs kg off|shadow|assist`
  (bloc `kg` de model-routing.json, relu à chaque appel ; `off --all` le
  coupe). Absent = off : construction et requêtes refusées (code 2, `--force`
  pour un essai), rien d'écrit. En 0 b, shadow et assist ne font que permettre
  construction et requêtes.
- **Corpus** `tests/kg-corpus/` (anonymisé ; exécutions dans
  `before/runs-fixture.json`, rangées par `fixture.mjs` dans une copie : un
  `run.json` versionné serait « couvert » par toute suite qui nomme ce fichier).
- Recettes : `_test_kg_core.mjs`, `_test_kg_replay.mjs`, `_test_kg_queries.mjs`
  (périmètre `kg`). Pas de redémarrage (aucune route).

## Graphe de connaissances, phase 1 : faits curés et onglet Mémoire (0.131.0)

Décision « vas y » (2026-10-22) ; `docs/KG-SYNTHESE.md` §4 phase 1, §6 décisions
8, 9, 15, état livré §7. Toujours **aucune injection** dans un tour.

- **Interrupteurs** (bloc `kg` de model-routing.json, relus à chaque appel,
  effectifs seulement si `kg.mode` ≠ off, coupés par défaut) : `kg.build`
  (reconstruction automatique), `kg.extract` (extraction par model et paires),
  `kg.ui` (onglet, bandeau, routes). `node scripts/pipeline-enforce.mjs kg
  <build|extract|ui> on|off` ; `kg off` et `off --all` retirent tout le bloc.
- **Couche des faits** `logs/kg/facts.jsonl` : ajout seul, `kg.mjs` seul
  écrivain, sous verrou (`withFactsLock`) ; ajouts, verrou et suppressions par
  `appendLines` / `withExclusiveLock` / `removeFile` d'`atomic-file.mjs`,
  **toujours sur un chemin `kgPath`** (logs/kg ou logs/kg/backup ; vérifié par
  `_test_kg_facts.mjs`). Décisions (`decide`) : idempotentes par `commandId`,
  révision attendue (409), posées sur l'index dérivé au chargement (`overlay`),
  jamais écrasées par une reconstruction. **Ne jamais éditer ce fichier à la
  main.** `review.jsonl` (entrées et sorties de la file), `backup/` (copie
  quotidienne, 30 jours), `extract.json` (sources lues, appels du jour, rejets).
- **Extraction** (`kg.mjs extract`, case `kg.extraire`, défaut
  `claude-sonnet-5-5`, Claude seulement) : identifiants fournis par le code
  (`candidateIds`), prédicats `MODEL_PREDICATES` (liens seulement), citation
  retrouvée (`checkProposal`), secrets masqués avant le model ; fait toujours
  `proposed` ; source inchangée jamais relue ; appel en échec = lot suspendu ;
  30 appels par jour (`DAILY_CALLS`). **Coupure automatique** (`CUTOFF`) : plus
  d'un faux parmi les 30 derniers faits de model jugés ⇒ `kg.extract` coupé
  d'office (`kg.cutoff.why`).
- **Paires suspectes** (`kg.mjs pairs`, case `kg.juger`, `suspectPairs`) : le
  code choisit, le model juge, l'utilisateur confirme puis « celle-ci vaut ».
- **Jamais de doublon proposé** (0.162.0, remarque « il est facile d'y avoir
  beaucoup de duplicats dans les propositions de la memoire. Ex: Lnage de
  discussion = francais ») : `scripts/kg-dedup.mjs` (`proposalDuplicate`), sur
  les identifiants, jamais sur des mots. L'extraction n'écrit pas une relation
  déjà connue (en attente, validée, observée ou refusée, quelle que soit la
  citation), un « s'applique à » de projet couvert par la même règle **validée**
  pour la flotte, ni une règle de `SETTING_RULES` (langue de discussion : déjà
  appliquée par le réglage) ; trace `extract.json → duplicates`. Doublons déjà
  en attente : `kg.mjs dedup [--dry-run]` et le balayage, événement `dedup`
  (jamais une décision de l'utilisateur, jamais compté pour la coupure), la
  plus ancienne de chaque relation reste. Recette : `_test_kg_dedup.mjs`.
- **`injectable(f)`** : seuls `observed` / `validated` non périmés peuvent être
  énoncés ; **un fait `proposed` ne l'est jamais** (règle à garder pour
  l'injection de la phase 2).
- **Serveur** : `GET /api/kg/status|review|rules|stats|source`, `POST
  /api/kg/decision` (`sameOriginOnly`). Le serveur **ne charge jamais
  `kg.mjs`** (`kgCli` le lance en sous-processus ; `_test_kg_core` /
  `_test_kg_facts` vérifient qu'aucun module des tours ni `server.js` ne
  l'importe). `kg.ui` coupé ⇒ 404 `disabled`. Balayage toutes les 5 min
  (`kg.mjs sweep`, `ORCH_KG_SWEEP_MS`). `ui.kgMemory` dans `uiFlags()`.
  Redémarrage nécessaire (routes, balayage).
- **Client** `public/kg-panel.js` + `kg-panel.css` : onglet « 🧠 Mémoire »
  (touche `k`), créé à chaud quand `ui.kgMemory` passe à vrai ; Revue (quatre
  questions, Valider / Corriger / Périmer / Rejeter, Ouvrir la source — fenêtre
  `#kg-source-overlay`, Échap en capture —, Corriger la source =
  `App.prepareChefMessage(…, {kg: true})`), Règles en vigueur, Statistiques ;
  bandeau `#kg-band` dans `.nd-body`. App Android 1.1.0 : écran Mémoire.
- Page Models : pipeline `kg` (cases `kg.extraire`, `kg.juger`), exclu du
  classement (`NOT_ROUTED` de `pipeline-classify.mjs`).
- Faux claude : `[KG_EXTRACT]` / `[KG_PAIR]`, `FAKE_CLAUDE_KG(_MAP|_FILE|_FAIL|_LOG)`.
- Recettes : `_test_kg_facts.mjs` (périmètre `kg`), HTTP `kg-review`,
  navigateur `kg-tab` et `kg-tab-mobile` (`tests/kg-fixture.mjs`).
