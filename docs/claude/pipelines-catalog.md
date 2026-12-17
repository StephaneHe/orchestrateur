# Pipeline catalogue: other pipelines, media, video montage, meeting, exploitation, design, interface, translation, research

Page of the orchestrator's development notes, split out of `CLAUDE.md` (2026-11-26). Read it when adding or changing a catalogue pipeline or its checks. `CLAUDE.md` keeps the rules that apply to every turn and the index of these pages.

The sections below were moved verbatim from `CLAUDE.md`, in their original language and order; each heading keeps the version that introduced it.

## Pipelines obligatoires — phase 6, lot A : autres pipelines (0.53.0)

- **Catalogue** : `scripts/pipeline-catalog.mjs`, données pures.
  - Pipelines : incident, recherche, audit, maintenance, nouveau, donnees,
    redaction.
  - Chaque étape porte : `id`, `chain` (cases), `artefact`, `kind`
    (`judge|action|deliver`), `role` (consigne), `checks` (critères), et
    éventuellement `crit` (réutilise `rouge|vert|livrer` du Développement),
    `loop`, `prerun: 'scans'`, `independent` et `ifChanged`.
- **Moteur** :
  - `checkCatalogCriteria` (sections, sources, chemins, JSON, lecture
    seule, `headUnchanged`, `nothing`, `onlyGlobs`, `protectTests`,
    `suiteTwice`, `requireFiles`, `reloadConfig`) ;
  - `catalogStepPrompt`, qui annonce les critères en lignes `ATTENDU_*`,
    `MODIFIER=`, `MARQUEUR_RIEN=` ;
  - `runScanners` ;
  - le second avis : fichiers `independent` retirés pendant le tour ;
  - la boucle bornée par le budget des tours de revue ;
  - la livraison `ifChanged` sautée quand rien n'a changé ;
  - le résultat final via `catalogResult`.
  - `ENGINE_PIPELINES` = discussion, dev + catalogue.
- **Ajouter un pipeline** : une entrée dans le catalogue, puis une section
  dans `_test_pipeline_catalog.mjs`. Le faux claude joue toute étape du
  catalogue à partir des lignes `ATTENDU_*` (`FAKE_PIPE_NOTHING`,
  `FAKE_PIPE_REMAINING`, `FAKE_PIPE_SEEN_LOG`, `FAKE_PIPE_BAD`).
- **Classement par model, tout fournisseur** (`callerFor` de
  `pipeline-classify.mjs`) :
  - claude et codex en CLI (`oneShotCodex`, doublure
    `tests/fake_codex/fake_codex.mjs`) ;
  - OpenRouter et NVIDIA en API chat (`chatCompletion` de `language.mjs`,
    clé du `.env` de l'orchestrateur).
- **Mise en service** : `node scripts/pipeline-enforce.mjs pipelines all`
  (ou une liste qui contient `discussion`).
- Recettes : `_test_pipeline_catalog.mjs`, HTTP `pipeline-catalog`.

## Pipelines obligatoires — phase 6, lot C : Images, Vidéo, Audio (0.55.0)

- Définitions : `scripts/pipeline-catalog-media.mjs` (`MEDIA_PIPELINES`),
  fusionnées dans le catalogue.
- Contrôles : `scripts/media-check.mjs` (`checkMediaFiles`, `listedFiles`,
  `imageSize`, `findFfprobe`, `wordErrorRate`).
  - `ORCH_FFPROBE=<chemin>|none` force la découverte de ffprobe (les tests
    mettent `none`).
- **Critère `media: {kind, min, optionalWith}`** : les fichiers de la section
  « ## Fichiers » de l'artefact sont vérifiés. Ils peuvent se trouver dans le
  projet ou dans le dossier d'exécution. Une étape média réussie n'exige donc
  pas de modifier le projet.
  - `mediaByVariant` change le type attendu.
  - `wer: true` mesure la transcription contre `reference.txt` ou
    `cfg.werReference` (maximum `cfg.werMax`, 0,35 par défaut).
- **Variantes** (`variants: {nom: description}`) : depuis 0.66.0, le model de
  la case `routage.classifier` choisit la variante par le sens de la demande
  (`chooseOption`), mémorisée dans `state.variants`. Un échec met l'exécution
  en pause (`classifier`) ; « continuer » réessaie. La case
  `pipeline.étape.variante` passe en tête de `chain`.
- **Outil local** : `localToolFor(assignments, chain)` repère une case
  `provider: 'local'`. L'étape reçoit `OUTIL_LOCAL=`.
- La vérification reçoit `ctx.lastMedia`. Les fichiers produits sont listés
  dans le résultat final (`state.media`).
- Fake claude : `MEDIA=` produit un vrai petit fichier (PNG, WAV, texte,
  en-tête MP4) ; `FAKE_PIPE_TRANSCRIPT`.
- Recettes : `_test_pipeline_media.mjs`, HTTP `pipeline-media`.

## Pipeline « video » affiché « Montage vidéo » (2026-11-30)

Demande utilisateur (2026-11-26) : « Alors il faut peut-être renommer le pipline video en
quelque chose de plus explicite. » Seul le libellé change : « Montage vidéo » (catalogue,
onglet Models, frise, page Activité, app Android), variante « Montage vidéo — d’après une
référence ». L'identifiant reste `video` : préfixes `/video`, `/vidéo`, `/montage`, cases
`video.<étape>` de la page Models, `run.json` des exécutions passées, catégorie « Vidéo » des
recommandations de models (un domaine, pas le pipeline). Recette :
`_test_video_pipeline_name.mjs`.

## Vidéo : montage d'après une référence (0.172.0)

Accord utilisateur (2026-11-09) : « 7. oui » à « Variante du pipeline Vidéo : votre
accord pour la créer, avec un plan de montage puis une relecture validés par vous ».

- Mode `montage` du pipeline `video` (`scripts/video-montage.mjs`) : `/montage`,
  `--mode montage`, ou le model de classement (`MEDIA_MODES`, règle de sens). Plan :
  `reference → style → rushes → plan → valider-plan → monter-plan → controler →
  relecture → livrer`. Les autres modes gardent le plan de 0.55.0.
- Critères par le code (`checks.montage`) : référence et rushes ouverts, chaque rush
  trié une fois, plan sur des rushes gardés, vidéo montée NOUVELLE et durée à 15 %
  (2 s au moins) du plan si ffprobe la mesure. `controler` = étape **outil** (ffprobe
  lancé par le programme, `controle.json`).
- **Points d'arrêt de l'utilisateur** (`valider-plan`, `relecture`, étapes de code
  `montageGate`) : pauses `montage_plan` / `montage_relecture`, menu « valider … » /
  « corriger … » + remarques / « abandonner » ; « corriger » renvoie au plan ou au
  montage (`POINTS[*].redo`), compté, 3 au plus (`montage.maxRelectures` de
  `.orchestrateur/pipeline.json`, 1 à 5), puis « prolonger ». Dans `USER_ONLY_PAUSES` :
  jamais de réponse automatique ; jamais une pause de processus (chef).
- Page Models : `tool: true` = case qui s'affiche « Outil » (outils seulement) ;
  `user: true` = point d'arrêt « vous », sans case (`slotsOf` l'ignore).
- **Environnement du projet** (`scripts/project-env.mjs`) : un `.venv` / `venv` du
  projet passe en tête du PATH des tours d'étape et des commandes du moteur
  (`VIRTUAL_ENV`, `ENV_PROJET=` dans la consigne) ; le catalogue des outils locaux le
  fouille aussi (outil « installé (environnement du projet X) »). Redémarrage
  nécessaire pour ce dernier point seulement.
- Recette : `_test_video_montage.mjs`.

## Pipeline « Compte rendu de réunion » (0.110.0)

Demande utilisateur (2026-10-16) : « Il faut un nouveau pipeline, plus adapté
aux demandes de gestion de compte rendu de réunions » (une demande de
rangement des fichiers d'une réunion était partie en Maintenance).

- `reunion` dans `pipeline-catalog.mjs` : Inventorier (`inventaire.json`) →
  Lister ce qui sera supprimé (`suppression.json`, `askUser: 'doutes'`) →
  Enregistrer la version définitive (`definitif.json`) → Supprimer (étape de
  **code** `reunion-supprimer`) → Regrouper, nommer, indexer
  (`rangement.json`) → Vérifier (code `reunion-verifier`, `verification.md`,
  le résultat final) → Livrer (`crit: 'livrer'` : version, CHANGELOG, commit
  local, jamais de push).
- **Critères** : `scripts/meeting-check.mjs` (`checks.meeting`), appelés par
  `meetingCheck` / `meetingContext` du moteur : fichiers inventoriés existants,
  chaque fichier dans UNE seule liste, seuls `brouillon` / `doublon`
  supprimables, texte définitif = passage de `demande.md` (espaces, guillemets
  et apostrophes normalisés seulement), éléments gardés dans le dossier et
  cités par un index qui contient le nom de la réunion, rien d'autre ne change.
- **Suppression par le code seulement**, depuis la liste explicite, revalidée ;
  chaque fichier est d'abord copié dans `logs/runs/<run>/corbeille/`.
- **Doutes** : une liste avec `doutes` met l'exécution en pause `doutes`
  AVANT toute suppression (`pauseForDoubts`). « continuer » garde les fichiers
  en doute ; « tout supprimer » (`dispatch.mjs`, seulement si `pausedLimit ===
  'doutes'`) les supprime aussi (`state.deleteDoubts`).
- Sélection : préfixes `/reunion`, `/réunion`, `/compte-rendu` ; option
  « Réunion » du sélecteur (dashboard, app Android 0.12.0) ; sept cases
  `reunion.*` sur la page Models. Classement par le sens : description du
  pipeline, Maintenance limitée au code, règle `MEETING_RULE` de
  `pipeline-classify.mjs` (jamais de mots-clés).
- **Mise en service** : `enforcement.pipelines` est une liste explicite ;
  ajouter `reunion` par `node scripts/pipeline-enforce.mjs pipelines all`.
- Au passage : un artefact réduit au marqueur « rien à faire »
  (`RIEN_A_NETTOYER`…) n'est plus refusé comme vide (minimum de 20 caractères).
- Faux claude : `REUNION=definitif|rangement` (`FAKE_PIPE_JSON`,
  `FAKE_REUNION_TEXT`), `FAKE_PIPE_MARKER_ONLY=1`.
- Recette : `_test_reunion_pipeline.mjs`.
- **Lien interne vers la Rédaction** (0.111.0, demande « Fais un lien entre le
  pipline Réunion vers le pipline Rédaction. Il peut être optionel, un routage
  interne en fonction du besoin ») : avant toute étape, le model de
  `routage.classifier` choisit par le sens (`chooseOption`, `catalog.route`)
  `rangement` (plan de 0.110.0, défaut de `planSteps`), `redaction` (Rédiger,
  Relire, Mettre en forme, `livrer-texte` sans version : cases et critères de
  la Rédaction, `fromPipeline: 'redaction'`) ou `les-deux` (rangement puis
  rédaction, une livraison `livrer`). `state.route`, `state.mode` et
  `state.plan` suivent le choix ; `final` dépend du mode. Échec ⇒ pause
  `classifier` avant toute étape. Trace `system/pipeline_route`. Page Models :
  deux renvois (`ref`), aucune case de plus. Faux claude : `FAKE_CLAUDE_CHOICE`.
  Recette : `_test_reunion_redaction_route.mjs`.

## Voie légère « Exploitation » (0.141.0)

Demande (2026-10-23) : « Je ferai passer ce genre de petites tâches
d'exploitation par une voie plus légère => fais ca » (déclarer un service puis
le redémarrer était parti en Développement complet, ~45 min ; tailscale serve et
un redémarrage refusés par Opérations).

- Pipeline **`exploitation`** (`scripts/exploitation.mjs`, catalogue, onglet
  « Exploitation » de la page Models, case `exploitation.executer`) : UN tour de
  model sans TDD, puis « Livrer » par le programme (`exploitation-livrer`).
  Check-list vérifiée par le code (`checkExploitation` du moteur) : sections
  `## État avant`, `## Action`, `## Vérification` (« - Preuve : `<commande ou
  URL>` — Constaté : … », commande lancée DANS le tour, URL vue dans le tour,
  jamais un code retour seul), `## Retour arrière`, `## Compte rendu`, et
  `## CHANGELOG` si des fichiers du dépôt ont changé. Fichiers changés ⇒
  version patch, entrée du CHANGELOG, mentions de version, un commit (hooks,
  jamais de push) ; sinon aucun commit.
- **Bascule en Développement** : `BASCULE_DEV: …` du model, fichier de code, de
  test, de script ou de type inconnu modifié (doc, config, versions, CHANGELOG
  ne comptent pas), ou suite rouge ⇒ modifications annulées (git), même demande
  relancée `--pipeline dev --queue-if-busy` (rappel et source gardés,
  `ORCH_BASCULE_RECORD` en test), `system/pipeline_exploitation_bascule`.
- **Garde-fous** (commandes du tour, `irreversibleCommands`) : `--force` refusé
  aussitôt ; push, suppression, publication, envoi sans les mots exacts de
  l'utilisateur (`## Autorisation`, citation vérifiée par `userSaid`) refusés
  aussitôt ; `AUTORISATION_REQUISE: …` ⇒ pause `autoriser` (utilisateur seul,
  jamais la réponse automatique), l'étape refaite avec l'autorisation.
- **Classement** par le sens (`EXPLOITATION_RULE`), préfixe `/exploitation`,
  `--pipeline exploitation`. Classée ainsi, la voie est en service sur tout
  projet en service sans figurer dans `enforcement.pipelines`
  (`pipelineServed`).
- **Interrupteur** `exploitation` (`pipeline-tuning.mjs`, coupé par défaut,
  figé dans `run.json.tuning`) : coupé = 0.140.0 exact (non proposée, préfixe
  ignoré, `--pipeline exploitation` refusé 64). Mise en service par le chef :
  `node scripts/pipeline-enforce.mjs tuning exploitation on [<projet>]`, relu à
  chaque dispatch, sans redémarrage.
- Recette : `_test_exploitation.mjs` (3 cas réels rejoués, bascules,
  garde-fous, interrupteur).

## Pipeline « Design » : regarder l'écran rendu (0.146.0)

Accord utilisateur (2026-10-24) : « ok » à la proposition du chef, après
« l'ui de [projet] est vraiment moche. quel model la fait » et « faut-il un
pipeline dédié ? » (le Développement vérifie que le code marche, personne ne
regarde jamais l'écran rendu).

- **Pipeline `design`** (`scripts/design.mjs`, catalogue, onglet « Design » de la
  page Models) : Capturer (programme) → Critiquer (case `design.critiquer`,
  vision) → tant qu'il reste un P1/P2 : Corriger (`design.corriger`) → Capturer
  → Critiquer → Second avis (`design.second-avis`, vision, autre famille) →
  Vérifier (programme) → Livrer. « Corriger » n'entre au plan que par la boucle.
- **Captures réelles** (mobile 390×844, bureau 1280×800, Edge/Chrome headless
  par `playwright-core`) dans le dossier d'artefacts de l'exécution (exclu de
  git), puis avant/après copiées dans `logs/runs/<run>/captures/`. Déclaration :
  `.orchestrateur/pipeline.json` → `design` : `capture` (commande du projet qui
  écrit ses PNG dans `{out}`), ou `start` (`command`, `url` avec `{port}`) +
  `screens` (`[{id, path, actions}]`, actions en liste fermée), `maxRounds`
  (3 à 5, défaut 4), `charte`, `viewports`, `schemes`, `timeoutSec` ; sans
  déclaration, l'`index.html` statique du projet. Les fichiers écrits par
  l'application pendant la capture sont remis. Capture impossible ⇒ pause
  `operation` qui dit quoi déclarer.
- **Le model voit les captures** : jointes en images au message de l'étape
  (enveloppe stdin de `dispatch.mjs` : blocs image pour Claude, `--image` pour
  codex), 20 au plus et 2000 px, mobile et bureau en alternance ; les autres à
  ouvrir avec Read, vérifié dans le journal de chaque essai de l'étape. Étape
  servie par codex (pas d'outil Read) : toutes les captures jointes (0.146.1).
- **Critères par le code** : chaque capture critiquée, gravité P1/P2/P3, critère
  d'arrêt du critique, `arret` cohérent ; la liste P1/P2 de la boucle est
  calculée par le code. Correction : affichage seulement, tests protégés et
  suite verte, charte du projet, toute ressource externe NOUVELLE déclarée dans
  « ## Ressources externes ». Les problèmes d'une critique sont la liste de
  travail du tour suivant (pas de `pipeline_defect` à chaque tour) ; à la borne,
  pause `review` (pause de processus).
- **Interrupteur** `design` (`pipeline-tuning.mjs`, coupé par défaut, figé dans
  `run.json.tuning`) : coupé = 0.145.0 exact (non proposé, préfixe `/design`
  ignoré, `--pipeline design` refusé 64). Allumé : en service sur tout projet
  en service (`pipelineServed`). Mise en service par le chef : `node
  scripts/pipeline-enforce.mjs tuning design on [<projet>]`, relu à chaque
  dispatch, sans redémarrage.
- Recette : `_test_design.mjs` (capture réelle headless, commande de capture
  d'un projet, cas rejoué, anti-boucle, second avis, garde-fous, interrupteur).

## Pipeline « Interface » : maquette validée, réalisation par parcours, revue visuelle (0.180.0)

Demande utilisateur (2026-11-14), accord verbatim « ok go » : « donc un pipeline UI
qui peut-être utilisé dans développement ? pour ne pas dupliquer ? » (une interface
professionnelle demandée au Développement avait tourné trois fois sans rien livrer :
morceaux d'écran refusés un par un à la relecture, aucun écran conçu avant le code,
relecture qui ne voit pas le rendu).

- **Une seule définition** (`scripts/interface.mjs`, catalogue `interface`), deux
  usages :
  - **seul** (`/interface`, `--pipeline interface`), refonte pure : Capturer
    (programme) → Maquetter (une page HTML statique par écran ET par état, dans
    `maquette/` du dossier d'artefacts : rien ne change dans le projet) → Capturer la
    maquette (programme, téléphone et ordinateur) → Valider la maquette (vous) →
    Réaliser, UN tour par parcours (`planifier` insère `realiser` × parcours) →
    Capturer → Revue visuelle (boucle Corriger → Capturer → Revue, bornée par
    `design.maxRounds`) → Vérifier (programme) → Livrer ;
  - **dans le Développement**, quand la fonctionnalité touche l'interface (champ
    `"interface": true` du classement, par le sens, ou `--interface`) :
    `Interface.wrapDevPlan` met ces MÊMES étapes autour de celles du Développement
    (maquette validée d'abord ; écrans après la boucle de tests, ou après 4b en léger ;
    revue visuelle avant Livrer ; `integrer-ecrans` = commit des écrans par le
    programme quand les items sont livrés un à un). Les étapes empruntées viennent du
    catalogue (`SHARED_STEPS`, `devDefs` du moteur) : mêmes cases, mêmes prompts
    d'emplacement. **Ne jamais copier une étape d'interface dans `devCatalog`.**
- **Critères par le code** : `checkMaquette` (pages présentes, autonomes, chaque
  écran dans UN parcours), `checkDecision`, réalisation (tests existants protégés,
  suite verte, ressources externes déclarées, `## Écrans réalisés`), revue (celle du
  Design, plus un **P1 ajouté par le programme** pour tout écran de la maquette sans
  capture réelle : `uncapturedScreens`).
- **Point d'arrêt** `interface_maquette` (`interfaceGate`, logique pure
  `gateDecision`) : « valider la maquette », « corriger la maquette » + remarques
  (compté, `interface.maxMaquettes` 1 à 5, défaut 3, puis « prolonger »), « décider
  à ma place ». **Délai** : `auto-answer.mjs` (`DELEGATED_PAUSES`) répond « décider à
  ma place » marqué « 🤖 auto » quand la règle existante est due (inactif > 15 min,
  5 min sans réponse), **sans appel à Opus** ; le moteur lance alors `decider-maquette`
  (case `interface.decider`, captures de la maquette jointes) et applique sa décision.
  Trace : `system/pipeline_interface_gate` (« décidé à votre place après N min sans
  réponse », model, raisons), frise du journal (`p.delegated`, `.jt-delegated`),
  notify au chef, compte rendu final. À la limite de corrections : jamais de réponse
  automatique (`decision-utilisateur`).
- **Interrupteur** `interface` (`pipeline-tuning.mjs`, coupé par défaut, figé dans
  `run.json.tuning`) : coupé = 0.179.1 exact. Mise en service par le chef : `node
  scripts/pipeline-enforce.mjs tuning interface on [<projet>]`, relu à chaque
  dispatch. Redémarrage nécessaire seulement pour la décision à l'échéance
  (`auto-answer.mjs` chargé par le serveur) et la frise (`turn-core.js`) ; le moteur
  et `dispatch.mjs` sont actifs tout de suite.
- Projet : mêmes déclarations que le Design (`.orchestrateur/pipeline.json` →
  `design.capture` ou `design.start` + `design.screens`). Test seulement :
  `ORCH_INTERFACE_MAQUETTE_CAPTURE`. Faux claude : `INTERFACE=maquette|decision|
  realisation`, `FAKE_INTERFACE_*`.
- L'app Android n'a pas d'option « Interface » dans son sélecteur (le préfixe
  suffit) ; les choix de la pause y sont des boutons, comme toute pause.
- Recette : `_test_interface.mjs`.

## Une Discussion qui prépare une action y mène (0.198.0)

Demande utilisateur (2026-11-23) : « Il semblerait que les discussions avec un musicien ne permettent
pas d'enchainer sur des actions / tâches quand il faut. Il faudra y remédier. » (réponses « oui et oui »,
« go pour la correction » classées seules, donc en Discussion, plan jamais exécuté).

- `scripts/discussion-followup.mjs` : une réponse directe de l'utilisateur (ou relayée, `[CHEF_ANSWER]`)
  sans `--pipeline` est classée AVEC la réponse de la dernière Discussion du projet (`followUpContext` :
  dernière exécution du projet, Discussion terminée, non suivie, moins de 7 jours ; réponse lue dans
  `run.json.answer`, sinon `reponse.md`). Le model dit par le sens si la réponse décide l'action préparée
  (`"suite": true`) et quel pipeline la porte ; **jamais de mots-clés**.
- Décidée : le pipeline choisi part avec `actionRequest` (décision verbatim, puis le plan) ; fil = la
  réponse telle que tapée ; `classification.suite` / `followUpOf` ; la Discussion reçoit `followUp`
  (jamais relancée). Sinon : Discussion, comme avant.
- **Le plan recopié n'est jamais un mot de l'utilisateur** : `userSaid` ne lit que `userPart(demande)`
  (avant `FOLLOWUP_MARK`). Ne pas retirer cette coupe.
- Consigne des étapes Répondre (`PROPOSE_ACTION_RULE`) : section « ## Action proposée » et « Je lance ? ».
- Redémarrage inutile (dispatch, moteur). Recette : `_test_discussion_followup.mjs`.

## Pipeline « Traduction » : contenu sans TDD, contrôlé par le code (0.193.0)

Demande utilisateur (2026-11-22) : « Il faut absoluement et urgement faire un pipeline adapté à une
traduction de texte. Ce n'est pas possible de perdre autant de temps. Fais le au plus vite » (un conte de
2 500 mots repris en Développement complet : 9 items TDD, plus de 2 h).

- Pipeline `traduction` (`scripts/translation.mjs`, catalogue, onglet « Traduction » de la page Models) :
  Traduire (case `traduction.traduire`, UN tour fait tout le travail de contenu) → Relire (case
  `traduction.relire`, autre session, lecture seule, `corrections` = ce qui doit encore changer) → tant
  que la liste n'est pas vide : Corriger (`traduction.corriger`, vide = model de Traduire) → Relire, au
  plus le budget de relecture (2), puis pause de processus → Livrer (programme). « Corriger » n'entre au
  plan que par la boucle ou par un échec de la livraison (`a-corriger.json` = liste de travail ; jamais
  un `pipeline_defect` par tour).
- **Critères par le code** (`checkTraduction`) : contenu seulement (`forbiddenFiles` : code, tests,
  scripts ; `contentGlobs` si déclarés), texte intègre (UTF-8, pas de U+FFFD, pas d'accent doublement
  encodé, JSON / JSONL valides), aucune paire alignée à moitié vide (`[src, cible]` ou
  `{source, target}`), glossaire déclaré par le tour (« ## Glossaire », « source → cible|alt ») appliqué,
  cible (« ## Cible ») valide et existante, contrôles déclarés du projet verts (champ JSON `failures` lu).
  Seuls les problèmes AJOUTÉS par le tour comptent. `HORS_TRADUCTION: …` (code nécessaire) : exécution
  close, changements annulés, découpage dit.
- **Livrer** (`traduction-livrer`) : `build`, contrôles, tests de la livraison UNE fois
  (`deliveryTests`, sinon `testCommand`), puis `deliverRelease` (patch, CHANGELOG du tour, un commit,
  jamais de push) ; échec = un tour de correction dans le même budget.
- Déclaration : `.orchestrateur/pipeline.json` → `traduction {target {pattern, exists}, checks, build,
  deliveryTests, contentGlobs, env}`, `{cible}` remplacé par la cible validée.
- **Interrupteur** `traduction` (`pipeline-tuning.mjs`, coupé par défaut, figé dans `run.json.tuning`) :
  classement par le sens (`TRADUCTION_RULE`), préfixes `/traduction`, `/traduire`, `--pipeline
  traduction` ; en service sur tout projet en service (`pipelineServed`). Coupé = 0.192.x exact
  (`/traduction` = Rédaction). Mise en service par le chef : `node scripts/pipeline-enforce.mjs tuning
  traduction on [<projet>]`, relu à chaque dispatch, sans redémarrage.
- Faux claude : `FAKE_PIPE_JSON[étape].rounds`. Recette : `_test_traduction.mjs`.

## Recherche : bases scientifiques et références vérifiées par le code (0.187.0)

Accord utilisateur (2026-11-19, « vas y ») : « commencer par Ai2 Asta [Semantic Scholar] … avec la
clé, s'il en faut une, stockée côté serveur », puis un essai comparatif avec GPT-5.6 Sol en second
chercheur.

- `scripts/sci-sources.mjs`, **seul module** qui appelle les bases : recherche OpenAlex + Semantic
  Scholar (API Asta ; le MCP Asta n'est pas utilisé : sa clé irait dans la config MCP des musiciens),
  vérification Crossref → OpenAlex → poignée doi.org (DOI), API arXiv, OpenAlex (PMID), recherche par
  titre + année. Un appel à la fois par hôte, espacement minimal, 429 / 5xx réessayés ; aucune donnée
  personnelle envoyée.
- **Clés** (`SEMANTIC_SCHOLAR_API_KEY`, section « 🔑 Clés API » de la page Models ;
  `OPENALEX_API_KEY` dans `.env`) : retirées de l'environnement du serveur ET de `dispatch.mjs` dès
  leur démarrage (aucun fils n'en hérite, appels courts compris) ; lues dans `.env` par nos modules
  seulement ; envoyées seulement à leur hôte. Facultatives (sans clé : débit partagé).
- Rechercher : pré-étape `prerun: 'bases'` — le **programme** interroge les bases avec les
  « ## Requêtes » du cadrage (sinon la question) → `bases.md` ; la commande
  `node scripts/sci-search.mjs "<requête>"` passe par `GET /api/sci/search` (clé côté serveur), sinon
  appel direct sans clé.
- `checks.references` (Recouper, Synthétiser, second chercheur) : vérifiées dans `runStep` (réseau)
  avant le critère ; introuvable ou incohérente (année, titre, premier auteur, comparaison prudente)
  ⇒ étape refusée avec la liste ; bases injoignables ⇒ « non vérifiable », dit, jamais bloquant.
  Le model reste chargé de la correspondance affirmation ↔ passage.
- Second chercheur : étape `rechercher-2`, case `recherche.rechercher-2` SEULE (vide = sautée,
  `secondResearcherSkip`, jamais le défaut du projet) ; `OPT_IN_SLOTS` de `model-reco.mjs` : jamais
  remplie par « appliquer aux étapes vides ».
- Tests : `ORCH_SCI_BASE_URL` (fausses bases locales) ; `ORCH_SCI_OFFLINE=1` (posé par le bac à
  sable et `suite-runner.mjs`) ou une racine de test = aucun appel réseau.
- Redémarrage nécessaire (route, section des clés) ; le moteur et `dispatch.mjs` sont actifs tout
  de suite.
- Recettes : `_test_sci_sources.mjs`, HTTP `sci-search`.

## A second opinion is never replaced (user rule 2026-12-17)

A step declaring `secondOpinionOf` (audit and design `second-avis`) is decided by `scripts/second-opinion.mjs`.
It is **skipped, never substituted**, and the run goes on (no pause) when: its case is empty and the project's
default model is of the first pass's family; its case names the same model as the first pass; its model is down
(turn failed, unavailable, infrastructure failure, launch back-off spent). The skip is a `skipped` step, a
`pipeline_second_opinion_skipped` event, a notice to the chef and a line of the final result. A different model of
the same family chosen on the Models page stays accepted. A new second-opinion step declares `secondOpinionOf`.
Test: `scripts/_test_second_opinion.mjs`.
With an empty case, when the step does run, its turn names the project's default model (`--model`), so no
failover (session limit, codex) can replace it.
