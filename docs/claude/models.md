# Models page: per-step models, dual model, slot prompts, suggestions

Page of the orchestrator's development notes, split out of `CLAUDE.md` (2026-11-26). Read it when touching model-routing, model-pipelines, the Models page, dual-run or slot prompts. `CLAUDE.md` keeps the rules that apply to every turn and the index of these pages.

The sections below were moved verbatim from `CLAUDE.md`, in their original language and order; each heading keeps the version that introduced it.

## Models par tâche (0.39.0)

Demande utilisateur : une interface accessible depuis l'orchestrateur, qui
représente clairement l'enchaînement des tâches, et où l'on assigne à chaque
tâche un model, dans un menu déroulant, parmi Anthropic, OpenAI, NVIDIA et
OpenRouter.

- Vue `#/models` (`public/models.js` + `models.css`). On l'ouvre par :
  - la pill « ⇄ Models » ;
  - le menu ⋮ ;
  - `g` puis `m`.
- **Structure depuis la 0.40.0** : 13 pipelines en onglets, définis dans
  **`scripts/model-pipelines.mjs`** (données pures).
  - Un pipeline a des étapes (`flow`), des boucles (`kind: 'loop'` avec
    `back`), des retours (`returns`) et des renvois (`ref`, sans menu).
  - Les étapes peuvent avoir des variantes et un besoin
    (`need: {llm, local}`).
  - Une **case** = `pipeline.étape` ou `pipeline.étape.variante`. Une
    variante vide hérite de l'étape, puis du défaut du projet.
  - Les exemples ne nomment **aucun projet privé**, car le dépôt est public :
    le test le vérifie contre le config.json local.
  - Ajouter un pipeline ou une étape : éditer ce fichier, et `LEGACY_MAP` si
    une case disparaît. Les tests HTTP et navigateur suivent la structure.
- Migration : un `model-routing.json` sans `version: 2` est migré à la
  première lecture.
  - La correspondance est dans `LEGACY_MAP`.
  - L'ancien fichier est gardé en `model-routing.json.v1-bak`.
  - Le résultat va dans `migration.{mapped,lost}`, et l'interface l'affiche
    dans un bandeau.
- Capacités : chaque model du catalogue porte `caps` (`text`, `vision`,
  `image-gen`, `audio-in`, `audio-out`, `video-in`).
  - Une étape ne propose que les models compatibles.
  - Les outils locaux (`LOCAL_TOOLS`) sont détectés dans le PATH et les
    modules Python. Un outil non installé est visible mais non sélectionnable.
  - Le serveur refuse un model incompatible (400) et un outil absent (409).
- **Phase 1 = interface et enregistrement seulement.** `dispatch.mjs` ne lit
  pas encore `model-routing.json`. Ne pas brancher sans demande.
- Listes de models (`GET /api/model-catalog[?refresh=1]`, cache dans
  `logs/model-catalog.cache.json`) :
  - **Anthropic** : liste `ANTHROPIC_VERIFIED`, mise à jour à la main. Il n'existe
    aucune liste publique sans clé API, et aucune clé payante ne doit être
    ajoutée.
  - **OpenAI** : `models_cache.json` de codex (`CODEX_HOME` respecté).
  - **NVIDIA** : cascade de `nvidiaFailoverConfig()` (lue dans `dispatch.mjs`,
    source unique), plus la liste publique `/v1/models`, sans clé. Les models
    de la cascade absents du catalogue sont signalés.
  - **OpenRouter** : liste publique, sans clé, filtrée sur `tools`.

  Une source injoignable garde sa dernière liste connue (`stale`).
- **Clés** : seule la présence de la clé OpenRouter est rapportée
  (`OPENROUTER_API_KEY` dans l'environnement du serveur ou dans le `.env` de
  l'orchestrateur), jamais sa valeur. Sans clé, le groupe est grisé et le
  `PUT` renvoie 409. Les `.env` des autres projets ne sont jamais lus par le
  code. Exception : la copie unique et autorisée du 2026-10-08, voir
  ci-dessous.
- **Section « 🔑 Clés API » (0.43.0)** : `scripts/api-keys.mjs`, routes
  `/api/api-keys` (GET, PUT `:name`, POST `:name/test`, DELETE `:name`).
  - **Jamais la valeur** dans une réponse, un log ou `logs/api-keys.status.json` :
    au plus les 4 derniers caractères.
  - Écriture atomique dans le `.env` de la racine, et nulle part ailleurs.
    La valeur doit respecter `^[A-Za-z0-9._~+/=:-]{16,512}$`, ce qui empêche
    toute injection de ligne.
  - Test envoyé à l'hôte du fournisseur seulement. Les écritures exigent la
    même origine (`sameOriginOnly`).
  - Instance de test : mode hors ligne (`MODEL_CATALOG_FIXTURES`), où une clé
    finissant par `-valid` est acceptée.
  - Le serveur retire `OPENROUTER_API_KEY` et `NVIDIA_API_KEY` de
    `process.env` au démarrage (copie privée `BOOT_PROVIDER_KEYS`), et
    `dispatch.mjs` les retire de l'environnement de ses fils : aucun processus
    qui n'en a pas besoin ne les reçoit.
  - La clé OpenRouter vient du `.env` d'un autre projet de l'utilisateur. Elle
    a été copiée une seule fois, sur son autorisation explicite (« Utilises la
    meme clef »).
- Enregistrement : `PUT /api/model-routing/:task {provider, model}` ou
  `{default:true}`.
  - Les choix vont dans **`model-routing.json`** (racine, non versionné), et
    jamais dans config.json, qui est partagé par plusieurs chefs.
  - Écriture en temp + rename, avec un historique `{at, task, from, to, by}`
    borné à 500 entrées.
  - Tout est validé : type, fournisseur, identifiant, et présence dans la
    liste quand celle-ci est connue.
- Désactiver à chaud : `"ui": {"modelRouting": false}`, ou `?models=0` pour un
  seul navigateur.
- Recettes :
  - `_test_model_routing.mjs` ;
  - HTTP `model-routing` ;
  - navigateur `models-view` et `models-mobile`.

  L'instance de test lit des listes de fixtures (`MODEL_CATALOG_FIXTURES`,
  dont `local-tools.json`), sans réseau, et sans clé OpenRouter.

## Double model (0.44.0)

Demande utilisateur : « on peut donner 2 models (1 par defaut), et si 2 sont
precises, on lance la tache sur les 2, puis le 1er relis le tout pour en tirer
le meilleur des 2 ».

- **Page Models** : un menu « Principal » (`.mr-select`) et un menu « Second
  (optionnel) » (`.mr-select2`, `data-role="second"`) par étape et par
  variante.
  - `PUT /api/model-routing/:task {…, role: 'second'}`, stocké dans
    `assignments[case].second`.
  - Mêmes validations que le principal. Le second exige un principal (409).
    Retirer le principal retire le second.
  - Si principal = second : réponse `warning`.
- **Exécution** : `dispatch.mjs --model A --second-model B
  [--second-provider] [--dual-mode action|judge]` délègue à
  `scripts/dual-run.mjs`, **après** la file. Une demande mise en file garde
  `secondModel`, `secondProvider` et `dualMode` (server.js : file, drain,
  `spawnDirectDispatch`).
  - Les branches sont des `dispatch.mjs --dual-branch <run>:<rôle> --dual-cwd
    <worktree>` : log, session et `.pid` sous `logs/dual/<run>/`, jamais ceux
    du musicien. `--dual-cwd` n'accepte que `logs/dual/wt/…`.
  - La relecture est un `dispatch.mjs --dual-synthesis <run>`. Elle n'écrit
    pas de `user_prompt` : elle prolonge le tour ouvert par le parent, donc
    **un tour** au journal.
  - Événements dans le log du musicien : `user_prompt.dual`, `dual_start`,
    `dual_progress` (toutes les 60 s), `dual_branch_done`,
    `dual_branch_failed`, `dual_review_start`, puis le result de la relecture
    et `dual_summary`.
  - Le journal (`turn-core.js`, `t.dual`) et le panneau (`activite.js`,
    encadré « ×2 ») les lisent.
- Refus avant toute écriture :
  - projet sans git, NVIDIA / OpenRouter ou model incohérent avec son
    provider → 64 ;
  - dépôt non propre → 65.

  Codes de fin : 0 relecture faite, 2 pause (le principal a échoué).
- **Dans une étape de pipeline** (0.170.1, « Corriges les defauts du code ») :
  la branche reçoit les consignes de l'étape sans rien de contraire
  (`branchPrompt(…, step)`) : son `ARTEFACT=` pointe à la même place dans SA
  copie (ignorée par git, gardée en `logs/dual/<run>/<rôle>.artefact.<nom>`),
  elle ne commite que si l'étape le demande ; la relecture
  (`synthesisPrompt(…, step)`) écrit l'artefact réel, sans commit hors Livrer.
  Hors pipeline : inchangé. Recette : `_test_prompt_criteria_coherence.mjs`
  (toutes les étapes qui peuvent tourner en double).
- **Exécution interrompue** (parent tué) : au lancement double suivant sur le
  même projet, `recoverInterrupted()` archive chaque branche `dual/*` restante
  (non commité compris) en `logs/dual/<run>/<rôle>.interrupted.diff`, supprime
  les worktrees et les branches, puis clôt le tour resté ouvert
  (`system/dual_interrupted` et `result/error_dual_interrupted`).
- Recettes :
  - `_test_dual_model.mjs` : vrai dispatch, faux claude
    (`FAKE_CLAUDE_ECHO_MODEL`, `FAKE_CLAUDE_WRITE`, `FAKE_CLAUDE_MERGE`,
    `FAKE_CLAUDE_FAIL_MODEL`), copie git de `pipelineLab` ;
  - section « second » de `_test_model_routing.mjs` ;
  - HTTP `model-routing` ;
  - navigateur `models-dual`.

## Un prompt par emplacement de model (0.168.0)

Demande utilisateur (2026-11-08) : « Je veux pouvoir associer un prompt specific a
chaque modele, meme s'il y en a plus d'un sur une etape […] S'il y a deux, dont un
utilse deux fois, il faut donc qu'il y ai 3 prompts distincts ».

- **Emplacements** d'une case : `principal`, `second` et `relecture` (le principal
  qui relit en mode double). **Clé = case + position, jamais l'identifiant du
  model.** Règles pures : `scripts/slot-prompts.mjs`.
- Stockage : `model-routing.json` → `slotPrompts[<case>][<position>] {text, at, by,
  model}` (model au moment de l'écriture). Écriture : `setSlotPrompt` de
  `model-routing.mjs`, route `PUT /api/model-routing/:task/prompt {position, text}`
  (`sameOriginOnly`). Texte vide = retiré. Changement de model : prompt gardé,
  signalé. Second retiré (ou principal, qui l'emporte) : `second` et `relecture`
  retirés (`removedPrompts`), la page confirme d'abord.
- **Injection** (moteur, `runStep`, relu à chaque étape) : bloc délimité APRÈS les
  consignes de l'étape (`slotPromptBlock`), qui dit que contrat, critères et règles
  de l'orchestrateur priment. Mode double : enveloppe stdin `slotPrompts` →
  `dispatch.mjs` → `dual-run.mjs` (chaque branche le sien, relecture le sien).
  Uniquement les étapes de pipeline ; jamais les tours ordinaires.
- **Cases à appel direct** (0.174.0, décision « B. Les faire passer par le même
  branchement que les autres étapes, si ca ne gene pas leur execution, ou leur
  objectif ») : `routage.classifier` (`askClassifier`), `routage.chef`
  (`runChefTurn`), `kg.extraire`, `kg.juger` (`kgSlotPrompt`) reçoivent le prompt
  de l'emplacement principal, même bloc, après les consignes de l'appel
  (`DIRECT_CALL_SLOTS`, `directCallPrompt`) ; examinées, aucune n'est gênée.
  Trace : `pipeline-classify.ndjson`, ombre du chef, `logs/kg/extract.json`.
  **Toute nouvelle case à appel direct** passe par `directCallPrompt`, ou, si le
  bloc gêne, la page Models le dit sur la case et aucune suggestion n'y est
  affichée. Recette : `_test_direct_call_prompts.mjs`.
- Trace : `pipeline_step_start.slotPrompts`, étape de `run.json`, frise
  (`turn-core.js` : redémarrage nécessaire pour le journal servi).
- Page Models : `.mr-prompts` sous les menus, éditeur `#slot-prompt-overlay`.
  **L'app Android ne montre pas encore ces prompts.**
- Recettes : `_test_slot_prompts.mjs`, HTTP `slot-prompts`, navigateur
  `slot-prompts` et `slot-prompts-mobile`.
- **Prompts suggérés** (0.170.0, « Rajoutes ces promptes comme suggestion que je
  peux valider ou non sur la page Models ») : source `docs/prompts-proposes.json`
  (versionné ; `text`, `model` visé, `why`, `sources`), règles pures
  `scripts/prompt-suggestions.mjs`. Décisions dans `model-routing.json` →
  `suggestionDecisions[<case>][<position>]`, liées à l'empreinte du texte (une
  suggestion traitée ne revient qu'avec un texte changé). Routes `GET
  /api/model-routing/:task/suggestions`, `POST …/suggestion {position, action:
  validate|refuse|undo, text?, replace?}` (`sameOriginOnly`) ; un prompt existant
  n'est remplacé qu'avec `replace: true`. Page : badge, « écrit pour X », colonne
  suggestion de l'éditeur, bandeau `#mr-undo`, filtre `.mr-sugg-only` (sans
  nombre). **Une suggestion n'est jamais lue par le moteur** : seule une
  suggestion validée, devenue `slotPrompts`, sert. L'app Android ne les montre
  pas encore. Recettes : `_test_prompt_suggestions.mjs`, HTTP
  `prompt-suggestions`, navigateur `prompt-suggestions` et
  `prompt-suggestions-mobile`.

## Suggestions de models de l'étude comparative (0.46.0)

Demande utilisateur (« Continue », à la proposition du chef) : afficher dans la
page Models la recommandation consolidée de l'étude comparative, **en
suggestions, sans toucher aux choix**.

- **Source unique** : `data/model-recommendations.json` (versionné), produit à
  partir du rapport `comparaison-models-2026-10.md` (commit a8c5cc2).
  - `report` : date, commit, seuils d'âge (30 jours : « à refaire d'ici 1-2
    mois », 60 jours : dépassé).
  - `catalog` : `remove`, `dominated` et `announced`, chacun avec sa raison et
    sa source.
  - `steps` : les 25 étapes du rapport, avec principal, alternatives
    (`target` + `today` pour un model annoncé, `external` hors listes),
    confiance, section, justification et `undecided`.
  - `slots` : chacune des 102 cases → une étape, éventuellement avec un
    principal propre et une note `extrapolated`.
- **Prochaine étude** : régénérer ce fichier, même schéma. Aucun model n'est
  codé dans `models.js` ni `model-reco.mjs` (le test le vérifie). Le serveur
  relit le fichier quand son mtime change ; un fichier invalide est refusé en
  entier. Le fichier est public : aucun nom de projet privé (testé).
- **Serveur** : `scripts/model-reco.mjs`.
  - `decorateCatalog()` de `model-routing.mjs`, idempotent :
    - un model retiré disparaît des menus ;
    - un model dominé reçoit `dominated {by, reason, source}` ;
    - un model annoncé est ajouté avec `unavailable` (PUT → 409) tant que la
      vraie liste ne le contient pas.
  - `GET /api/model-recommendations`.
  - `POST /api/model-routing/apply-suggestions {mode: one|empty, slots,
    dryRun}` (`sameOriginOnly`) :
    - `empty` ne modifie jamais une case choisie ;
    - une variante qui hériterait de la même suggestion reste vide ;
    - historique `by` : « suggestion du rapport … ».
- **Interface** (`models.js`) :
  - bloc `.mr-reco` (`data-reco`) sous chaque paire de menus ;
  - encadré `.mr-reco-box` avec « Appliquer les suggestions aux étapes vides
    seulement » ;
  - confirmation en ligne (plan venu du `dryRun`, Confirmer / Annuler) ;
  - un choix sur un model retiré est affiché « ⚠ obsolète » (option et
    `data-obsolete-warn`).
- L'effort conseillé (low, medium, high…) est **affiché**, mais n'est pas
  appliqué : aucune case ne porte encore d'effort.
- `claude-haiku-5-5` est ajouté à `ANTHROPIC_VERIFIED`. La CLI 2.1.283 écrit
  `unrecognized_model` sur stderr mais sert bien le model.
- Recettes :
  - `_test_model_reco.mjs` ;
  - HTTP `model-reco` ;
  - navigateur `models-reco` et `models-reco-mobile`.

## Case « Chef » (0.245.0)

User request (2026-12-01): « Fait en sorte que le modèle utilisé pour le chef puisse être
configurable séparément du reste dans la page Models ».

- One case, block `.mr-chef` (`data-chef-case`) above the pipeline tabs: the model of every
  ordinary chef turn (chef and its pool slots chef-2 / chef-3, which are the same project),
  independent of the `routage.*` cases and of the fleet default. Rules and readers:
  `scripts/chef-model.mjs` (pure, plus `readChefModel` and `lastChefModel`).
- Storage: `model-routing.json` → `chefModel {provider, model, at, by}`, written by
  `setChefModel` of `model-routing.mjs` (server only; history `task: chef`); never config.json.
  Routes `GET /api/chef-model` (choice, eligible, excluded with reasons, default, effective
  model of the next turn, `lastUsed` per chef read from the end of `logs/<chef>.jsonl`) and
  `PUT /api/chef-model {provider, model} | {default: true}` (`sameOriginOnly`). Not on the
  Android contract yet (« Routes sans écran », parity line 90).
- Eligible: Claude models of the catalogue except Haiku (short-task model, smaller context)
  and announced/unavailable ones. OpenAI, NVIDIA, OpenRouter, local tools: excluded (they run
  in codex and cannot resume the chef's Claude Code session, CLAUDE.md, memory, permission
  server). The server refuses an excluded model (400).
- `dispatch.mjs` (`CHEF_CASE`): read at each chef turn (fresh process, no restart). Order:
  `--model` of the turn > the Chef case > `project.model` > `defaults.model`. Not applied to a
  turn routed by the Routage (`enforcement.chef`, its steps keep `routage.*`), an engine step, a
  dual branch or synthesis, a turn with `--provider`, nor when the chef's provider is not
  `claude`. A case model is EXPLICIT (`EXPLICIT_MODEL`): no failover, served model checked;
  unavailable ⇒ `result/error_model_unavailable` (`chefCase: true` on `fallback_refused`) whose
  text names the case and « Revenir au défaut » (`chefFailureHint`). Trace:
  `user_prompt.chefModel {model, source: 'chef-case'}`.
- Recipes: `_test_chef_model.mjs` (real dispatch, claude stand-in), HTTP `chef-model`,
  browser `models-chef`.
