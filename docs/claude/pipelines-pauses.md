# Pipeline pauses, launch errors, infrastructure failures, chef decisions, callbacks of runs

Page of the orchestrator's development notes, split out of `CLAUDE.md` (2026-11-26). Read it when touching pauses, pause-diagnosis, back-off, infra retry, chef pauses or pause relays. `CLAUDE.md` keeps the rules that apply to every turn and the index of these pages.

The sections below were moved verbatim from `CLAUDE.md`, in their original language and order; each heading keeps the version that introduced it.

## Erreurs de lancement : attentes progressives (0.60.0)

Demande utilisateur : « Apres deux erreurs, il faut un timeout avant de
recommencer deux fois […] On augmente le timeout de 10s a chaque fois. Et on
donne a l'utilisateur le choix : tester le model, changer de model, forcer un
nouvel essai ».

- **Détection** (`isLaunchFailure`, `scripts/model-backoff.mjs`) : le model n'a
  jamais travaillé. C'est le cas d'un tour mort sans rien écrire, d'un CLI mort
  sans avoir servi (« sans result »), ou d'une erreur passagère d'API (5xx,
  529, overloaded, délai, réseau) avant tout travail.
  - **Hors back-off** : un model inconnu, une limite de session, un model qui a
    démarré puis échoué, un refus sur critère.
- **Règle** :
  - ces erreurs ne comptent pas dans la limite d'essais ;
  - toutes les 2 erreurs, l'exécution attend palier × 10 s, puis fait 2 essais
    avec le même model (relu dans la page Models) ;
  - après 6 paliers, pause `launch`.
  - Réglage en test : `ORCH_BACKOFF_STEP_MS`, `ORCH_BACKOFF_MAX_TIERS`.
- **Choix** : `logs/runs/<run>/backoff-control.json`.
  - Depuis 0.72.1, une demande compte dès l'annonce de l'attente
    (`since`, pris avant l'événement `pipeline_backoff` et la notification du
    chef) ; seule une demande antérieure est périmée. Le fichier est pris par
    un renommage atomique avant lecture (`takeControl`).
  - CLI : `node scripts/model-backoff.mjs <run> status|retry|test`.
  - Après redémarrage : route `POST /api/pipeline-runs/:run/backoff` et
    boutons de la frise.
- **Test du model** : `scripts/model-test.mjs`, qui réutilise `oneShotClaude` et
  `chatCompletion`. Journal dans `logs/model-tests/`, lisible par
  `GET /api/model-tests/:name`.
- Le stderr de chaque étape est gardé : `logs/runs/<run>/<clé>.stderr.log`.
- **Refus de lancement par `dispatch.mjs`** (0.61.1, `dispatchRefusal`) :
  - signature : sortie non nulle, une ligne `[dispatch] <raison>` sur stderr,
    log d'étape vide ;
  - l'étape est classée `launch_refused`, avec une pause immédiate qui nomme
    la cause ;
  - le message ne contient jamais « le model n'a rien produit » ni « tester /
    changer le model ».
  - Ce contrôle passe avant `isLaunchFailure`.
  - Test : `ORCH_FAKE_STEP_REFUSAL=1`, `_test_launch_refused.mjs`.
- Faux claude : `FAKE_CLAUDE_LAUNCH_FAIL_FILE` (et `_ALL`, `FAKE_CLAUDE_LAUNCH_LOG`).
- Recettes : `_test_model_backoff.mjs`, HTTP `model-backoff`.

## Pannes d'infrastructure : en attente de relance, relancées automatiquement (0.118.0)

Refonte du Routage, phase 0 a (`docs/ROUTAGE-SYNTHESE.md` §3.7).

- `infraFailure` (`model-backoff.mjs`), sur un tour d'étape en échec
  seulement : `auth` (OAuth expirée), `limit` (limite de session ou
  d'usage), `refusal` (« can't help with this. Start a new session »).
  Avant les échecs de lancement et « model indisponible ».
- Moteur : aucun essai compté, aucun défaut, aucun `[DÉFAUT]`, aucune pause
  « critère ». Refus ⇒ UN essai en session d'étape neuve ; sinon pause
  `infra` (`state.infra`, `system/pipeline_infra_hold`, message écrit par le
  code). La pause `launch` (sortie sans résultat après les attentes) est
  inscrite aussi.
- `scripts/infra-retry.mjs` (`logs/infra-retry.json`, propriétaire unique) :
  relance `--pipeline-resume` — limite à son heure de fin, sortie à 5, 15,
  30 min, OAuth dès que le fichier d'identifiants de Claude change
  (`ORCH_CLAUDE_CREDENTIALS`), refus jamais. Balayage en fin de chaque tour
  de `dispatch.mjs` et toutes les 60 s dans le serveur (redémarrage
  nécessaire pour ce dernier). CLI `list | show <run> | sweep [--dry-run]`.
- Couloir k ≥ 1 : l'exécution est enregistrée « paused » avant que son tour ne
  marque le couloir `input`. Tant que sa tâche est `running`, tenue par un
  processus vivant, un balayage ne la retire pas (`laneReleased`) et ne la
  relance pas (`dueRetries`). Recette : `_test_lane_limit_resume.mjs`.
- Hors champ : un tour ordinaire (hors pipeline) garde son comportement.
- Faux claude : `FAKE_CLAUDE_INFRA_FILE`. Recette : `_test_infra_retry.mjs`.
- **Limite d'usage = attente silencieuse** (0.192.2, incident de la limite
  hebdomadaire du 2026-11-22, « soit tu corriges le processus et tu me donnes à
  partir de maintenant plus d'info, soit tu y réponds seul ») : reconnue d'abord
  par les signaux structurés du CLI (`limitFromEvents` de `claude-limit.mjs` :
  `rate_limit_event` rejeté et son `resetsAt`, `api_error: usage_limit_reached`),
  puis par le texte, toute fenêtre et tout fournisseur. Jamais un refus ni un échec
  d'item : pause `infra` SANS question (`limit_hold` sur le result, aucun
  `NEEDS_*`, aucune notification, le chef qui attend n'est pas réveillé :
  `awaitedWake`), message `limitHoldText` (heure de reprise) ; relance après la
  réinitialisation, ou toutes les 30 min sans fin si l'heure est inconnue.
  **Une question de pause dit la cause en clair et l'effet de chaque réponse**
  (`menuQuestion`). Recette : `_test_limit_never_refusal.mjs`.

## Pauses : la cause d'abord, des choix qui agissent dessus (0.122.0)

Demande utilisateur (2026-10-20) : « Une chose qui me gene c'est de porposer des
choix stupides. Si quelque chose a provoquer une erreur, proposer de continuer
ou de changer de modele ne resoudra pas l'erreur. Il faudrait un choix plus
intelligent ».

- Module `scripts/pause-diagnosis.mjs`. **Toute pause du moteur passe par
  `pauseWith`** (`pipeline-engine.mjs`) : `diagnosePause` (le code, dans
  l'ordre : critère refusé et motif, sortie des tests, diff, erreur du
  fournisseur, limite, fichier manquant), puis, seulement si la cause reste
  `unknown`, `diagnoseWithModel` (un choix court, model de la case
  `routage.classifier` via `chooseOption`). Lire des messages de machine
  (critères, tests, fournisseurs) n'est pas du routage par mots-clés.
- `smartMenu` dérive les choix de la cause ; `fixMenu` / `checkMenu`
  garantissent les règles : cause énoncée, « continuer » seulement si
  passagère (`TRANSIENT_KINDS`), « changer le model » seulement avec preuve
  (`d.proof` : model inconnu, test du model en échec, refus — une limite
  d'utilisation n'en est pas une),
  « abandonner » toujours, une recommandée et justifiée, chaque option dit ce
  qu'elle fera. `run.json.diagnosis`, `system/pipeline_diagnosis`.
- **Mots du menu** : `OPTION_KEYS` (registre unique ; `resume` | `abandon` |
  `test` | `model` | `accept` | `deleteDoubts`), reconnus par `dispatch.mjs`
  (`matchOptionKey`, réponse explicite) et passés au moteur (`pauseOption`) qui
  applique l'effet de l'option avant la reprise : `message` (consigne précise
  dans `resumeMessages`, `from: 'diagnostic'`), `relax` (`state.relaxed` :
  `citedPaths`, `itemTests`), `split` (`reste.md`, `state.splitOff`),
  `repair` (`npm`/`pip` seulement), `extend`. **Ajouter une cause** :
  `CAUSE_KINDS`, détecteur dans `diagnosePause`, cas dans `smartMenu`, mot dans
  `OPTION_KEYS`, cas dans `_test_smart_pause.mjs`.
  Apostrophes (' ’ ‘ ` ´ ʼ), guillemets, casse et espaces sont indifférents
  (`keyNorm`). Une réponse qui n'est QUE le mot du menu (`bareMenuAnswer`) et
  cite une exécution en pause du projet reprend cette exécution même arrivée
  avec `--pipeline` (tâche du Routage) : jamais une nouvelle exécution qui
  attendrait un couloir tenu par cette même pause (2026-12-17,
  `_test_pause_answer_apostrophe.mjs`).
- Réponse automatique : cause, choix et recommandation dans le prompt ;
  `normalizeAnswer` refuse une réponse hors du menu.
- **Le motif d'une limite de budget cite le travail** (0.139.1, item citant
  « Voix indisponible » pris pour une panne) : `BUDGET_LIMITS` (`items`,
  `duration`, `review`, `item_tests`) ne lisent une erreur du fournisseur que
  dans `providerError` passé à part (`providerText`) ; ailleurs, le texte entre
  « » est ignoré par ce détecteur. Recette : `_test_limit_pause_cause.mjs`.
- **La sortie des tests n'est jamais une panne** (0.141.1, Livrer refusé pour
  suite rouge pris pour une panne : « network error », « 509.2256ms ») :
  `providerText` ne lit jamais le motif d'un résultat de tests (« la suite
  échoue… », ou motif qui contient la sortie) et retire ailleurs les lignes de
  lanceur de tests ; seul `providerError` passé à part reste lu. Livrer refusé
  pour suite rouge ⇒ `code_delivery` « Tests rouges après livraison », que la
  livraison soit du programme ou du model : « confier au model », puis
  « changer d'approche » (anti-boucle, mention périmée et suite rouge = même
  cause). Recette : `_test_delivery_red_cause.mjs`.
- **L'échec transmis est un vrai échec** (0.180.3, exécution
  p-20261113T142948-efad77 en boucle sur une ligne ✔) : `readTestOutput` lit
  le rapport du lanceur (`parseTestOutput` de `test-failures.mjs`, attendu /
  obtenu), puis une ligne d'échec (✖, not ok, FAIL, ●, AssertionError), jamais
  une ligne réussie ; aucun échec ⇒ cause `no_failure` (délai dépassé dit), pas
  de cible. Le motif d'une suite rouge passe par `suiteFailWhy` du moteur.
  Recette : `_test_no_invented_failure.mjs`.
- Rejeu des vraies pauses (lecture seule) : `node scripts/pause-replay.mjs
  --logs <dossier> [--md <fichier>]` (sortie hors dépôt : noms de projets).
- Recette : `_test_smart_pause.mjs` (vrais cas `tests/pause-cases.json`,
  vrai dispatch). Redémarrage inutile (moteur et dispatch), sauf pour le
  balayage de la réponse automatique du serveur.

## Pauses de processus tranchées par le chef (0.133.0)

Règle utilisateur (2026-10-22) : « arrête de poser des questions de découpage.
tu sais comment est organisé le process mieux que moi ».

- `scripts/process-pause.mjs`, appelé par `pauseWith` du moteur quand le
  levier `chefPauses` est allumé (`pipeline-tuning.mjs`, coupé par défaut,
  **figé dans `run.json.tuning`** ; coupé = comportement d'avant exact) :
  - **processus** (`PROCESS_LIMITS` × `PROCESS_KINDS` : items, items mis de
    côté, correctif périmé, limites de tests, d'étapes, de relecture, de durée,
    reprise) → **chef** : fin de tour `NEEDS_CHEF_INPUT:` sur UNE ligne
    (`[<run> · pause n] …`, cause, choix, recommandation, format « [ANSWER]
    <choix> — <raison> ») ; relais existant du serveur ; `[CHEF_ANSWER]`
    → `dispatch.mjs` (`CHEF_PAUSE`, `pendingChefPause`) reprend CETTE exécution
    même hors service, avec l'effet de l'option ;
  - **décision utilisateur** (autoriser, opération, doutes, base rouge, infra,
    lancement, model, classement, commit, cause non établie, Routage du chef,
    couloir ≥ 1) et **tout doute** → l'utilisateur, comme avant.
  - Le chef ne choisit que dans `CHEF_KEYS` (jamais abandonner, simplifier,
    accepter, tout supprimer, autoriser, réparer, tester / changer le model).
    Réponse hors des choix ou `NEEDS_USER_INPUT` ⇒ `handChefPauseToUser` (menu
    complet rendu à l'utilisateur).
- **Anti-boucle** : `run.json.pauseAnswers` (signature `pauseSignature`) ; une
  option déjà choisie `MAX_SAME_ANSWER` (2) fois sur la même pause n'est plus
  proposée ; items mis de côté ⇒ « livrer sans eux » recommandé avec la raison,
  une demande séparée par item suggérée.
- **Traces** : `system/pipeline_chef_pause`, `system/pipeline_chef_decision`
  (« ⚖ tranché par le chef : <option> — <raison> », frise `p.chefDecisions`
  de `turn-core.js`, `.jt-chef-decision`), notify `pipeline-chef-pause` ;
  `/api/pipeline-runs` : `pause.byChef`, aucun bouton (app Android comprise).
- La réponse automatique ne prend jamais une pause en attente du chef.
- Mise en service : `node scripts/pipeline-enforce.mjs tuning chefPauses on
  [<projet>]` (relu à chaque dispatch, pas de redémarrage ; `turn-core.js` :
  redémarrage pour le journal servi).
- Recette : `_test_chef_process_pauses.mjs` (rejeu des 4 pauses réelles).

## Moins de pauses : décisions du programme, tests demandés, délai sans réponse (0.202.0)

Décision utilisateur (2026-11-24) : « je retiens tout sauf le changement de modèle. a moins preuve
du contraire je ne crois pas que d'autres modèles fassent du aussi bon travail » (lot 3 de l'étude
du chef sur la lenteur). Trois leviers de `pipeline-tuning.mjs`, **coupés par défaut, figés dans
`run.json.tuning`** ; coupé = 0.201.0 exact. Mise en service : `node scripts/pipeline-enforce.mjs
tuning <levier> on [<projet>]`.

- `codePauses` (`codeDecision` de `process-pause.mjs`, appelé par `settleByCode` dans `pauseWith`,
  AVANT le relais au chef) : « prolonger » (au plus `NEAR_END_LEFT` = 3 points restants, ou liste
  juste au-dessus de la limite), « découper » (liste trop grosse), « confier au model » (livraison du
  programme ratée sans test en échec nommé). Une fois par signature de pause, `CODE_DECISIONS_MAX`
  (3) par exécution ; jamais le Routage ni une pause de décision utilisateur. Pause silencieuse
  (`finish({auto})` : result `auto_decision`, aucune question, `state.autoDecision` pending),
  `system/pipeline_code_decision`, compte rendu au chef (`pipeline-code-decision`), puis reprise
  détachée `dispatch.mjs <p> "<choix> <run>" --pipeline-resume <run> --decided-by code` (lancée
  APRÈS l'écriture de la pause ; elle attend le verrou de tour). **Ne pas ajouter de règle sans
  décision de l'utilisateur.**
- `testsAsked` (`scripts/test-scope.mjs`) : un test que la demande nomme (chemin, ou nom de fichier
  unique) et un fichier sous un dossier de tests qui ne déclare aucun test (`countTestCases` = 0)
  sortent de l'empreinte protégée de l'exécution (`testsNow`), annoncés à l'étape et au journal
  (`pipeline_tests_editable`). Jamais par mots-clés.
- `pauseTimeout` (`scripts/pause-timeout.mjs`, balayage du serveur 60 s par `run-index.mjs`) : pause
  sans réponse depuis `pauseTimeoutMin` (défaut 30, `tuning-values --pause-timeout-min N`, figé) ⇒
  tag `pause-timeout/<run>-<n>` (travail non commité compris), trace `pipeline_pause_timeout`,
  compte rendu au chef, reprise `--decided-by timeout --queue-if-busy`, une fois par pause
  (`logs/pause-timeout.json`, ce module seul). Exclus : `USER_ONLY_LIMITS` (autorisation, opération,
  doutes, points de montage et de maquette, attentes d'infrastructure), Routage, choix recommandé
  d'effet abandon / accept / deleteDoubts / test / model et `FORBIDDEN_KEYS` (réparer, réparé,
  validations…). Une décision du programme jamais reprise (10 min) est rattrapée par lui.
- La réponse automatique et les alertes du chef ignorent une pause dont la décision du programme est
  en cours. Redémarrage nécessaire pour le balayage du délai seulement.
- Recette : `_test_fewer_pauses.mjs`.

## Moins d'interruptions : étalement face à la limite de 5 h, maintenance quotidienne (0.203.0)

Même décision (2026-11-24), lot 5 : « je retiens tout sauf le changement de modèle ». Deux
interrupteurs de `model-routing.json`, **coupés par défaut** ; coupé = 0.202.0 exact.

- **Étalement** (`scripts/usage-budget.mjs`, bloc `usageBudget`, `pipeline-enforce.mjs usage-budget
  on|off [--max-heavy N] [--defer-at P] [--defer-low-at P] [--week-defer-at P] [--week-defer-low-at P]`, relu à chaque dispatch) : chaque tour Claude
  note l'utilisation de la fenêtre de 5 h donnée par le CLI (`rate_limit_event`, `logs/claude-usage.json`) ;
  une exécution lourde (tout pipeline sauf `LIGHT_PIPELINES`) s'inscrit dans `logs/heavy-turns/`. Avant une
  nouvelle exécution (`budgetGate` de `dispatch.mjs`, dès que le pipeline est connu) : priorité selon qui
  l'a lancée (`taskPriority` : utilisateur direct, réponse à une pause ou une question, chef = `urgent`,
  jamais reportée ; `LOW_SOURCES` = fond ; sinon `normal`). « Chef = urgent » vise les tours du chef
  lui-même : une tâche qu'il lance depuis son tour (`TURN_OF_CHEF`, même sans `--source`) est `normal`,
  et son entrée de file garde `source: chef` ; tâche lourde normale reportée au-delà de
  `maxHeavy` (3) tours lourds ou dès `deferAt` (85 %) de la fenêtre, tâche de fond dès `deferLowAt` (70 %).
  Reportée = remise en tête de file, retenue `budget` (`queue-requeue.mjs`, jusqu'à `until`, 5 h au plus,
  jamais relâchée par un result) ; seulement une tâche lancée par la file, `--queue-if-busy` ou un tour
  du chef (jamais dans un couloir ≥ 1). **Entre deux étapes** (2026-11-28) : la priorité d'une exécution
  lourde non urgente est gardée dans son état (`budgetPriority`) ; avant chaque étape, le moteur relit la
  fenêtre (`stepDecision` : seuil seul, jamais le plafond, la place est déjà prise) et, au-delà du seuil,
  met l'exécution de côté comme une limite (`budgetStepHold`, cause `budget` d'`infra-retry.mjs` : aucune
  question, relance juste après la réinitialisation, jamais de signal de limite Claude). « continuer » avant
  l'heure de relance lève le contrôle pour cette exécution (`budgetResumedEarly`).
  **Décision du 2026-11-28** (« oui » aux trois points) : (1) une tâche du chef **hors pipeline**
  (`--hors-pipeline`, lancée depuis son tour ou relancée par la file avec `source: chef`) passe le même
  contrôle, comme une exécution lourde (`BYPASS_PIPELINE`, inscrite dans `logs/heavy-turns/`) ; l'entrée
  de file garde son `--hors-pipeline` ; demande directe de l'utilisateur, réponse à une pause et
  `[CHEF_ANSWER]` jamais reportées. (2) Seuils de la prod réglés par le chef : `deferAt` 75, `deferLowAt`
  60 (les défauts du code restent 85/70, le réglage l'emporte, au lancement comme entre deux étapes).
  (3) **Fenêtre de la semaine** : `unifiedWindows.seven_day` (ou un avertissement `seven_day`) est noté
  dans `claude-usage.json` (champ `sevenDay`, le même que la jauge de la barre du haut ; un relevé d'une fenêtre garde celui de l'autre) ; tâche de
  fond reportée dès `weekDeferLowAt` (80 %), normale lourde dès `weekDeferAt` (90 %),
  `--week-defer-at P` / `--week-defer-low-at P` ; motif de retenue `week`, nouveau contrôle 5 h au plus
  tard (la réinitialisation peut être à plusieurs jours) ; compte aussi entre deux étapes. Recette :
  `_test_budget_week_bypass.mjs`. Jamais par mots-clés. **Une seule liste des voies légères et des sources de fond : `usage-budget.mjs`.**
- **Maintenance** (`scripts/fleet-maintenance.mjs`, bloc `fleetMaintenance`, `pipeline-enforce.mjs
  fleet-maintenance on|off [--loose-max N]`) : vérifiée toutes les heures par le serveur
  (`ORCH_FLEET_MAINTENANCE_SWEEP_MS`), lancée détachée une fois par jour : `git gc` des dépôts de plus de
  `looseMax` (2000) objets non regroupés (jamais pendant un tour du musicien ni quand git travaille :
  « reporté ») ; navigateurs orphelins (`reapOrphanBrowsers`) ; processus qui nomment le dossier privé
  `%TEMP%\orch-cmd-*` d'une commande de tests dont le lanceur est mort (`owner.json`, écrit par
  `test-process.mjs`) ou, sans propriétaire, vieux de 6 h — rien d'autre n'est tué ; rapport au chef
  (source `supervision`) seulement s'il y a quelque chose. Essai : `run --dry-run`.
  **Sauvegarde de la mémoire du chef** (demande du 2026-12-16, `scripts/chef-memory-backup.mjs`) : étape
  du même passage, active seulement si `fleetMaintenance.chefMemoryBackup` est vrai (absent = coupée) et la
  maintenance allumée ; jamais en essai (`--dry-run`). Silencieuse si elle réussit (`committed` /
  `unchanged`) ; si elle échoue, le rapport au chef ajoute une ligne avec le code de cause
  (`not-private`, `secret`, `push-failed`, `backup-crashed`…) et les noms de fichiers, jamais une valeur
  de secret ni l'erreur brute, et le reste du passage se fait quand même. Allumer :
  `node scripts/fleet-maintenance.mjs chef-backup on` ; couper : `node scripts/fleet-maintenance.mjs
  chef-backup off`. Initialisation (une fois, avant d’allumer) :
  `node scripts/chef-memory-backup.mjs init --before <copie>` ; reprise après un échec ou un arrêt :
  la même commande avec `--resume`. Tant qu’elle n’est pas terminée, la sauvegarde rend la cause
  `init-incomplete`, que la maintenance quotidienne rapporte (remède : relancer `init` avec `--resume`).
  Recette : `_test_fleet_maintenance_chef_backup.mjs`, `_test_chef_memory_hardening.mjs`.
  **Passe quotidienne sur la mémoire du chef** (demande du 2026-12-16, `scripts/chef-memory-pass.mjs`) :
  étape du même passage, avant la sauvegarde, active seulement si `fleetMaintenance.chefMemoryPass` est
  vrai (`fleet-maintenance.mjs chef-pass on|off`, absent = coupée), jamais en essai ni pendant un tour du
  chef (la passe du jour est alors sautée). Modèle : case `kg.entretien` de la page Models (Claude
  seulement). Périmètre : les notes `memory/*.md`, `ETAT_COURANT.md` et son archive. Le modèle propose,
  le programme contrôle (périmètre, note disparue, lien mort nouveau, index, citations, texte archivé mot
  pour mot), écrit entre deux commits du dépôt privé, et ne touche à rien au moindre refus ou si un
  fichier a changé pendant l’appel. Rien de nouveau : aucun appel. Au chef : une ligne s’il y a un
  changement, un doute ou un refus. Trace et coût : `logs/chef-memory-pass.ndjson`. Elle attend que le
  dépôt soit initialisé (`repo-not-initialised`). Passe à la main : `node scripts/chef-memory-pass.mjs run`.
  Recette : `_test_chef_memory_pass.mjs`.
- **Survie des tours aux redémarrages** (`scripts/restart-survival-check.mjs`, lecture seule, `--root
  <orchestrateur>`) : tours qui ont traversé un vrai redémarrage, finis et lus / en cours / muets ; inclus
  dans le rapport quotidien. **Au 2026-11-24, aucun redémarrage servi par ≥ 0.199.0 n'a eu lieu pendant un
  tour** : non prouvé en prod, le premier bond qui redémarre sans attendre le dira.
- Redémarrage nécessaire (balayage de maintenance, retenue `budget` de la file) ; `dispatch.mjs` est actif
  tout de suite (un serveur plus ancien refuse la retenue : la tâche tourne comme avant).
- Recette : `_test_less_interruptions.mjs`.

## Orphelines closes d'office : « abandonnée — orpheline » (0.239.0)

Signalement (2026-11-30) : « J'ai toujours [projet] qui clignote avec Ta décision » — exécutions en
pause depuis des jours ou des semaines, processus mort, « ❓ TA DÉCISION » sur les cartes ; une
exécution au couloir libéré ne pouvait pas être close par « abandonner » (refus 65).

- **Règle** (`closeStaleRuns` / `staleOrphanRuns` de `scripts/close-run.mjs`) : une exécution en
  pause que personne ne tient depuis `STALE_PAUSE_DAYS` (7 j, `ORCH_STALE_PAUSE_DAYS`) — âge =
  plus récent de `updatedAt`, `orphaned.at`, `endedAt`, `createdAt` — est close
  `abandonedBy: 'orpheline'`, `closed.orphan`, `closed.work`. Personne ne la tient : processus
  mort (`holderAlive` : un pid vivant démarré APRÈS la pause est un pid réutilisé, vu en prod sur
  deux exécutions d'octobre), couloir qui ne la tient plus (`laneHold` d'`infra-retry.mjs` ≠
  `waiting` / `closing`), aucune reprise en file (`pipelineResume` ou prompt qui la cite), aucune
  relance d'infrastructure inscrite (sauf couloir libéré). Laissées : avec leur raison.
- **Jamais toucher au travail** : aucun `unfoldBatch`, aucune commande git d'écriture ; la branche
  du couloir est gardée et décrite (`workOf` : existe, sommet, commits absents de la branche
  d'intégration ; copie principale : items livrés). `worth` = branche avec des commits non
  intégrés : citée au chef comme travail qui mérite peut-être une reprise.
- **Où** : le balayage `orphans` du serveur (`sweep-worker.mjs`, toutes les minutes, avec `root`)
  ; un avis au chef (source `supervision`, `staleNoticeText`) par passage qui clôt quelque chose.
  Redémarrage nécessaire pour le balayage.
- **À la main** (actif tout de suite) : `node scripts/close-run.mjs <run> [<run>…] --orphan --by
  chef` ; `node scripts/close-run.mjs --stale [--days N] [--dry-run]` (essai : rien n'est écrit,
  lisible sur une autre racine par `DISPATCH_ROOT_FOR_TESTS`). `dispatch.mjs <p> "abandonner"
  --pipeline-resume <run>` sur un couloir libéré clôt l'exécution (code 0) au lieu du refus 65.
- Couloir qui tient encore la tâche (`input`) : jamais clos par la règle (« abandonner » avec
  `--lane k`, qui libère le couloir).
- Recette : `_test_stale_orphan_runs.mjs`.

## Relais des réponses du chef : chaque pause, rien d'autre (0.137.0)

Signalement (2026-10-22) : « psyProfile ne semble pas avancer » (2ᵉ et 3ᵉ
réponses du chef aux pauses d'une même exécution jamais appliquées, réponses
du chef à l'utilisateur relayées au musicien → Discussions parasites).

- **Relais** (`scripts/chef-relay.mjs`, `chefAnswerRelay`, appelé par
  `maybeRelayChefAnswer`) : un `result` du chef n'est relayé que si le
  `user_prompt` qui a OUVERT ce tour (même `orch_turn` ; sans lui, le dernier
  message non sourcé) porte `[NEEDS_CHEF_INPUT_FROM:…]` ; une fois par
  ouverture (`turn:<orch_turn>`). **Jamais la clé `session_id:num_turns`** :
  `num_turns` compte les tours d'UN appel `claude -p`, toutes les réponses
  courtes d'une même session avaient la même.
- Le texte relayé nomme ce qu'il tranche : `[RELAIS: pause <run> n° <n>]`
  (question qui commence par `[<run> · pause <n>]`) ou `[RELAIS: question]`.
  `dispatch.mjs` : `chefPauseTarget` (cette pause seulement, revérifiée après
  le verrou de tour) ; pause déjà tranchée ou remplacée ⇒
  `system/pipeline_chef_answer_stale`, sortie 0, aucun tour ; `question` ⇒
  jamais une réponse de pause (ni « oui » qui reprend). Sans ligne (ancien
  serveur) : règle 0.133.0.
- **Exécution citée** (`citedPausedRun`) : une réponse de menu qui cite une
  exécution en pause du projet lui répond, même si une exécution plus récente
  occupe la copie principale ; du chef (son tour, `--source chef`) à une pause
  qui l'attend, avec une de ses options (aussi par `--pipeline-resume`) =
  décision du chef. « accepter » / « tout supprimer » avec l'exécution nommée.
- **Réponse non appliquée sous 2 min** (`unappliedChefAnswers`, balayage du
  serveur, `ORCH_CHEF_ANSWER_WATCH_MS` / `ORCH_CHEF_ANSWER_GRACE_MS`) : ticket
  `decision` au chef (`unappliedText` : pause, réponse, commande
  `--pipeline-resume`), une fois par pause, et
  `system/pipeline_chef_answer_unapplied` dans le journal du musicien. Jamais
  à l'utilisateur.
  **Réponse en file** (défaut vu les 26-27/10) : si l'entrée `pipelineResume` =
  l'exécution attend dans `logs/queue/<projet>.json` (`queued`), le message dit
  « appliquée, en file », sans marqueur `NEEDS_CHEF_INPUT_FROM` ni « Réponds de
  nouveau » (plus de doublons en file) ; clé d'alerte propre (`run:n:queued:id`) :
  si l'entrée disparaît sans que la pause soit tranchée, la pause est de nouveau
  signalée comme non appliquée.
  **Relais par la file** (0.231.1, cause de la 1re réponse « non appliquée » du 2026-11-24) : le relais
  (`maybeRelayChefAnswer`) avait trouvé le couloir 0 pris 4 s plus tôt et attendait sur place (pas de
  `--queue-if-busy`), invisible pour le balayage, d'où l'alerte et une seconde réponse appliquée à la
  main. Il est lancé avec `queueIfBusy` (→ `--queue-if-busy`) ; `queuedAnswer` reconnaît aussi une
  entrée dont le texte porte `[RELAIS: pause <run> n° <n>]` (`relayTag`). Test :
  `_test_chef_pause_deadlocks.mjs` (3b).
- Redémarrage nécessaire (relais, balayage) ; `dispatch.mjs` est actif tout de
  suite. Recette : `_test_chef_pause_relay.mjs`.

## Alertes du chef (0.138.0)

Demande (2026-10-22) : « la non régression est en erreur. tu gères
automatiquement ? je ne te vois pas reprendre la main ».

- `scripts/chef-alerts.mjs`, balayage du serveur (`ORCH_CHEF_ALERTS_SWEEP_MS`,
  30 s) : un ticket `[ALERTE n=…]` de la file de direction (classe
  `decision`, entrée observée `alerte-chef`) pour (1) une non-régression KO,
  en erreur ou interrompue sans bilan d'un projet (`regressionDirsOf` : projet,
  id, suites KO, lanceur, relance ou tour en cours qui la traite) ; (2) une
  pause de PROCESSUS non transmise au chef (`pauseFamily`, ni `chefPause`
  pending, ni rappel au chef : ceux-là le réveillent déjà) ; (3) un musicien
  en cours sans progrès depuis `stallMin` (10 min) ou au PID mort alors qu'il
  est « en cours » (`scanProject`, chef et slots exclus).
- **Une fois par événement** (clé stable, `logs/chef-alerts.json`, survit au
  redémarrage ; journal `logs/chef-alerts.ndjson`) ; en attente pendant un tour
  du chef ou une file non vide, puis UN ticket pour tout ce qui attend ;
  blocage ou pause résolus entre-temps retirés ; 6 réveils par heure au plus.
- **Interrupteur** `chefAlerts` de `model-routing.json` : `node
  scripts/pipeline-enforce.mjs chef-alerts on|off [--stall-min N]`, relu à
  chaque balayage, coupé par défaut, `since` figé à l'activation, coupé = rien
  lu, rien écrit ; `off --all` le coupe. Redémarrage nécessaire (balayage).
- Recettes : `_test_chef_alerts.mjs`, HTTP `chef-alerts`.

## Le rappel appartient à l'exécution (0.136.0)

Demande (2026-10-22) : « peut-on le mettre dans le code à la place ou en plus
de ta mémoire ? » (pauses d'une exécution lancée par le chef qui ne le
réveillaient plus après une reprise).

- `runCallback` (moteur) : le `callback` de `run.json` sert à **toute** reprise
  (`runPipeline`, `answerPausedRun`), quel qu'en soit l'auteur ; un
  `--callback` explicite prime et devient celui de l'exécution.
- `CHEF_RESUME_CALLBACK` (`dispatch.mjs`) : une reprise lancée depuis le tour du
  chef (`ORCH_TURN_PROJECT`), avec `--source chef` ou par `[CHEF_ANSWER]` porte
  le rappel au chef, même oublié ; une reprise du chef mise en file aussi.
- `awaitedWake` (`fleet-status-core.mjs`, pump du serveur) : une exécution en
  pause attendue par le chef le réveille, pause pour l'utilisateur comprise
  (« ⇄ exécution en pause — attend ta décision ») ; la question d'un tour
  ordinaire ne le réveille toujours pas. Redémarrage nécessaire pour ce point.
- Recettes : `_test_run_callback.mjs`, HTTP `pipeline-pause-wake`.
