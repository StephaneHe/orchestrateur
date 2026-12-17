# Pipeline overhaul and levers: switches, generics, set-aside items, program delivery, speed, loops, head guard

Page of the orchestrator's development notes, split out of `CLAUDE.md` (2026-11-26). Read it when touching pipeline-tuning levers, generic pipelines, item delivery, code delivery or the run head guard. `CLAUDE.md` keeps the rules that apply to every turn and the index of these pages.

The sections below were moved verbatim from `CLAUDE.md`, in their original language and order; each heading keeps the version that introduced it.

## Refonte des pipelines, phase 0 : gains rapides et interrupteurs (0.120.0)

Décisions de l'utilisateur du 2026-10-20 (« tout comme recommandé ») :
`docs/PIPELINES-SYNTHESE.md` §11, plan §8. Une phase qui s'en écarte demande
une nouvelle décision.

- **Interrupteurs** (`scripts/pipeline-tuning.mjs`) : `model-routing.json` →
  `enforcement.tuning {levier: true | [projets]}`, écrit par `node
  scripts/pipeline-enforce.mjs tuning <levier|all> on|off [<projet>]`, relu à
  chaque dispatch, **figé dans `run.json.tuning` au départ** (une reprise garde
  ses réglages ; une exécution d'avant 0.120.0 : tout coupé). **Tout est coupé
  par défaut** ; `off --all` les remet à zéro. Mise en service par le chef
  après le bond, `pipelineLab` d'abord.
- `citedPathsLog` (`scripts/cited-paths.mjs`) : un chemin cité est jugé sur
  ce que le tour a observé (Read réussi, sortie d'outil), les noms de
  l'orchestrateur, chemins abrégés ou hors projet acceptés et **signalés**
  (`citedReported`) ; un chemin inventé du projet reste refusé.
- `codeDeliver` (`scripts/code-delivery.mjs`) : le model n'écrit que le
  texte de Livrer (`LIVRAISON=texte`, `bump`, `## CHANGELOG`, `## Exigence`,
  `## Livré`) ; le programme écrit version, entrée, exigence, commit, puis le
  **même** critère de Livrer. Texte invalide ⇒ nouvel essai ; refus du
  programme (suite rouge) ⇒ pause aussitôt (`noRetry`). Livraison sans version
  (Rédaction, médias) ⇒ un commit du programme, sans model.
- `codeFormat` : Mettre en forme par le programme (aucune correction, texte
  dans l'artefact, remplacements exacts `{fichier, avant, apres}`), sinon le
  model.
- `suiteCache` (`scripts/suite-cache.mjs`) : suite verte réutilisée pour un
  arbre, une commande et un environnement identiques (24 h,
  `logs/suite-cache/`), jamais un résultat rouge ni une suite à passer deux
  fois ; chaque réutilisation est dite (`pipeline_suite_cached`).
- `inertCleanup` (`scripts/inert-custom.mjs`) : pipelines ajoutés non
  exécutables et rattachements à mots-clés cachés au classement et à la page
  Models ; `scripts/pipeline-cleanup.mjs plan|apply|restore` les retire avec
  sauvegarde.
- Garanties TDD inchangées (Rouge réel, Vert sans toucher aux tests, revue par
  item, tout défaut bloque).
- Recettes : `_test_cited_paths_log.mjs`, `_test_code_deliver.mjs`,
  `_test_suite_cache.mjs`, `_test_inert_cleanup.mjs` ; sections « par le
  programme » des tests ⚠ `_test_item_delivery`, `_test_release_prebump`,
  `_test_lane_changelog_rule` (accord du 2026-10-20).

## Refonte des pipelines, phase 1 : les génériques (0.129.0)

Décision « vas y » (2026-10-21) ; `docs/PIPELINES-SYNTHESE.md` §3.3, §8.2,
décisions 4, 5 et 10 (« tout comme recommandé »). État livré et mesures : §11.3.

- **Interrupteurs** (`pipeline-tuning.mjs`, coupés par défaut, figés dans
  `run.json.tuning`) : `generic` (génériques proposés au classement, modes
  génériques, préfixes `/operations`, `/fichiers`, `/document`, `/verification`,
  `/interne`) et `discussionOne` (levier 6). Coupés = exactement 0.128.0. Mise en
  service par le chef après le bond, `pipelineLab` d'abord ; `operations` et
  `fichiers` doivent aussi entrer dans `enforcement.pipelines`
  (`pipeline-enforce.mjs pipelines all`).
- **`scripts/typed-operations.mjs`, registre unique** des opérations typées
  (`{label, irreversible, params, prepare, verify}`), à réutiliser tel quel par
  les actions typées du chef (Routage v3, phase 2) : `git_push`, `git_tag`,
  `git_push_tag`, `git_restore`, `prod_jump` (PLAN seulement, jamais
  `--apply`), `copy_build`, `adb_install`, `service_restart` et `run_script`
  (seulement ce que déclare `.orchestrateur/pipeline.json` →
  `operations.services|scripts`, contrôle obligatoire). Argv en tableau,
  préconditions d'abord, **effet relu** ensuite : un code retour seul ne vaut
  jamais « fait ». `ORCH_ADB` (chemin d'adb, ou script Node de test).
- **Pipeline `operations`** : Préparer (model, sauté si le classement a nommé
  toutes les opérations) → Autoriser → Exécuter → Rapporter (code). Une
  opération irréversible part seulement avec les mots exacts de l'utilisateur
  (`userSaid`) ou la réponse « autoriser » à la pause `autoriser` ; jamais par
  la réponse automatique (`USER_ONLY_PAUSES` de `auto-answer.mjs`). Pause
  `operation` (« relancer l’opération ») sur une condition ou un effet faux ;
  une opération vérifiée n'est jamais relancée (`state.opsDone`).
- **Pipeline `fichiers`** (`scripts/files-check.mjs`) : le model écrit la liste
  (`fichiers.json`) et télécharge ; copier, déplacer, renommer, supprimer
  (corbeille `logs/runs/<run>/corbeille/`) et comparer sont faits par le code,
  chaque effet relu ; doute ⇒ pause `doutes` avant toute suppression ; la
  livraison ne commite jamais un binaire.
- **Rédaction `document`** (`scripts/document-check.mjs`) : Cibler (programme
  si un seul document nommé, sinon model) → Modifier (case
  `redaction.modifier.<opération>`) → Relire (au-delà de 80 lignes) → Livrer
  (programme, sans version). Copie des cibles d'abord (`doc-base.json`,
  `sauvegarde/`) ; hors git, un essai refusé est annulé depuis la copie.
- **Discussion `verification`** (preuves vérifiées dans le journal du tour,
  `toolUsesInTurn` de `cited-paths.mjs`) et **Recherche `interne`** (sources =
  fichiers du projet, web refusé).
- **Étapes du catalogue** : `kind: 'code'` peut rendre `{pause}` ou
  `{finish}` ; `codeFirst` (le programme fait l'étape, sinon le model),
  `chainFrom` (case choisie d'après un artefact), `skipUnless` (`SKIP_RULES`),
  `needsByMode`. Page Models : `code: true` = étape sans case (badge
  « programme »).
- Corpus réel anonymisé `tests/pipeline-corpus/` ; mesures hors non-régression :
  `node scripts/pipeline-corpus-classify.mjs --model <id>` (vrai classement) et
  `node scripts/pipeline-discussion-bench.mjs --routing <model-routing.json>`
  (vrais tours, racine jetable).
- Recettes : `_test_typed_operations.mjs`, `_test_generic_operations.mjs`,
  `_test_generic_files.mjs`, `_test_generic_document.mjs`,
  `_test_generic_modes.mjs`, `_test_pipeline_corpus.mjs` (série).

## Items mis de côté : moins souvent, jamais perdus (0.139.0)

Constat du chef (2026-10-23, six exécutions du Développement complet d'un même
projet) et règle « arrête de poser des questions de découpage. tu sais comment
est organisé le process mieux que moi ». `scripts/aside-rework.mjs`, quatre
leviers de `pipeline-tuning.mjs` (coupés par défaut, **figés dans
`run.json.tuning`**, coupé = 0.138.0 exact) :

- `itemTestFix` : la correction après la Revue d'un item peut modifier les
  tests de CET item (changés depuis le dernier item livré, `ownTestFiles`) ;
  les autres restent protégés ; la Revue sait qu'un tel constat est corrigé
  tout de suite, jamais « à l'étape Livrer ».
- `testWrong` : 4b écrit `TEST_FAUX: <raison>` dans `vert.md` ⇒ retour à 4a
  (`state.testFix`, consigne `TEST_FAUX=`) pour corriger le test, deux fois au
  plus par item (`system/pipeline_test_wrong`). Marqueur de protocole, comme
  `DEJA_COUVERT`, jamais un mot-clé.
- `asideRedo` : correctif qui ne s'applique plus ⇒ item REFAIT depuis le code
  actuel (`uncheckGroup`, `redoHints`, correctif copié dans le dossier
  d'exécution comme indication), une fois par item (`state.redone`,
  `system/pipeline_item_redo`). L'item 0 (travail léger d'avant la montée en
  complet, sans case dans `tests.md`) l'est aussi (0.156.3) : une case
  `(revue item 0)` est ajoutée EN FIN de liste (sans renuméroter), réécrite sur
  HEAD avec le correctif et les défauts comme indication, puis relue.
- `asideGroup` : les conflits restants sont tous constatés, puis UNE pause
  `aside_conflict` (`asideConflict` = liste, `asideGrouped`).
- Mise en service : `node scripts/pipeline-enforce.mjs tuning <levier> on
  [<projet>]` (relu à chaque dispatch, sans redémarrage). Recette :
  `_test_aside_rework.mjs` (série ; rejeu de p-20261022T221404-3a1835).

## Livraison par le programme : toutes les mentions de version (0.140.0)

Défaut vu en prod (2026-10-23, levier `codeDeliver`) : package.json en 1.9.0,
la ligne « Version » du README restée à 1.8.1, test d'exigence du projet rouge ;
la pause ne proposait que « corriger le code », qui relançait la même livraison.
Règle : « arrête de poser des questions de découpage. tu sais comment est
organisé le process mieux que moi ».

- `code-delivery.mjs` : `versionMentions` = ligne « Version » du README
  (convention) + `.orchestrateur/pipeline.json` → `versionMentions` (chemin, ou
  `{file, regex}` à UN groupe capturant) ; `syncVersionMentions` les écrit dans
  le commit de version ; une mention déclarée introuvable ⇒ Livrer échoue
  avant tout commit, fichier nommé (`staleVersion`). Suite rouge après la
  livraison : `staleVersionHints` nomme les lignes suivies qui affichent
  encore l'ancienne version à côté de « version ».
- Pause : causes `version_stale` / `code_delivery` (entrée `codeDelivery` du
  diagnostic, `rec.codeDelivery`), option « confier au model » (effet
  `modelDeliver` : Livrer par le model pour cette exécution, consigne précise,
  `pipeline_model_deliver`) ; jamais « corriger le code ». Pause de processus
  (chef).
- **Anti-boucle de Livrer** (tous leviers) : même étape de livraison, même
  cause, deux pauses de suite ⇒ l'option déjà répondue
  (`diagnosis.answered`) n'est plus proposée (`excludeAnswered`,
  `diagnosis.excluded`).
- Recette : `_test_version_mentions.mjs` (rejeu de p-20261023T044621-dc1385).
- **Un README ne bloque jamais une livraison** (0.195.1, décision « on ne peut pas
  bloquer une livraison à cause d'un README, sors le de la règle sur les tests ») :
  un README (`isVersionDocument`), listé dans `versionFiles`, déclaré dans
  `versionMentions` ou trouvé par la convention, est une mention « au mieux »
  (`syncDocumentVersion` : chaque ligne qui nomme « version » et montre l'ancienne
  version — badge, « current version **X.Y.Z** »…) ; impossible ⇒ `versionWarning`
  dans le compte rendu, jamais un refus ni une pause. Les vrais fichiers de version
  (`realVersionFiles`) restent vérifiés (critère de Livrer, `bumpedInRun`,
  `releasePlan`). Recette : `_test_readme_never_blocks.mjs`.
- **Refus du hook `delivery-gate` au commit de Livrer** (0.151.1, demande
  2026-10-27 : Livrer répondait « L'étape n'a modifié aucun fichier » alors que
  la copie contenait le travail des étapes précédentes, 6 fois les 26-27/10) :
  - `deliverRelease` (option `gateCheck`, fournie par le moteur =
    `testCommand` du projet) : si le commit est refusé par un hook dont la
    sortie cite `delivery-gate`, la `testCommand` est lancée sur l'arbre de la
    release (elle écrit le rapport que lit le hook), puis **un seul** nouvel
    essai de commit. Jamais `--no-verify`.
  - Refus maintenu : `why` garde la raison complète du hook (12 lignes au
    plus) et `changed` liste les fichiers non commités (`git status
    --porcelain -z`), jamais `[]`.
  - Cause de pause `delivery_gate` (`pause-diagnosis.mjs`, motif « commit
    impossible : … delivery-gate ») : menu « confier au model » (lancer la
    `testCommand`, puis commiter) ; famille anti-boucle `code_delivery` ;
    pause de processus (chef, `process-pause.mjs`).
  - Recette : `_test_delivery_gate.mjs` §6.

## Leviers « vitesse » du Développement complet (0.143.0)

Accord de l'utilisateur (2026-10-23) : « ok », sur la proposition du chef
mesurée sur 6 exécutions réelles d'un projet (304 appels, 319 min de model).
`scripts/pipeline-speed.mjs` ; six leviers de `pipeline-tuning.mjs`, **coupés
par défaut, figés dans `run.json.tuning`** (valeurs dans
`run.json.tuningValues`) ; coupé = 0.142.0 exact. Mise en service : `node
scripts/pipeline-enforce.mjs tuning <levier> on [<projet>]`, relu à chaque
dispatch, sans redémarrage.

- `limits` : limites réglables à chaud, `pipeline-enforce.mjs tuning-values
  [--items N] [--run-min N] [--review-batch N] [--red-green-max N] | --reset`
  (`enforcement.tuningValues` ; `off --all` les remet à zéro) ; levier allumé :
  25 tests, 150 min par défaut.
- `redGreen` : item ≤ 2 tests annoncés ⇒ UNE étape `rouge-vert` (case de 4b) ;
  le **programme** prouve le rouge (code de l'étape remis comme avant, la suite
  doit échouer en citant le test, sortie `logs/runs/<run>/<clé>.rouge.txt`),
  puis le vert. Refusée une fois ⇒ 4a puis 4b (`pipeline_redgreen_fallback`),
  jamais un défaut. `DEJA_COUVERT` dont les seuls fichiers hors tests sont des
  documents (`isDocument` : `.md`, changelog, registre des exigences) : accepté
  sans preuve du rouge, comme sans aucun code (2026-12-17) ; la Revue reste.
- `groupReview` : une relecture pour `reviewBatch` (3) items ; commit
  provisoire par item (`state.batch`), chaque constat nomme son item, un défaut
  ne reprend que son item (case rattachée insérée après les items commencés),
  le préfixe relu est livré (`deliverablePrefix`). Limite de relecture : l'item
  et ceux commités par-dessus dans le lot mis de côté ensemble (nommés).
  **Commits provisoires à la clôture** : abandon, simplifier, échec,
  `close-run.mjs` ⇒ repli (`unfoldBatch`), et le message de clôture annonce HEAD
  avant, HEAD après et les commits retirés (`foldText`). Exception : « livrer
  sans eux » et « arrêter en conservant les commits provisoires »
  (`KEEPING_KEYS`) ne replient jamais rien ; les commits provisoires restent
  dans git, non relus et non livrés, listés dans le bilan. Une mise de côté d'un
  item seul part du dernier commit du lot.
- `reuseContext` : une exécution complète qui cite (identifiant, jamais des
  mots) l'exécution précédente de la même demande reprend `comprehension.md` et
  `plan.md`, sauf divergence du code depuis sa fin (`divergence` : autre chose
  que doc, versions, CHANGELOG, registre) ; raison dite dans les deux cas.
- `targetedTests` : 4a, 4b, 4c, 4ab ne lancent que les tests de l'item et ceux
  dont la clôture d'imports atteint, ou dont le texte nomme, un fichier modifié
  depuis la dernière livraison (tests d'exigence compris) ; un doute ⇒ suite
  complète, dit. Depuis 0.153.0, **avec l'inactivité (`idleRegression`) allumée
  pour le projet** (sinon rien ne rattraperait la complète : comportement
  d'avant), un fichier modifié qu'aucun test n'atteint (un `.kt`) n'impose plus
  la suite complète : tests de l'item, modifiés, et ceux de la même zone qui
  nomment la classe ; ni le départ ni Livrer ne lancent la suite complète (a
  posteriori, pendant l'inactivité ; cette complète, déclarée
  (`idleRegression.full`, commandes de zone lancées ensuite) ou non, lance aussi
  la commande de chaque zone).
  Commande : `targetedTestCommand` (`{files}`) de `.orchestrateur/pipeline.json`,
  sinon déduite d'un script `node … --test`, de `python -m pytest …` (`-q
  {files}`) ou d'une zone Gradle (`--tests <classe>`).
  **Zones** (`areas`, optionnel, 0.153.0) : `[{name, paths:[globs], testCommand,
  targetedTestCommand?, testGlobs, versionFiles}]` dans
  `.orchestrateur/pipeline.json`. Seules les zones touchées par le diff lancent
  leur commande (rouge, vert, suite, Livrer ; la `testCommand` entière sans le
  levier, ciblée avec lui) ; un fichier hors zone garde la suite principale ;
  les `testGlobs` d'une zone comptent comme tests à l'étape Rouge ; Livrer monte
  la version des `versionFiles` des zones touchées ; sans `areas`, rien ne
  change. (L'index d'impact de la Mémoire ne couvre que l'orchestrateur et
  n'est jamais importé par le moteur : ce levier calcule la même règle sur les
  tests du projet.)
  **Limite connue** : une complète déclarée avec rapport JSON dont seule une
  commande de zone échoue est comptée rouge (code non nul), mais l'alerte dit
  « aucun KO détaillé » sans nommer la zone (un identifiant `zone:<nom>` dans
  `ko` reste à ajouter).
- `extraTests` : « N annoncés, N+1 écrits » accepté et noté si le test en plus
  est dans le même fichier.
- Banc : `node scripts/pipeline-speed-bench.mjs extract …` (lecture seule,
  cas anonymisés `tests/speed-bench-cases.json`) puis `replay` (vrai moteur,
  faux claude ; appels comptés, temps estimé depuis les temps mesurés). Hors
  non-régression.
- Recette : `_test_pipeline_speed.mjs` (série).

## Moins de boucles : changer de méthode, étape impossible, aiguillage, « déjà couvert » (0.207.0)

Décision utilisateur (2026-11-24) : « je retiens tout sauf le changement de modèle. a moins preuve du
contraire je ne crois pas que d'autres modèles fassent du aussi bon travail » (étude du chef : 25 %
d'étapes reprises chez psyAI ; 4 points sur 7, puis 4 sur 6, déjà couverts par le code). Règles pures
`scripts/loop-guard.mjs` ; trois leviers de `pipeline-tuning.mjs`, coupés par défaut, **figés dans
`run.json.tuning`** ; coupé = comportement d'avant exact.

- `methodChange` : au **2ᵉ refus identique** d'une étape (`secondIdentical`, chiffres et empreintes à
  part), l'essai suivant reçoit la consigne « changer d'approche » de la cause (menu de la pause, sinon
  générique, `methodChangeText`) et un essai de plus s'il n'en restait pas (`pipeline_method_change`).
  **Étape impossible** (`structuralBlock`) : mode mécanique dont l'étape de code a dû toucher un test
  (dès le 1ᵉʳ refus), ou le même refus hors périmètre deux fois ⇒ pause `structural` aussitôt (cause
  `structural`, pause de l'utilisateur) ; « tâche directe » (recommandée, effet `direct`) clôt
  l'exécution et relance la même demande `--hors-pipeline` en file (`launchDetached`,
  `pipeline_direct_task`). Jamais appliquée par le délai sans réponse (`USER_ONLY_LIMITS` de
  `pause-timeout.mjs`).
- `routeHints` : règles de SENS ajoutées au classement (entrée et tâche du Routage, `routeHintRules`),
  seulement pour les pipelines proposés : contenu → traduction (sinon rédaction), petite opération →
  exploitation / opérations, changement qui touche des tests → jamais `mecanique`.
- `coveredScan` : la liste de tests marque « (déjà couvert: fichier:ligne|commit) » ; preuve vérifiée par
  `coveredProof` (`pipeline_covered_claim`), consigne dans l'étape Rouge (ou Rouge-vert) de l'item dès son
  premier essai ; preuve introuvable : dite, ignorée.
- Mise en service : `node scripts/pipeline-enforce.mjs tuning <levier> on [<projet>]`, relu à chaque
  dispatch, sans redémarrage. Recette : `_test_loop_guard.mjs` (série).

## Une exécution ne recule jamais sur des commits qui ne sont pas les siens (0.185.3)

« oui » de l'utilisateur (2026-11-19) après p-20261118T185329-c62965 : en pause, un tour hors
pipeline a fait 4 commits sur la même copie ; « livrer sans eux » a replié le lot de la relecture
groupée par un `reset --soft` vers le dernier commit livré : les 4 commits ont quitté la branche.

- `scripts/run-head-guard.mjs` : une pause écrit `run.json.pausedHead` (HEAD laissé) ;
  `headMoved` le compare (exécution d'un ancien moteur : ses commits connus). Branche avancée ⇒
  reprise refusée (65, commits nommés, rien déplacé, toujours en pause) ; clôture (« livrer sans
  eux », « abandonner », `close-run.mjs`) sans toucher à git, sans revendiquer leurs fichiers,
  `system/pipeline_head_moved`.
- **Tout `reset --soft` du moteur passe par `safeSoftReset`** (vers un ancêtre de HEAD seulement) :
  `foldTo`, repli avant Livrer (sinon arrêt dit), annulation d'un essai refusé.
- **Le repli ne passe jamais un commit qu'une autre référence tient** (0.219.2, incident v0.218.2 :
  l'exécution p-20261127T085653-7aa0d6 a replié dev sur sa base par-dessus la release de couloir
  c6e30ba avancée entre-temps, recommitée sans historique ⇒ prod plus ancêtre de dev, toute release
  refusée). `foreignTip` / `foreignCommits` : le plus récent commit de `cible..HEAD` tenu par une
  branche autre que la courante, un tag ou une branche distante (références par stdin) ;
  `safeSoftReset` s'arrête dessus. Un essai refusé (`restoreFiles`) garde le contenu des fichiers
  qu'un tel commit a apportés (`foreignFiles`, HEAD de la photo dans `SNAP_HEAD`). Suite
  `_test_fold_keeps_lane_history.mjs`.
- **Commits automatiques de l'orchestrateur acceptés** (0.185.4, faux positif sur
  p-20261119T082115-fc470c : le rafraîchissement de `docs/TESTS.md` est commité à la fin du tour
  qui a mis en pause, donc après `pausedHead`). `autoCommitKind` : marque `Orchestrator-Auto:
  <kind>` (ou ligne fixe du générateur pour les anciens), un seul parent, ET seulement les
  fichiers de son genre (registre `AUTO_COMMITS`) ; jamais le message seul. Reprise acceptée
  (`system/pipeline_head_auto_commits`) ; lot replié à la clôture : le fichier généré revient
  comme l'exécution l'a laissé (`undoAutoFiles`). **Tout nouveau commit automatique sur la copie
  d'un projet va dans `AUTO_COMMITS` et écrit sa marque.**
- **Reprise recalée sur la branche** (tâche du chef 2026-11-27, EN ATTENTE de l'accord de
  l'utilisateur : elle change l'exigence du 2026-11-19 « la reprise est refusée ») : une exécution
  en pause sur la copie principale, alors qu'un autre couloir a livré sur dev, reprend par-dessus
  (`rebaseOnResume`, `system/pipeline_head_rebased`, `run.json.rebasedOnto`) quand AUCUN fichier
  n'est en commun ; sa base / son dernier livré passent au nouveau HEAD, les commits de l'autre
  couloir restent dessous, jamais repliés, réécrits ni revendiqués. Refus seulement sur conflit
  réel, fichiers nommés : fichier changé à la fois par les commits arrivés et par l'exécution
  (non commité, ou noté dans ses étapes non livrées — un `git add -A` étranger a pu l'avaler,
  `undeliveredStepFiles`), commits provisoires non livrés sous la branche, historique divergent,
  pause d'un ancien moteur. Les fichiers régénérés (`AUTO_COMMITS`) ne comptent pas ; les items
  mis de côté gardent leur propre contrôle de conflit à la réapplication. La base de version d'une
  release mesurée après un recalage part du commit recalé.
- Redémarrage inutile (moteur, dispatch). Recette : `_test_run_head_guard.mjs`.

## Item sans code produit : jamais compté comme fait (0.249.0)

Incident vuBox (2026-12-03) : des commits « feat(item 4/5/6) » ne portaient que des tests rouges et ont été comptés comme items livrés.
- `item-delivery.mjs` : `isTestsOnly(files)` (tests `_test_*`, `_regression*`, `tests?/`, `__tests__/`, `*.test.*`, `*.spec.*`, `*-e2e.*`, docs, `changelog.d/`, markdown) ; `commitWork` accepte un message-fonction des fichiers indexés et renvoie `files`.
- Un commit d'item sans code produit s'intitule `test(item N): tests only (red), no production code — …`. `state.delivered` porte `testsOnly: true`, l'événement `pipeline_item_delivered` dit « TESTS SEULS (rouge) … NON livré comme fonction faite » (livraison seule et groupée), et les listes passées à Livrer le disent aussi : il le signale comme restant à faire. Recette : `_test_item_tests_only_commit.mjs`.
