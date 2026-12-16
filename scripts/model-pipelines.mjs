// ============================================================================
// scripts/model-pipelines.mjs — les pipelines de la vue « Models par tâche »
// ============================================================================
//
// Données pures (0.40.0 ; 14 depuis 0.110.0, 16 depuis la phase 1 des pipelines) : pipelines, chacun une suite d'étapes dans
// l'ordre, avec ses boucles et ses retours. Une étape (ou une variante) est
// une « case » à laquelle on assigne un model.
//
// Le dépôt est public : les exemples décrivent le fleet SANS nommer les projets
// privés (l'orchestrateur lui-même est public et sert d'exemple à volonté).
//
// `need` = ce que l'étape exige :
//   llm   : 'text' | 'vision' | 'image-gen' | 'audio-in' | 'audio-out' |
//           'video-in' | null (aucun LLM ne convient seul)
//   local : capacités d'outil local acceptées (voir LOCAL_TOOLS)
// Une variante sans `need` hérite de celui de son étape.
// ============================================================================

export const CAPS = {
  text:        'texte / code (agent avec outils)',
  vision:      'lecture d’images (vision)',
  'image-gen': 'génération d’images',
  'audio-in':  'écoute / transcription (audio en entrée)',
  'audio-out': 'synthèse vocale (audio en sortie)',
  'video-in':  'lecture de vidéo',
  'voice-live': 'dialogue vocal temps réel (Atelier vocal)',
};

// Outils locaux connus. `bin` = exécutable cherché dans le PATH, `py` = module
// Python, `always` = intégré (navigateur, Windows). Seuls les outils réellement
// présents sont sélectionnables.
export const LOCAL_TOOLS = [
  { id: 'ffmpeg',         label: 'ffmpeg',                     bin: 'ffmpeg',      caps: ['video-edit', 'audio-proc', 'capture', 'thumbnails', 'scene-detect', 'subtitles'] },
  { id: 'ffprobe',        label: 'ffprobe',                    bin: 'ffprobe',     caps: ['media-check'] },
  { id: 'yt-dlp',         label: 'yt-dlp',                     bin: 'yt-dlp',      caps: ['acquire'] },
  { id: 'whisper',        label: 'Whisper local (openai-whisper)', bin: 'whisper', caps: ['stt', 'subtitles'] },
  { id: 'faster-whisper', label: 'faster-whisper',             py: 'faster_whisper', caps: ['stt', 'subtitles'] },
  { id: 'whisper-cpp',    label: 'whisper.cpp',                bin: 'whisper-cli', caps: ['stt', 'subtitles'] },
  { id: 'tesseract',      label: 'Tesseract (OCR)',            bin: 'tesseract',   caps: ['ocr'] },
  { id: 'pillow',         label: 'Pillow (Python)',            py: 'PIL',          caps: ['image-proc', 'thumbnails'] },
  { id: 'opencv',         label: 'OpenCV (Python)',            py: 'cv2',          caps: ['image-proc', 'thumbnails', 'scene-detect'] },
  { id: 'imagemagick',    label: 'ImageMagick',                bin: 'magick',      caps: ['image-proc', 'thumbnails'] },
  { id: 'piper',          label: 'Piper (TTS local)',          bin: 'piper',       caps: ['tts'] },
  { id: 'espeak-ng',      label: 'eSpeak NG',                  bin: 'espeak-ng',   caps: ['tts'] },
  { id: 'web-speech',     label: 'Synthèse vocale du navigateur (Web Speech, celle du dashboard)', always: true, caps: ['tts'] },
  { id: 'windows-sapi',   label: 'Windows SAPI (System.Speech)', always: 'win32', caps: ['tts'] },
  { id: 'sox',            label: 'SoX',                        bin: 'sox',         caps: ['audio-proc'] },
  { id: 'demucs',         label: 'Demucs (séparation de sources)', bin: 'demucs',  caps: ['audio-sep'] },
  { id: 'jiwer',          label: 'jiwer (calcul du WER)',      py: 'jiwer',        caps: ['wer'] },
];

const T = { llm: 'text', local: [] };

export const PIPELINES = [
  // ── 1. Développement ──────────────────────────────────────────────────────
  {
    id: 'dev', label: 'Développement', icon: '⚙',
    purpose: 'Écrire ou corriger du code par le TDD canonique de Kent Beck : une liste de tests, puis un test à la fois, rouge → vert → refactor.',
    when: 'Toute modification de code d’un projet : nouvelle fonctionnalité, correction de bug, évolution.',
    source: { label: 'Canon TDD — Kent Beck', url: 'https://newsletter.kentbeck.com/p/canon-tdd' },
    variantsInfo: [
      { label: 'Bugfix', text: 'l’étape 4a commence par un test qui reproduit le bug (il doit échouer pour la bonne raison).' },
      { label: 'Spike', text: 'exploration jetable hors TDD quand on ne sait pas encore comment faire ; on jette le code et on revient à l’étape 3.' },
    ],
    advice: [
      'Conseil : faire écrire la liste de tests (3) et les tests (4a) par un model différent de celui qui écrit le code (4b) — la preuve reste indépendante.',
      // 0.180.0 (user request 2026-11-14): one definition, two uses: the Development CALLS the Interface pipeline.
      'Interface : quand la fonctionnalité ajoute ou change des écrans, le Développement appelle les étapes du pipeline Interface (maquette de tous les écrans validée avant le code, écrans réalisés parcours par parcours après les tests de comportement, revue visuelle sur captures avant de livrer). Ses models et ses prompts se règlent une seule fois, dans l’onglet Interface.',
    ],
    flow: [
      { id: 'comprendre', n: '1', title: 'Comprendre', what: 'Lire le code existant et les logs avant de toucher à quoi que ce soit.',
        example: 'Lire server.js et les logs d’un musicien pour comprendre pourquoi une demande d’autorisation revenait.',
        variants: [
          { id: 'codebase', label: 'Étude de codebase', what: 'Cartographier modules, conventions, points d’entrée.' },
          { id: 'logs', label: 'Analyse de logs / crash', what: 'Lire traces et journaux pour trouver la cause.' },
        ] },
      { id: 'concevoir', n: '2', title: 'Concevoir', what: 'Choisir la structure et découper le travail en étapes vérifiables.',
        example: 'Décider de mettre les choix de models dans un fichier dédié plutôt que dans config.json, partagé par plusieurs chefs.',
        variants: [
          { id: 'architecture', label: 'Architecture / conception', what: 'Modules, compromis, contrats entre composants.' },
          { id: 'plan', label: 'Plan d’implémentation', what: 'Étapes ordonnées, livrables, critères de réussite.' },
        ] },
      { id: 'spike', n: 'S', title: 'Spike (exploration jetable)', optional: 'conditionnel',
        what: 'Seulement si l’on ne sait pas encore comment faire : un essai rapide, hors TDD, puis on le jette.',
        example: 'Vérifier en cinq minutes qu’un endpoint public liste bien les models sans clé avant de concevoir le catalogue.',
        returns: [{ to: 'liste-tests', label: 'on jette l’essai, retour à 3' }] },
      { id: 'liste-tests', n: '3', title: 'Liste de tests',
        what: 'Écrire les comportements attendus et les critères d’acceptation, sans aucune décision d’implémentation.',
        example: '« la vue montre 13 onglets », « un choix est relu après rechargement », « OpenRouter est grisé sans clé ».',
        advice: 'Conseil : un model différent de celui de 4b.' },
      { kind: 'loop', id: 'tdd', n: '4', title: 'Boucle TDD — un test à la fois',
        what: 'On prend UN item de la liste et on fait le cycle complet ; on recommence tant que la liste n’est pas vide.',
        back: { from: 'refactor', to: 'rouge', label: 'test suivant tant que la liste n’est pas vide' },
        steps: [
          { id: 'rouge', n: '4a', title: 'Rouge', what: 'Écrire UN test et vérifier qu’il échoue, pour la bonne raison.',
            example: 'Un parcours navigateur qui attend 13 onglets alors que la vue n’en a que 6 → il échoue.',
            advice: 'Conseil : un model différent de celui de 4b (indépendance de la preuve).',
            variants: [
              { id: 'comportement', label: 'Nouveau comportement', what: 'Le test décrit ce qui doit exister.' },
              { id: 'bugfix', label: 'Bugfix : reproduire le bug', what: 'Le test reproduit le bug signalé avant toute correction.' },
            ] },
          { id: 'vert', n: '4b', title: 'Vert', what: 'Écrire le code minimal qui fait passer ce test ET tous les autres.',
            example: 'Ajouter juste ce qu’il faut à models.js pour afficher les onglets.',
            variants: [
              { id: 'simple', label: 'Feature simple', what: 'Ajout localisé, bien délimité.' },
              { id: 'complexe', label: 'Feature complexe', what: 'Plusieurs modules ou un algorithme délicat.' },
              { id: 'mecanique', label: 'Edits mécaniques', what: 'Renommages, remplacements en série.' },
              { id: 'refactoring', label: 'Refactoring', what: 'Restructurer sans changer le comportement.' },
              { id: 'migration', label: 'Migration', what: 'Changer de version, de bibliothèque ou de format.' },
            ] },
          { id: 'refactor', n: '4c', title: 'Refactor', optional: 'optionnel',
            what: 'Nettoyer le code maintenant que les tests protègent, sans changer le comportement.',
            example: 'Factoriser la construction des menus déroulants une fois les tests verts.' },
        ] },
      { id: 'relecture-tests', n: 'T', title: 'Relecture des tests', optional: 'conditionnel',
        what: 'Seulement si des tests existants dépendent du changement : lire le diff et ces tests, lister ceux qui sont probablement périmés. Le programme les exécute ensuite, puis une seule passe les corrige avant la vérification. Case vide : claude-sonnet-5-5.',
        example: '« test/accueil : attend encore l’ancien message de bienvenue ».' },
      { id: 'revue', n: '5', title: 'Revue', what: 'Relire le changement : défauts, sécurité, second avis.',
        example: 'Relire la route PUT /api/model-routing : validation des entrées, aucune clé exposée.',
        returns: [{ to: 'tdd', label: 'problème trouvé → nouvel item dans la liste → retour à 4' }],
        variants: [
          { id: 'code', label: 'Revue de code', what: 'Défauts, lisibilité, cohérence.' },
          { id: 'securite', label: 'Revue sécurité', what: 'Injection, secrets, droits.' },
          { id: 'second-avis', label: 'Second avis / contradiction', what: 'Un autre model conteste les conclusions.' },
        ] },
      { id: 'livrer', n: '6', title: 'Livrer', what: 'Commit, build, déploiement et vérification sur l’appareil ou de bout en bout.',
        example: 'Commit, tag, push, puis copy-build.mjs pour publier l’APK de l’app compagnon.',
        variants: [
          { id: 'git', label: 'Opérations git', what: 'Commits, tags, branches, conflits.' },
          { id: 'build', label: 'Build / déploiement', what: 'Compiler, publier, déployer.' },
          { id: 'device', label: 'Vérif device / E2E', what: 'Téléphone, navigateur, parcours de bout en bout.' },
        ] },
      { id: 'documenter', n: '7', title: 'Documenter', what: 'Mettre à jour la doc, le CHANGELOG, et rendre compte.',
        example: 'Entrée CHANGELOG, section de CLAUDE.md, résumé au chef par notify.mjs --file.',
        variants: [
          { id: 'docs', label: 'Documentation technique', what: 'README, guides, CLAUDE.md.' },
          { id: 'changelog', label: 'CHANGELOG', what: 'Entrée Keep a Changelog de la version.' },
          { id: 'rapport', label: 'Rapport / synthèse', what: 'Résumé pour décider.' },
        ] },
    ],
  },

  // ── 2. Discussion ─────────────────────────────────────────────────────────
  {
    id: 'discussion', label: 'Discussion', icon: '💬',
    purpose: 'Répondre à une question, réfléchir, conseiller — sans rien modifier.',
    when: 'Une question ou une réflexion qui n’appelle pas (encore) de modification : « pourquoi… ? », « que ferais-tu ? ».',
    flow: [
      { id: 'comprendre', n: '1', title: 'Comprendre la question', what: 'Reformuler la question et ce qui est réellement attendu.',
        example: '« mode discussion » n’était pas défini : lister les interprétations possibles.' },
      { id: 'rechercher', n: '2', title: 'Rechercher', what: 'Lire le code, les docs ou le web — en lecture seule.',
        example: 'Lire l’aide de la CLI claude pour vérifier qu’un drapeau existe.' },
      { id: 'repondre', n: '3', title: 'Répondre', what: 'Une réponse directe, argumentée, avec une recommandation.',
        example: 'Le plan du mode discussion : interprétations, recommandation, questions.' },
      { id: 'verifier', n: 'V', title: 'Vérifier (constats et preuves)', optional: 'variante « vérification »',
        what: 'Pour « vérifie que… », « compare… » : chaque constat avec ce qui a été observé, sa preuve (fichier lu, commande lancée, URL consultée) et son verdict ; l’orchestrateur vérifie chaque preuve dans le journal du tour.',
        example: '« Vérifie que la prod est bien en v0.120.0 » → constat « vrai », preuve : la sortie de git describe.' },
      { id: 'tache', n: '4', title: 'Transformer en tâche', optional: 'sur confirmation',
        what: 'Seulement si l’utilisateur le confirme : la discussion devient une tâche.',
        example: 'Le plan validé devient une demande de développement confiée au chef.',
        ref: { pipeline: 'routage', label: 'passe au pipeline Routage (le chef dispatche)' } },
    ],
  },

  // ── 3. Routage ────────────────────────────────────────────────────────────
  {
    id: 'routage', label: 'Routage (chef)', icon: '♛',
    purpose: 'Ce que fait le chef : comprendre une demande, la découper, choisir qui la fait et avec quel model, suivre, rendre compte.',
    when: 'Toute demande adressée au chef.',
    flow: [
      { id: 'chef', n: 'v3', title: 'Tour unique du chef (Routage v3)', what: 'UN appel remplace Lire, Comprendre, Découper et Rapporter : le chef répond en prose et termine par un plan typé (tâches, actions typées, reprises explicites) que le code répare pour la forme. En ombre tant que la bascule n’est pas décidée (chef-shadow) : aucun effet. Décision 2 : claude-sonnet-5-5.',
        example: '« corrige le bug puis pousse » → une réponse et un plan {tâche a, tâche b après a}, en un seul appel.' },
      { id: 'lire', n: '1', title: 'Lire et comprendre la demande', what: 'Lire la demande dans son contexte, puis en comprendre le sens global (suite d’une question, nouvelles tâches, réponse directe, ou question à poser) — sans choisir de pipeline.',
        example: '« ajoute du travail sur images, vidéos, sons » → trois pipelines de plus.' },
      { id: 'decomposer', n: '2', title: 'Découper en tâches', what: 'Découper en tâches unitaires : un projet et une seule nature de travail chacune.',
        example: '« corrige le bug puis pousse et tague » → une tâche de développement, une tâche de maintenance.' },
      { id: 'classifier', n: '3', title: 'Classer chaque tâche', what: 'Choisir le pipeline de CHAQUE tâche, à part (un appel au model par tâche) ; une tâche ambiguë devient une question.',
        example: 'Une demande d’interface → pipeline Développement.' },
      { id: 'affecter', n: '4', title: 'Affecter un model', what: 'Choisir le model de chaque tâche — c’est le rôle de ce tableau.',
        example: 'Opus pour concevoir, Sonnet pour coder, un autre model pour le second avis.',
        outil: { by: 'Programme de l’orchestrateur', why: 'Il relit les models choisis sur cette page pour chaque tâche et les écrit dans le plan : aucun model n’est appelé.' } },
      { id: 'dispatcher', n: '5', title: 'Dispatcher', what: 'Lancer le tour du musicien (dispatch.mjs), avec callback.',
        example: 'dispatch.mjs orchestrateur --callback chef.',
        outil: { by: 'Programme de l’orchestrateur (dispatch.mjs)', why: 'Il lance chaque tâche chez son musicien ; le model qui travaille est celui de la tâche, jamais un model de cette étape.' } },
      { id: 'superviser', n: '6', title: 'Superviser', what: 'Suivre les tours, débloquer une question, arrêter un tour bloqué.',
        example: 'fleet-status, puis kill-stalled après avoir demandé un état d’avancement.',
        returns: [{ to: 'dispatcher', label: 'relance ou réponse à une question → nouveau dispatch' }] },
      { id: 'callback', n: '7', title: 'Callback', what: 'Recevoir le résumé du musicien en fin de tour.',
        example: 'Le résumé arrive par notify.mjs --file et réveille le chef.' },
      { id: 'rapporter', n: '8', title: 'Rapporter', what: 'Synthèse claire pour l’utilisateur, projet nommé.',
        example: '« orchestrateur v0.40.0 : 13 onglets, tests verts, redémarrage nécessaire ».' },
    ],
  },

  // ── 4. Incident ───────────────────────────────────────────────────────────
  {
    id: 'incident', label: 'Incident', icon: '🚨',
    purpose: 'Réagir à une panne ou à un comportement anormal : limiter les dégâts d’abord, comprendre ensuite, corriger, puis en tirer la leçon.',
    when: 'Quelque chose casse en usage réel : serveur qui tombe, build cassé, données abîmées.',
    flow: [
      { id: 'detecter', n: '1', title: 'Détecter', what: 'Remarquer le problème : alerte, symptôme, signalement.',
        example: 'Le dashboard affiche « processus perdu » pour un musicien.' },
      { id: 'evaluer', n: '2', title: 'Évaluer l’impact', what: 'Qui est touché, depuis quand, quelle urgence.',
        example: 'Un seul musicien ou toute la flotte ? Le serveur répond-il encore ?' },
      { id: 'contenir', n: '3', title: 'Contenir', what: 'Arrêter les dégâts : arrêt d’un tour, retour arrière par tag.',
        example: 'git revert jusqu’au tag pre-… puis redémarrage par le chef.' },
      { id: 'diagnostiquer', n: '4', title: 'Diagnostiquer', what: 'Trouver la cause réelle.',
        example: 'Le « crash » serveur était un watchdog qui tuait un serveur seulement lent.',
        variants: [
          { id: 'simple', label: 'Debug simple', what: 'Reproductible, cause probable évidente.' },
          { id: 'difficile', label: 'Debug difficile', what: 'Intermittent, concurrence, cause inconnue.' },
        ] },
      { id: 'corriger', n: '5', title: 'Corriger', what: 'La correction suit le pipeline Développement, variante Bugfix.',
        example: 'Test qui reproduit la limite de 2 Ko de notify, puis correction.',
        ref: { pipeline: 'dev', label: 'utilise le pipeline Développement (variante Bugfix)' } },
      { id: 'post-mortem', n: '6', title: 'Post-mortem', what: 'Écrire ce qui s’est passé et ce qui empêchera la récidive.',
        example: 'Section CLAUDE.md « faux crash serveur = watchdog tueur ».' },
    ],
  },

  // ── 5. Recherche ──────────────────────────────────────────────────────────
  {
    id: 'recherche', label: 'Recherche', icon: '🔎',
    purpose: 'Faire l’état de l’art d’un sujet, sources à l’appui.',
    when: 'Choisir une technologie, comparer des solutions, comprendre un domaine.',
    flow: [
      { id: 'cadrer', n: '1', title: 'Cadrer', what: 'La question précise, les critères, ce qui est hors sujet.',
        example: '« Quels models exposent de la génération d’image sans clé payante ? »' },
      { id: 'rechercher', n: '2', title: 'Rechercher (web et bases scientifiques)', what: 'Trouver les sources : docs officielles, articles, catalogues ; pour un sujet scientifique, les études réelles d’OpenAlex et Semantic Scholar, interrogées par l’orchestrateur.',
        example: 'Interroger les catalogues publics NVIDIA et OpenRouter.',
        variants: [
          { id: 'interne', label: 'Recherche interne', what: 'Sources : le dépôt et ses journaux seulement, sans le web (vérifié dans le journal du tour).' },
        ] },
      // 0.187.0: an empty case = no second researcher (it never inherits the project default).
      { id: 'rechercher-2', n: '2b', title: 'Second chercheur (optionnel)', what: 'Trouve des références en complément de l’étape 2 — jamais de rédaction. Case vide = étape sautée.',
        example: 'GPT-5.6 Sol (codex) cherche les études que la première recherche n’a pas trouvées.' },
      { id: 'lire', n: '3', title: 'Lire en profondeur', what: 'Lire réellement les sources retenues, pas seulement les titres.',
        example: 'Lire l’article Canon TDD de Kent Beck en entier.' },
      { id: 'recouper', n: '4', title: 'Recouper les sources', what: 'Confronter les sources ; écarter ce qui n’est pas confirmé. Chaque référence (DOI, titre, auteurs, année) est vérifiée par le code dans Crossref / OpenAlex : une référence introuvable bloque.',
        returns: [{ to: 'rechercher', label: 'contradiction ou trou → nouvelle recherche' }],
        example: 'Un model listé mais absent du catalogue réel est signalé, pas supposé.' },
      { id: 'synthetiser', n: '5', title: 'Synthétiser', what: 'Une synthèse qui permet de décider, avec les sources.',
        example: 'Tableau comparatif avec recommandation et liens.' },
    ],
  },

  // ── 6. Audit sécurité ─────────────────────────────────────────────────────
  {
    id: 'audit', label: 'Audit sécurité', icon: '🛡',
    purpose: 'Chercher les failles d’un projet de façon méthodique, avec un second regard indépendant.',
    when: 'Avant de rendre un dépôt public, après un changement sensible, périodiquement.',
    advice: ['Conseil : le second avis par une autre famille de model que la revue manuelle (Claude ↔ GPT ↔ autre) — elle ne partage pas les mêmes angles morts.'],
    flow: [
      { id: 'cartographier', n: '1', title: 'Cartographier', what: 'Surface d’attaque : routes, entrées, secrets, droits.',
        example: 'Lister les routes HTTP de server.js et le token gate.' },
      { id: 'scans', n: '2', title: 'Scans automatisés', what: 'Secrets, dépendances vulnérables, fichiers sensibles suivis.',
        example: 'gitleaks et _test_repo_hygiene avant de publier le dépôt.' },
      { id: 'revue-manuelle', n: '3', title: 'Revue manuelle', what: 'Lire le code sensible : injection, validation, chemins.',
        example: 'Vérifier qu’un identifiant de model ne peut pas sortir du fichier visé (../).' },
      { id: 'second-avis', n: '4', title: 'Second avis indépendant', what: 'Un autre model refait la revue sans voir les conclusions.',
        example: 'Une revue par GPT après une revue par Claude.',
        advice: 'Conseil : une autre famille de model que l’étape 3.' },
      { id: 'corriger', n: '5', title: 'Corriger', what: 'Corriger chaque faille confirmée.',
        example: 'Valider l’entrée côté serveur et ajouter le test qui le prouve.' },
      { id: 'reverifier', n: '6', title: 'Re-vérifier', what: 'Rejouer scans et revue sur la correction.',
        returns: [{ to: 'corriger', label: 'faille encore présente → retour à 5' }],
        example: 'Relancer gitleaks et les tests après correction.' },
    ],
  },

  // ── 7. Maintenance ────────────────────────────────────────────────────────
  {
    id: 'maintenance', label: 'Maintenance', icon: '🧹',
    purpose: 'Garder les projets sains sans ajouter de fonctionnalité.',
    when: 'Entretien périodique du CODE, ou quand la dette ralentit le travail (dépendances, historique git, tests instables, dette technique). Pas le rangement de documents ou des fichiers d’une réunion.',
    flow: [
      { id: 'dependances', n: '1', title: 'Mise à jour des dépendances', what: 'Monter les versions, lire les changements cassants, retester.',
        example: 'Monter playwright-core puis rejouer la non-régression.' },
      { id: 'historique', n: '2', title: 'Nettoyage d’historique', what: 'Retirer de git ce qui n’aurait pas dû y être.',
        example: 'filter-repo pour sortir config.json et les captures de l’historique public.' },
      { id: 'tests-instables', n: '3', title: 'Tests instables', what: 'Trouver pourquoi un test échoue parfois et le fiabiliser.',
        example: 'Un parcours navigateur dépendant du défilement automatique.' },
      { id: 'dette', n: '4', title: 'Dette technique', what: 'Rembourser la dette la plus coûteuse en premier.',
        example: 'server.js importe des fichiers non versionnés : les versionner.' },
    ],
  },

  // ── 8. Nouveau projet ─────────────────────────────────────────────────────
  {
    id: 'nouveau', label: 'Nouveau projet', icon: '✚',
    purpose: 'Démarrer un projet prêt à tourner : cadré, avec ses règles de flotte, puis un MVP.',
    when: 'Création d’un nouveau projet dans I:\\Dev.',
    flow: [
      { id: 'cadrage', n: '1', title: 'Cadrage', what: 'But, utilisateurs, périmètre du MVP, contraintes.',
        example: 'Une app Android compagnon : ce qu’elle montre, sur quel téléphone.' },
      { id: 'squelette', n: '2', title: 'Squelette', what: 'Version, CHANGELOG, USER_REQUIREMENTS, suite de tests, droits.',
        example: 'new-project.mjs : modèle copié, settings.json et confiance posés.' },
      { id: 'mvp', n: '3', title: 'MVP', what: 'Le MVP se construit par le pipeline Développement.',
        example: 'Premier écran, premier test, première version 1.0.0.',
        ref: { pipeline: 'dev', label: 'utilise le pipeline Développement' } },
      { id: 'publication', n: '4', title: 'Publication', what: 'Premier build publié, page /downloads, dépôt.',
        example: 'copy-build.mjs puis une entrée dans downloads.json.' },
    ],
  },

  // ── 9. Données / scraping ─────────────────────────────────────────────────
  {
    id: 'donnees', label: 'Données', icon: '🗃',
    purpose: 'Récupérer des données, les rendre propres et exploitables, puis les montrer.',
    when: 'Scraping, import, surveillance automatisée de sources, constitution d’un jeu de données.',
    flow: [
      { id: 'collecter', n: '1', title: 'Collecter', what: 'Récupérer les données accessibles (API, pages publiques, fichiers).',
        example: 'Lire la liste publique des models OpenRouter.' },
      { id: 'nettoyer', n: '2', title: 'Nettoyer', what: 'Filtrer, dédoublonner, normaliser.',
        example: 'Écarter les models d’embeddings et de filtrage de la liste NVIDIA.' },
      { id: 'stocker', n: '3', title: 'Stocker', what: 'Un format simple et durable (JSON, JSONL, sidecar).',
        example: 'Cache du catalogue dans logs/model-catalog.cache.json.' },
      { id: 'presenter', n: '4', title: 'Présenter', what: 'Une vue lisible, un rapport, un export.',
        example: 'Les menus déroulants de cette vue.' },
    ],
  },

  // ── 10. Rédaction / traduction ────────────────────────────────────────────
  {
    id: 'redaction', label: 'Rédaction', icon: '✎',
    purpose: 'Écrire ou traduire un texte destiné à être lu : doc, message, article.',
    when: 'README, guide, courriel, traduction, texte d’interface.',
    flow: [
      { id: 'rediger', n: '1', title: 'Rédiger', what: 'Le premier jet, pour le bon lecteur.',
        example: 'Le README public de l’orchestrateur.',
        variants: [
          { id: 'ecriture', label: 'Écriture', what: 'Texte original.' },
          { id: 'traduction', label: 'Traduction', what: 'D’une langue à l’autre, ton conservé.' },
        ] },
      { id: 'relire', n: '2', title: 'Relire', what: 'Exactitude, clarté, ton, fautes.',
        returns: [{ to: 'rediger', label: 'à reprendre → retour à 1' }],
        example: 'Vérifier qu’aucun nom de projet privé ne figure dans le texte public.' },
      { id: 'mettre-en-forme', n: '3', title: 'Mettre en forme', what: 'Titres, listes, tableaux, Markdown propre.',
        example: 'Une entrée CHANGELOG au format Keep a Changelog.' },
      // Mode « document » (pipelines phase 1): a one-off piece of work on an EXISTING document.
      { id: 'cibler', n: 'D1', title: 'Cibler le document', optional: 'mode « document existant »',
        what: 'Le document visé (existant), l’opération et la sortie (en place, ou nouveau fichier pour résumer, traduire, convertir). Fait par le programme quand la demande nomme un seul document.',
        example: '« Ajoute ces deux tâches à TODO_LIST.md » → TODO_LIST.md, compléter, en place.' },
      { id: 'modifier', n: 'D2', title: 'Modifier le document', optional: 'mode « document existant »',
        what: 'L’opération demandée et rien d’autre ; l’orchestrateur vérifie que seul ce document change et que son format est préservé.',
        example: 'Résumer un compte rendu dans un nouveau fichier, sans toucher à l’original.',
        variants: [
          { id: 'relire-corriger', label: 'Relire et corriger', what: 'Orthographe, justesse, même structure (longueur ±25 %).' },
          { id: 'resumer', label: 'Résumer', what: 'Un nouveau fichier, moins de la moitié de l’original.' },
          { id: 'traduire', label: 'Traduire', what: 'Un nouveau fichier dans la langue demandée.' },
          { id: 'reformater', label: 'Reformater', what: 'Mise en page seulement, même contenu.' },
          { id: 'completer', label: 'Compléter', what: 'Ajouter sans rien retirer.' },
          { id: 'convertir', label: 'Convertir', what: 'Un nouveau fichier dans un autre format texte.' },
        ] },
    ],
  },

  // ── 11. Compte rendu de réunion (0.110.0) ─────────────────────────────────
  {
    id: 'reunion', label: 'Compte rendu de réunion', icon: '🗂',
    purpose: 'Ranger les fichiers d’une réunion : garder la version définitive fournie, supprimer les brouillons après une liste explicite, tout regrouper sous un nom facile à retrouver — chaque point vérifié par le code.',
    when: 'Gérer le compte rendu ou les fichiers d’une réunion : enregistrer le mail ou le compte rendu définitif envoyé, supprimer les brouillons, ranger vidéo, transcription, avis et notes de la réunion, les rendre retrouvables sous un nom (ex. « réunion X du 16 octobre »). Rédiger un mail ou un texte à propos d’une réunion y passe aussi : un routage interne l’envoie aux étapes de la Rédaction (0.111.0). Ce n’est pas de la maintenance de code.',
    flow: [
      // 0.111.0: internal route (filing / writing / both) — chosen by the
      // classifier model, so no slot of its own (a reference to the Routage).
      { id: 'besoin', n: '0', title: 'Qualifier le besoin (routage interne)', what: 'Exécuté par l’orchestrateur avec le model de « Classer chaque tâche » du Routage, par le sens de la demande : ranger les fichiers de la réunion, rédiger un texte (mail, message) à son sujet, ou les deux.',
        example: '« Écris le mail à Paul après la réunion de lundi » → rédaction ; « garde le mail définitif, supprime les brouillons » → rangement.',
        ref: { pipeline: 'routage', label: 'choisi par le model de la case « Classer chaque tâche »' } },
      { id: 'inventorier', n: '1', title: 'Inventorier', what: 'Lister les fichiers de la réunion (mails, brouillons, vidéo, transcription, avis, notes) avec leur rôle, le nom sous lequel la retrouver et son dossier.',
        example: 'Trois brouillons de mail, la vidéo, la transcription et un avis, pour « réunion de lancement du 16 octobre ».' },
      { id: 'trier', n: '2', title: 'Lister ce qui sera supprimé', what: 'Chaque fichier va dans « supprimer » (brouillons, doublons), « garder » ou « doutes » ; un doute est posé à l’utilisateur avant toute suppression.',
        example: '« Ce brouillon du 15 est-il bien à supprimer ? » : l’exécution s’arrête et attend la réponse.' },
      { id: 'definitif', n: '3', title: 'Enregistrer la version définitive', what: 'Recopier mot pour mot le texte définitif fourni par l’utilisateur ; le code le compare à la demande.',
        example: 'Le mail envoyé à tous, collé dans la demande, devient mail-definitif.md.' },
      { id: 'supprimer', n: '4', title: 'Supprimer les brouillons (par le code)', what: 'Exécuté par l’orchestrateur, sans model : il supprime exactement la liste de l’étape 2, en gardant une copie de chaque fichier.',
        example: 'Les trois brouillons disparaissent du projet ; leur copie reste dans le dossier de l’exécution.',
        outil: { by: 'Programme de l’orchestrateur', why: 'Il supprime exactement la liste validée à l’étape 2, après une copie de chaque fichier : aucun model ne décide ce qui part.' } },
      { id: 'ranger', n: '5', title: 'Regrouper, nommer, indexer', what: 'Tout réunir dans un dossier, avec des noms clairs et un sommaire qui porte le nom de la réunion.',
        example: 'reunions/2026-10-16-lancement/README.md cite le mail, la vidéo, la transcription et l’avis.' },
      { id: 'verifier', n: '6', title: 'Vérifier (par le code)', what: 'Exécuté par l’orchestrateur, sans model : ce qui doit rester existe, le sommaire nomme la réunion, les supprimés ont disparu.',
        example: '« ✓ 4 éléments rangés, sommaire présent, supprimés absents » ; un écart arrête l’exécution, sans rien livrer.',
        outil: { by: 'Programme de l’orchestrateur', why: 'Il relit le disque (fichiers présents, sommaire, supprimés absents) : une vérification mécanique, sans model.' } },
      { id: 'rediger', n: 'R', title: 'Rédiger le texte (si besoin)', optional: 'selon le routage interne',
        what: 'Seulement si la demande consiste (aussi) à rédiger un mail ou un texte sur la réunion : les étapes Rédiger, Relire, Mettre en forme de la Rédaction, avec leurs cases et leurs critères.',
        example: 'Le mail à Paul qui résume les décisions de la réunion, relu puis rendu en entier.',
        ref: { pipeline: 'redaction', label: 'utilise le pipeline Rédaction' } },
      { id: 'livrer', n: '7', title: 'Livrer', what: 'Un commit local avec version et CHANGELOG ; jamais de push.',
        example: 'Commit « docs: réunion du 16 octobre rangée », version et CHANGELOG à jour.' },
    ],
  },

  // ── 12. Images ────────────────────────────────────────────────────────────
  {
    id: 'images', label: 'Images', icon: '🖼',
    purpose: 'Produire, retoucher ou lire des images, avec une vérification visuelle avant livraison.',
    when: 'Icônes, illustrations, captures à analyser, texte à extraire d’une image, vignettes.',
    flow: [
      { id: 'cadrer', n: '1', title: 'Cadrer le besoin', what: 'Ce qu’il faut obtenir : format, taille, style, usage.',
        example: 'Une icône d’app Android en 512 px, fond transparent.' },
      { id: 'produire', n: '2', title: 'Générer / éditer / analyser', what: 'Le cœur du travail ; le bon outil dépend de la variante.',
        example: 'Lire le texte d’une capture d’écran du dashboard.',
        need: { llm: 'vision', local: ['image-proc', 'ocr', 'thumbnails'] },
        variants: [
          { id: 'generation', label: 'Génération', what: 'Créer une image à partir d’une description.', need: { llm: 'image-gen', local: [] } },
          { id: 'retouche', label: 'Retouche', what: 'Modifier une image existante.', need: { llm: 'image-gen', local: ['image-proc'] } },
          { id: 'ocr', label: 'OCR / lecture d’écran', what: 'Extraire le texte d’une image ou d’une capture.', need: { llm: 'vision', local: ['ocr'] } },
          { id: 'legende', label: 'Description / légende', what: 'Décrire une image, texte alternatif.', need: { llm: 'vision', local: [] } },
          { id: 'vignettes', label: 'Vignettes', what: 'Redimensionner, recadrer en série.', need: { llm: null, local: ['thumbnails'] } },
        ] },
      { id: 'verifier', n: '3', title: 'Vérifier visuellement', what: 'Un model vision regarde le résultat et le compare au besoin.',
        example: 'Vérifier que l’icône est lisible en petit et sans artefact.',
        need: { llm: 'vision', local: [] },
        returns: [{ to: 'produire', label: 'refusé → retour à 2' }] },
      { id: 'livrer', n: '4', title: 'Livrer', what: 'Déposer le fichier au bon endroit, au bon format.',
        example: 'Copier l’icône dans les ressources de l’app et rebuild.' },
    ],
  },

  // ── 13. Montage vidéo (id kept « video » for prefixes, cases, past runs) ──
  {
    id: 'video', label: 'Montage vidéo', icon: '🎬',
    purpose: 'Récupérer, analyser et monter des vidéos, puis vérifier le résultat avant de le livrer.',
    when: 'Séances enregistrées, extraits, sous-titres, chapitres, captures.',
    flow: [
      { id: 'acquerir', n: '1', title: 'Acquérir', what: 'Télécharger un contenu accessible ou capturer un flux.',
        example: 'Récupérer l’enregistrement d’une séance en direct publique.',
        need: { llm: 'text', local: ['acquire', 'capture'] } },
      { id: 'analyser', n: '2', title: 'Transcrire / analyser', what: 'Comprendre le contenu : texte parlé, scènes, résumé.',
        example: 'Transcrire une séance pour en faire les chapitres.',
        need: { llm: 'video-in', local: ['stt', 'scene-detect'] },
        variants: [
          { id: 'transcription', label: 'Transcription', what: 'Le texte parlé, horodaté.', need: { llm: 'audio-in', local: ['stt'] } },
          { id: 'scenes', label: 'Détection de scènes', what: 'Repérer les changements de plan.', need: { llm: 'video-in', local: ['scene-detect'] } },
          { id: 'resume', label: 'Résumé', what: 'Résumer la vidéo (à partir de la transcription ou de l’image).', need: { llm: 'text', local: [] } },
        ] },
      { id: 'monter', n: '3', title: 'Monter', what: 'Découper, assembler, chapitrer, sous-titrer (ffmpeg).',
        example: 'Couper le début d’une séance et incruster les sous-titres.',
        need: { llm: 'text', local: ['video-edit', 'subtitles'] },
        variants: [
          { id: 'decoupe', label: 'Découpe / concaténation', what: 'Couper et assembler.', need: { llm: null, local: ['video-edit'] } },
          { id: 'chapitres', label: 'Chapitres', what: 'Titres et horodatages des parties.', need: { llm: 'text', local: [] } },
          { id: 'sous-titres', label: 'Sous-titres', what: 'Fichier SRT/VTT, incrustation.', need: { llm: 'audio-in', local: ['subtitles'] } },
        ] },
      { id: 'verifier', n: '4', title: 'Vérifier', what: 'Lecture, durée, synchronisation son/image/sous-titres.',
        example: 'ffprobe : durée attendue, pistes présentes ; contrôle de la synchro.',
        need: { llm: 'video-in', local: ['media-check'] },
        returns: [{ to: 'monter', label: 'défaut → retour à 3' }] },
      { id: 'livrer', n: '5', title: 'Livrer', what: 'Publier ou déposer la vidéo finale.',
        example: 'Une séance prête à regarder sur l’app TV du fleet.' },
      // Mode « montage d'après une référence » (2026-11-09, accord « 7. oui »):
      // scripts/video-montage.mjs. « tool »: the step is done by a local tool run by
      // the program (its case shows « Outil » and offers tools only); « user »: a
      // stopping point decided by the user (no case).
      { id: 'reference', n: 'M1', title: 'Acquérir la référence et les rushes', optional: 'variante « montage d’après une référence »',
        what: 'La vidéo de référence (le style à reprendre) et les rushes à monter, chacun ouvert par l’orchestrateur : vidéo valide, rushes distincts de la référence.',
        example: '« monte mes prises du week-end comme cette vidéo » → la vidéo de référence et 12 prises.',
        need: { llm: 'text', local: ['acquire', 'capture'] } },
      { id: 'style', n: 'M2', title: 'Analyser le style de la référence', optional: 'variante « montage d’après une référence »',
        what: 'Rythme, plans, transitions, son, titres — mesurés avec les outils (détection de scènes, ffprobe) plutôt qu’estimés ; lecture seule.',
        example: 'Plans de 2,1 s en moyenne, coupes franches sur le temps fort de la musique, titres en bas à gauche.',
        need: { llm: 'video-in', local: ['scene-detect', 'media-check'] } },
      { id: 'rushes', n: 'M3', title: 'Trier les rushes', optional: 'variante « montage d’après une référence »',
        what: 'Chaque rush gardé ou écarté, avec sa raison et ses moments utilisables ; l’orchestrateur vérifie que chaque rush est trié une fois.',
        example: '« prise-03 : gardée, 00:12 → 00:19 plan large ; prise-07 : écartée, floue ».',
        need: { llm: 'video-in', local: ['scene-detect'] } },
      { id: 'plan', n: 'M4', title: 'Plan de montage', optional: 'variante « montage d’après une référence »',
        what: 'Durée cible et séquences dans l’ordre (rush, début, fin, rôle, transition), sur des rushes gardés seulement ; il vous est montré avant tout montage.',
        example: '45 s : ouverture prise-01 00:04 → 00:11, puis prise-03…' },
      { id: 'valider-plan', n: 'M5', title: 'Valider le plan (vous)', optional: 'variante « montage d’après une référence »', user: true,
        what: 'Point d’arrêt : l’exécution s’arrête et vous montre le plan. « valider le plan » lance le montage ; « corriger le plan » suivi de vos remarques le fait refaire (3 corrections au plus, puis « prolonger »).',
        example: '« corriger le plan : mets la prise 5 en ouverture, 30 s au total ».',
        returns: [{ to: 'plan', label: 'corrections → retour au plan (compté, 3 au plus)' }] },
      { id: 'monter-plan', n: 'M6', title: 'Monter selon le plan', optional: 'variante « montage d’après une référence »',
        what: 'Le montage suit le plan validé à la lettre, dans le style de la référence ; un fichier nouveau, dont la durée est comparée au plan.',
        example: 'ffmpeg : 9 coupes, transitions du plan, musique ; 46 s mesurées pour 45 s prévues.',
        need: { llm: 'text', local: ['video-edit', 'subtitles'] } },
      { id: 'controler', n: 'M7', title: 'Vérifier (outil)', optional: 'variante « montage d’après une référence »', tool: true,
        what: 'Fait par un outil, lancé par le programme : ffprobe lit la vidéo montée (pistes, durée) et la compare au plan ; son rapport vous est montré à la relecture.',
        example: '« montage.mp4 : 0 min 46 s, plan 0 min 45 s — vérifié par ffprobe ».',
        need: { llm: null, local: ['media-check'] } },
      { id: 'relecture', n: 'M8', title: 'Relecture (vous)', optional: 'variante « montage d’après une référence »', user: true,
        what: 'Point d’arrêt : vous regardez la vidéo. « valider le montage » la livre ; « corriger le montage » suivi de vos remarques renvoie au montage (3 corrections au plus, puis « prolonger »).',
        example: '« corriger le montage : la musique couvre la voix à 0:20 ».',
        returns: [{ to: 'monter-plan', label: 'corrections → retour au montage (compté, 3 au plus)' }] },
    ],
  },

  // ── 14. Audio ─────────────────────────────────────────────────────────────
  {
    id: 'audio', label: 'Audio', icon: '🔊',
    purpose: 'Transcrire, synthétiser ou traiter du son, avec une vérification à l’écoute.',
    when: 'Réunions à transcrire, voix de synthèse, nettoyage d’un enregistrement.',
    flow: [
      { id: 'acquerir', n: '1', title: 'Acquérir', what: 'Récupérer ou enregistrer le son.',
        example: 'L’enregistrement d’une réunion par l’enregistreur du fleet.',
        need: { llm: 'text', local: ['acquire', 'capture'] } },
      { id: 'traiter', n: '2', title: 'Transcrire / synthétiser / traiter', what: 'Selon le besoin : du son vers le texte, du texte vers le son, ou du son vers un meilleur son.',
        example: 'Transcrire une réunion ; lire à voix haute une réponse du chef.',
        need: { llm: 'audio-in', local: ['stt', 'tts', 'audio-proc'] },
        variants: [
          { id: 'stt', label: 'Transcrire (STT)', what: 'Parole → texte.', need: { llm: 'audio-in', local: ['stt'] } },
          { id: 'tts', label: 'Synthétiser (TTS)', what: 'Texte → parole (ex. lecture audio du dashboard).', need: { llm: 'audio-out', local: ['tts'] } },
          { id: 'traitement', label: 'Traiter', what: 'Nettoyage, séparation des voix, normalisation du volume.', need: { llm: null, local: ['audio-proc', 'audio-sep'] } },
        ] },
      { id: 'verifier', n: '3', title: 'Vérifier', what: 'Écouter ; pour une transcription, mesurer le taux d’erreur (WER).',
        example: 'Comparer une transcription à un passage corrigé à la main.',
        need: { llm: 'audio-in', local: ['wer', 'media-check'] },
        returns: [{ to: 'traiter', label: 'qualité insuffisante → retour à 2' }] },
      { id: 'livrer', n: '4', title: 'Livrer', what: 'Le texte ou le fichier son, au bon endroit.',
        example: 'Le compte rendu de réunion, ou la voix du dashboard réglée.' },
    ],
  },

  // ── 15. Opérations (pipelines phase 1) ────────────────────────────────────
  // `code: true`: a step done by the program, without a model (no case).
  {
    id: 'operations', label: 'Opérations', icon: '⏵',
    purpose: 'Exécuter une opération sur le projet ou son environnement, sans code à écrire — et vérifier son effet réel, jamais sur un simple code de retour.',
    when: 'Pousser une branche ou un tag, poser un tag, remettre des fichiers à l’état du dernier commit, préparer le bond de la prod (plan seulement), publier l’APK, l’installer sur l’appareil, redémarrer un service ou lancer un script déclarés par le projet. Pas de la maintenance de code, pas du développement.',
    flow: [
      { id: 'preparer', n: '1', title: 'Préparer les opérations', what: 'Choisir les opérations dans une liste fermée, avec leurs paramètres et, pour une action irréversible, les mots exacts de l’utilisateur qui l’autorisent. Fait par le programme quand le classement a déjà nommé une seule opération.',
        example: '« pousse les commits de dev » → git_push (origin, dev), autorisation « pousse les commits de dev ».' },
      { id: 'autoriser', n: '2', title: 'Autoriser (par le programme)', code: true, what: 'Une action irréversible part seulement si la demande écrite de l’utilisateur la cite, sinon une pause ; jamais par une réponse automatique. Les conditions préalables sont vérifiées avant tout lancement.',
        example: 'Un push vers origin demandé sans le dire : « autoriser ou abandonner ? ».' },
      { id: 'executer', n: '3', title: 'Exécuter et vérifier (par le programme)', code: true, what: 'Commande en arguments (jamais une ligne de shell), puis l’effet relu : git ls-remote, versionCode installé, URL qui répond. Arrêt à la première vérification fausse.',
        example: 'git push origin dev, puis ls-remote : origin/dev = le commit local.' },
      { id: 'rapporter', n: '4', title: 'Rapporter (par le programme)', code: true, what: 'Chaque opération, sa commande, ce qui a été vérifié, et qui l’a autorisée.',
        example: '« ✓ git_push — 29 commits vers origin/main : git ls-remote = 4751bd6 ».' },
    ],
  },

  // ── 16. Fichiers (pipelines phase 1) ──────────────────────────────────────
  {
    id: 'fichiers', label: 'Fichiers', icon: '🗁',
    purpose: 'Télécharger, copier, déplacer, renommer, supprimer ou comparer des fichiers : le modèle écrit la liste, le programme l’exécute et vérifie chaque effet.',
    when: 'Les fichiers eux-mêmes, pas leur contenu : récupérer une vidéo depuis une URL et la ranger, copier ou renommer des fichiers, comparer deux dossiers, supprimer des fichiers listés. Pas le montage d’une vidéo, pas la réunion, pas la maintenance de code.',
    flow: [
      { id: 'inventorier', n: '1', title: 'Inventorier les opérations', what: 'Une opération par fichier, dans une liste fermée, destinations dans le projet ; un doute sur une suppression est posé à l’utilisateur avant toute exécution.',
        example: '« récupère la vidéo X et mets-la avec les autres » → acquérir l’URL vers « Titre.mp4 ».' },
      { id: 'acquerir', n: '2', title: 'Acquérir (téléchargement)', optional: 'si le plan télécharge',
        what: 'Télécharger chaque URL du plan vers sa destination exacte, rien d’autre ; le programme ouvre le fichier (présent, non vide, média lisible).',
        example: 'yt-dlp vers la destination prévue, puis ffprobe.', need: { llm: 'text', local: ['acquire'] } },
      { id: 'executer', n: '3', title: 'Copier, déplacer, supprimer, comparer (par le programme)', code: true, what: 'Exactement la liste, jamais une destination écrasée, chaque suppression copiée d’abord dans la corbeille de l’exécution.',
        example: 'Comparer deux dossiers : seulement dans A, seulement dans B, différents, identiques.' },
      { id: 'verifier', n: '4', title: 'Vérifier (par le programme)', code: true, what: 'Chaque effet relu sur le disque ; c’est le résultat rendu à l’utilisateur.',
        example: '« ✓ Titre.mp4 (412 Mo, vidéo valide) ».' },
      { id: 'livrer', n: '5', title: 'Livrer (par le programme)', code: true, what: 'Un commit des seuls fichiers texte touchés par le plan ; jamais un binaire.',
        example: 'Le sommaire mis à jour est commité ; la vidéo reste hors de git.' },
    ],
  },

  // ── Interface (0.180.0, interrupteur `interface`) ─────────────────────────
  // User request (2026-11-14), « ok go »: written ONCE — used alone for a pure
  // overhaul and by the Development when a feature touches the interface (its
  // « Interface » step refers here: same cases, same prompts). scripts/interface.mjs.
  {
    id: 'interface', label: 'Interface', icon: '🖥',
    purpose: 'Concevoir et réaliser des écrans professionnels : une maquette de TOUS les écrans et états (téléphone et ordinateur) validée avant le code, une réalisation par écran ou parcours entier — jamais par détail —, puis une revue visuelle sur des captures réelles avant de livrer. Utilisé seul pour une refonte, et par le Développement quand une fonctionnalité touche l’interface.',
    when: 'Refondre l’interface elle-même : repenser ses écrans, leur structure, leurs états et leurs parcours, sans fonctionnalité nouvelle (les tests de comportement existants restent verts). Une fonctionnalité nouvelle qui touche les écrans : Développement, qui appelle ces mêmes étapes. Polir l’apparence d’écrans qui restent tels quels : Design.',
    advice: ['Conseil : la revue visuelle (6a) et la décision à votre place (4b) par un model de vision exigeant ; la revue par une autre famille que la réalisation (5) voit d’autres défauts.'],
    flow: [
      { id: 'capturer', n: '1', title: 'Capturer les écrans actuels (par le programme)', code: true, what: 'Les écrans tels qu’ils sont, rendus par un navigateur headless en téléphone 390×844 et en ordinateur 1280×800 (déclaration de capture du projet, .orchestrateur/pipeline.json → design). Une interface nouvelle, sans écran à capturer, n’est pas un obstacle : c’est dit.',
        example: '12 captures « avant » : accueil, liste, détail, en téléphone et en ordinateur.' },
      { id: 'maquetter', n: '2', title: 'Maquetter tous les écrans et états', need: { llm: 'vision', local: [] }, what: 'Le model voit les captures actuelles et conçoit l’ENSEMBLE des écrans de la demande : une page HTML statique par écran et par état (rempli, vide, erreur, sélection…), lisible en téléphone et en ordinateur, regroupée en parcours. Rien n’est modifié dans le projet.',
        example: '« liste d’intervenants », « renommage en cours », « sélection de texte → menu », « envoi d’audio » : 9 pages, 3 parcours.',
        advice: 'Conseil : le meilleur model de conception disponible, avec vision (ex. claude-opus-5-5).' },
      { id: 'capturer-maquette', n: '3', title: 'Capturer la maquette (par le programme)', code: true, what: 'Chaque page de la maquette est rendue par le navigateur headless, en téléphone et en ordinateur : ce sont ces captures que vous validez.',
        example: '9 pages → 18 captures, citées dans la question de validation.' },
      { id: 'valider-maquette', n: '4', title: 'Valider la maquette (vous)', user: true,
        what: 'Point d’arrêt : l’exécution s’arrête et vous montre la maquette. « valider la maquette » lance la réalisation ; « corriger la maquette » suivi de vos remarques la fait refaire (3 corrections au plus, puis « prolonger ») ; « décider à ma place » confie la décision au model. Sans réponse dans le délai de la règle de réponse automatique (inactif depuis plus de 15 min, puis 5 min sans réponse), le model décide à votre place — c’est tracé et visible : « décidé à votre place après N min ».',
        example: '« corriger la maquette : la liste à gauche sur ordinateur, plus d’air entre les cartes ».',
        returns: [{ to: 'maquetter', label: 'corrections → retour à la maquette (compté, 3 au plus)' }] },
      { id: 'decider', n: '4b', title: 'Décider à votre place (revue visuelle de la maquette)', optional: 'à l’échéance, ou à votre demande', need: { llm: 'vision', local: [] },
        what: 'Le model voit les captures de la maquette et décide comme vous le feriez : la valider si elle répond à toute la demande à un niveau professionnel, sinon la faire corriger avec des remarques précises. Sa décision et ses raisons sont écrites dans le journal, envoyées au chef et reprises dans le compte rendu.',
        example: '« 🤖 maquette validée — décidé à votre place après 6 min sans réponse : les trois parcours demandés sont couverts, lisibles en téléphone ».',
        advice: 'Conseil : un model de vision exigeant, de préférence d’une autre famille que celui qui maquette.' },
      { id: 'realiser', n: '5', title: 'Réaliser, un parcours à la fois', need: { llm: 'vision', local: [] },
        what: 'Un tour par PARCOURS de la maquette validée (tous ses écrans et états d’un seul tenant, jamais un détail isolé), fidèle à la maquette, branché sur le comportement existant. Les tests existants restent inchangés et verts ; aucune ressource externe sans le dire ; la déclaration de capture du projet est complétée pour que chaque écran soit capturé.',
        example: 'Parcours « Gérer les intervenants » (3 écrans) : liste, renommage, liste vide — en un tour.' },
      { kind: 'loop', id: 'boucle-revue', n: '6', title: 'Revue visuelle → corriger, jusqu’à plus de problème important',
        what: 'Les écrans RÉALISÉS sont capturés (téléphone et ordinateur) et jugés sur ces captures, contre la maquette validée : P1 (écran absent, cassé ou pas professionnel), P2 (écart net à la maquette), P3 (finition). Tant qu’il reste un P1 ou un P2 : corriger, recapturer, relire. Un écran de la maquette sans capture réelle est un P1, ajouté par le programme. Au plus 3 à 5 tours (design.maxRounds), puis une pause.',
        back: { from: 'corriger', to: 'revue', label: 'recapturer et relire tant qu’il reste un P1 ou un P2' },
        steps: [
          { id: 'revue', n: '6a', title: 'Revue visuelle des écrans réalisés (vision)', need: { llm: 'vision', local: [] }, what: 'Le model reçoit les captures réelles en images et les compare à la maquette validée : écran manquant, écart, mise en page, hiérarchie, lisibilité en téléphone, états vides et d’erreur.',
            example: '« mobile/intervenants-liste — P2 — les cartes n’ont pas l’espacement de la maquette ».',
            advice: 'Conseil : le meilleur model de vision disponible, d’une autre famille que la réalisation si possible.' },
          { id: 'corriger', n: '6b', title: 'Corriger l’affichage', need: { llm: 'vision', local: [] }, what: 'Corriger chaque P1 et P2 relevé : présentation seulement, tests inchangés et verts, aucune ressource externe sans le dire.',
            example: 'Espacement des cartes, écran vide ajouté, capture déclarée pour l’écran d’erreur.' },
        ] },
      { id: 'verifier', n: '7', title: 'Vérifier les tests (par le programme)', code: true, what: 'La suite de tests du projet doit rester verte ; les captures avant, maquette et après sont gardées hors dépôt et citées dans le compte rendu, avec qui a validé la maquette.',
        example: '« npm test » vert ; captures dans logs/runs/<exécution>/captures/ (avant, maquette, apres).' },
      { id: 'livrer', n: '8', title: 'Livrer', what: 'Version, CHANGELOG et commit ; jamais de push. Dans le Développement, c’est son étape Livrer qui livre.',
        example: '1.19.0 → 1.20.0, CHANGELOG « ### Changed — refonte de l’interface », un commit.' },
    ],
  },

  // ── 17. Exploitation (0.141.0, voie légère, interrupteur `exploitation`) ──
  {
    id: 'exploitation', label: 'Exploitation', icon: '🛠',
    purpose: 'Une petite tâche d’exploitation en UN seul tour de model, sans TDD : état avant, action, vérification de l’effet réel, retour arrière, puis commit par le programme seulement si des fichiers du dépôt ont changé.',
    when: 'Installer un outil, configurer ou redémarrer un service, publier un service sur le tailnet (tailscale serve), une règle de pare-feu, une tâche planifiée, changer une configuration, déclarer un service ou un script dans .orchestrateur/pipeline.json, une petite retouche de doc ou de config sans comportement nouveau. Du code, un test ou un comportement nouveau : Développement.',
    flow: [
      { id: 'executer', n: '1', title: 'Exécuter et vérifier', what: 'Un seul tour : constater l’état avant, agir, vérifier l’EFFET réel (une commande lancée ou une URL consultée dans le tour, jamais un code retour seul), écrire le retour arrière et un compte rendu court. Une action irréversible exige vos mots exacts ou « autoriser » ; jamais de --force. Un fichier de code ou de test modifié, ou une suite rouge : la demande passe au Développement.',
        example: '« publie le service en HTTPS via tailscale serve » → tailscale serve status, tailscale serve --bg --https=443 7788, puis l’URL https://… répond 200.' },
      { id: 'livrer', n: '2', title: 'Livrer (par le programme)', code: true, what: 'Si des fichiers du dépôt ont changé : version patch, entrée du CHANGELOG (texte du tour) et un commit, écrits par le programme ; sinon rien. Le compte rendu, les preuves et le retour arrière forment le résultat.',
        example: 'Service déclaré dans .orchestrateur/pipeline.json → 1.9.0 → 1.9.1, CHANGELOG « ### Changed », un commit, pas de push.' },
    ],
  },

  // ── 18. Design (0.146.0, interrupteur `design`) ──────────────────────────
  // User agreement (2026-10-24): « ok » to a dedicated pipeline, after « l'ui de
  // [projet] est vraiment moche ». The critique and the second opinion SEE the
  // real captures (vision), the correction too.
  {
    id: 'design', label: 'Design', icon: '🎨',
    purpose: 'Rendre une interface présentable en REGARDANT l’écran rendu : captures réelles (mobile et bureau), critique par un model qui voit les images, corrections de l’affichage, en boucle bornée, puis un second avis indépendant. Le Développement vérifie que le code marche ; ici, on juge ce que l’utilisateur voit.',
    when: 'Une interface jugée moche, vide, pas professionnelle, mal présentée ; refaire le style, la mise en page, la présentation, la lisibilité sur mobile — sans fonctionnalité nouvelle. Un écran, une fonction ou un comportement nouveau : Développement.',
    advice: ['Conseil : le second avis par une autre famille de model que la critique (Claude ↔ GPT) — elle ne voit pas les mêmes défauts.'],
    flow: [
      { id: 'capturer', n: '1', title: 'Capturer les écrans (par le programme)', code: true, what: 'Le programme lance l’application (ou la commande de capture du projet, .orchestrateur/pipeline.json → design) et capture chaque écran et état avec un navigateur headless, en mobile 390×844 et en bureau 1280×800. Sans déclaration : la page d’accueil HTML statique du projet.',
        example: 'design.capture = « node scripts/design-capture.mjs {out} » → 30 captures (accueil, question, enregistrement, erreurs…).' },
      { kind: 'loop', id: 'boucle-design', n: '2', title: 'Critiquer → corriger, jusqu’à plus de problème important',
        what: 'La critique classe chaque problème P1 (pas professionnel), P2 (gêne nettement), P3 (finition) et écrit son critère d’arrêt ; tant qu’il reste un P1 ou un P2, l’affichage est corrigé, recapturé et recritiqué. Au plus 3 à 5 tours (design.maxRounds, 4 par défaut), puis une pause.',
        back: { from: 'corriger', to: 'critiquer', label: 'recapturer et recritiquer tant qu’il reste un P1 ou un P2' },
        steps: [
          { id: 'critiquer', n: '2a', title: 'Critiquer le rendu (vision)', need: { llm: 'vision', local: [] }, what: 'Le model reçoit les captures en images et critique chaque écran : mise en page, hiérarchie, typographie, espacements, contrastes, cohérence des composants, lisibilité mobile, états vides et d’erreur ; écart à la charte graphique du projet si elle existe.',
            example: '« mobile/accueil — P1 — le contenu colle au bord, aucune colonne ; P2 — deux boutons principaux de même poids ».',
            advice: 'Conseil : le meilleur model de vision disponible (ex. claude-opus-5-5).' },
          { id: 'corriger', n: '2b', title: 'Corriger l’affichage', need: { llm: 'vision', local: [] }, what: 'Corriger chaque P1 et P2 : HTML, CSS, gabarits, textes affichés — aucun comportement, aucun test changé, la suite reste verte ; la charte du projet est le cadre ; aucune ressource externe (police, CDN) sans le dire.',
            example: 'Une colonne centrée de 640 px, un seul bouton principal par écran, des encadrés d’erreur.' },
        ] },
      { id: 'second-avis', n: '3', title: 'Second avis indépendant (vision)', need: { llm: 'vision', local: [] }, what: 'Un model d’une autre famille juge les captures FINALES sans voir les critiques précédentes ; un P1 ou un P2 relevé relance une correction (même limite de tours).',
        example: 'Une relecture visuelle par GPT après une critique par Claude.',
        advice: 'Conseil : une autre famille de model que l’étape 2a (ex. gpt-6-astra).' },
      { id: 'verifier', n: '4', title: 'Vérifier les tests (par le programme)', code: true, what: 'La suite de tests existante du projet doit rester verte (sa commande de test, ciblée si le projet le déclare) ; aucun test par détail de style n’est exigé. Les captures avant / après sont gardées hors dépôt et citées dans le compte rendu.',
        example: '« npm test » vert ; captures avant/après dans logs/runs/<exécution>/captures/.' },
      { id: 'livrer', n: '5', title: 'Livrer', what: 'Version, CHANGELOG et un commit des corrections d’affichage (rien s’il n’y a rien eu à corriger) ; jamais de push.',
        example: '1.18.0 → 1.19.0, CHANGELOG « ### Changed — passe visuelle », un commit.' },
    ],
  },

  // ── 18 b. Traduction (0.193.0, interrupteur `traduction`) ────────────────
  // User request (2026-11-22): « Il faut absoluement et urgement faire un pipeline
  // adapté à une traduction de texte ». Content work, no TDD; the code checks.
  {
    id: 'traduction', label: 'Traduction', icon: '🌐',
    purpose: 'Le travail de CONTENU d’un texte et de sa traduction, sans TDD : un tour fait tout le travail, le programme le contrôle (contenu seulement, texte intègre, alignement complet, glossaire, contrôles du projet), une relecture indépendante, des corrections en nombre borné, puis le programme régénère les livrables, lance les tests une seule fois et commite.',
    when: 'Établir ou corriger un texte source (orthographe, accents), traduire, aligner phrase à phrase, tenir un glossaire ou un lexique, relire une traduction, régénérer les livres (EPUB, PDF) construits sur ces textes. Changer le code qui les construit ou les vérifie : Développement.',
    advice: ['Conseil : la relecture par une autre famille de model que la traduction (Claude ↔ GPT) — elle ne voit pas les mêmes fautes.'],
    flow: [
      { id: 'traduire', n: '1', title: 'Traduire, aligner, tenir le glossaire', what: 'Un seul tour fait tout le travail de contenu demandé : texte source, traduction, alignement, glossaire ou lexique, notes. Le programme vérifie ensuite : seuls des fichiers de contenu ont changé (jamais le code ni les tests) ; texte en UTF-8 sans caractère de remplacement ni accent abîmé, JSON valide ; aucune paire alignée avec un côté vide ; le glossaire déclaré est appliqué ; les contrôles déclarés par le projet passent. Un essai refusé est annulé puis refait. Si du code doit changer, le tour le dit (HORS_TRADUCTION) et le travail se découpe.',
        example: '« Cendrillon : refaire la source en orthographe modernisée, traduction alignée, lexique » → un tour, puis contrôles du texte et validate-source du projet.',
        advice: 'Conseil : un model fort en langues et en longs textes (ex. claude-opus-5-5).' },
      { kind: 'loop', id: 'boucle-relecture', n: '2', title: 'Relecture indépendante → corriger, en nombre borné',
        what: 'Une autre session relit tout le travail contre la demande et liste ce qui doit encore changer ; tant que la liste n’est pas vide, une correction puis une nouvelle relecture, au plus 2 tours, puis une pause tranchée par le chef. Un échec des contrôles de la livraison relance aussi une correction (même limite).',
        back: { from: 'corriger', to: 'relire', label: 'relire de nouveau tant que la relecture liste des corrections' },
        steps: [
          { id: 'relire', n: '2a', title: 'Relecture indépendante', what: 'Lecture seule : source conforme à la demande, traduction juste et naturelle pour le public visé, alignement fidèle, glossaire et lexique cohérents. Seulement ce qui doit encore changer, point par point.',
            example: '« segment 12 : “si tu estois venue” → “si tu étais venue” (orthographe modernisée demandée) ».',
            advice: 'Conseil : une autre famille de model que l’étape 1 (ex. gpt-6-astra).' },
          { id: 'corriger', n: '2b', title: 'Corriger', what: 'Applique chaque point de la relecture (ou de l’échec des contrôles de la livraison), avec les mêmes contrôles par le programme que l’étape 1. Vide : le model de l’étape 1.',
            example: 'Trois segments corrigés, le glossaire complété ; validate-source vert.' },
        ] },
      { id: 'livrer', n: '3', title: 'Régénérer, vérifier et livrer (par le programme)', code: true, what: 'Le programme régénère les livrables déclarés (traduction.build), relance les contrôles du projet, puis les tests de la livraison UNE seule fois (traduction.deliveryTests, sinon la commande de test du projet) ; tout est vert : version patch, CHANGELOG (texte du tour) et un commit, jamais de push.',
        example: 'build-all du livre, validate-source, tests de contenu en 15 s → 2.13.0 → 2.13.1, un commit.' },
    ],
  },

  // ── 19. Mémoire (graphe de connaissances, phase 1, 0.131.0) ───────────────
  // Not a pipeline a request is routed to (excluded from classification like
  // the Routage): the two model cases of the knowledge index (KG-SYNTHESE §3.4).
  {
    id: 'kg', label: 'Mémoire (graphe)', icon: '🧠',
    purpose: 'Ce que les models apportent à la mémoire de l’orchestrateur : proposer des liens entre règles, décisions et projets, et juger les paires suspectes. Rien de proposé ne sert de règle avant votre validation (onglet Mémoire).',
    when: 'Jamais pour une demande : lot nocturne et mémoire modifiée, seulement quand l’interrupteur kg.extract est allumé.',
    flow: [
      { id: 'extraire', n: '1', title: 'Extraire des liens (proposés)', what: 'Lire une mémoire, une synthèse ou la TODO et proposer des liens (s’applique à, exception à, remplace, motivé par…) entre des identifiants fournis par le programme, chacun avec une citation exacte que le programme retrouve. Décision 8 : claude-sonnet-5-5.',
        example: '« Pour le développement de boxapp, router… » → la mémoire s’applique à boxapp (proposé).' },
      { id: 'juger', n: '2', title: 'Juger une paire suspecte', what: 'Deux règles actives visent la même cible : se contredisent-elles ? Le programme choisit la paire, le model juge, vous tranchez (« celle-ci vaut »).',
        example: '« Tout sur Opus 5.5 » et « boxapp avec Opus 5 » → contradiction possible, montrée dans la revue.' },
      { id: 'entretien', n: '3', title: 'Entretenir la mémoire du chef', what: 'Une fois par jour : relire la mémoire du chef, corriger ce qu’une preuve contredit, relier les notes, archiver les sujets clos. Le programme contrôle le résultat et garde l’état d’avant au moindre écart. Défaut : claude-sonnet-5-5.',
        example: 'Une note donne un ancien port, la configuration en donne un autre → la note est corrigée.' },
    ],
  },

  // ── 20. Atelier vocal (2026-11-29) ────────────────────────────────────────
  // Not a pipeline a request is routed to (excluded from classification): the
  // default models of the /atelier page, changeable there before each session.
  {
    id: 'atelier', label: 'Atelier vocal', icon: '🎙',
    purpose: 'Décrire un projet à voix haute et le creuser : une voix temps réel converse, un model de fond lit la transcription, tient la fiche projet et souffle à la voix les questions à creuser. Ces cases sont les défauts de la page /atelier, où l’on peut changer de model avant chaque conversation (et le fond pendant).',
    when: 'Jamais pour une demande : seulement quand vous ouvrez l’Atelier vocal (menu ⋮).',
    flow: [
      { id: 'voix', n: '1', title: 'Voix (temps réel)', need: { llm: 'voice-live', local: [] },
        what: 'Le model qui parle avec vous, audio en direct entre le navigateur et OpenAI. Défaut : gpt-live-1.1.',
        example: '« Je voudrais une appli pour suivre les prêts de matériel au club » → « Qui emprunte, surtout : les membres, ou aussi des gens de passage ? »' },
      { id: 'fond', n: '2', title: 'Fond (réflexion)',
        what: 'Lit la transcription au fil de l’eau, met la fiche à jour, repère trous et contradictions et les confie à la voix. Claude (par le CLI) ou OpenAI (par codex) seulement. Défaut : claude-opus-5-5.',
        example: 'La fiche dit « hors ligne » et l’utilisateur vient de parler de synchronisation en temps réel → question transmise à la voix.' },
    ],
  },
];

// Ancienne structure (0.39.0, 20 types) → nouvelles cases. Une ancienne
// affectation est recopiée sur chaque case listée.
export const LEGACY_MAP = {
  'architecture':      ['dev.concevoir.architecture'],
  'plan':              ['dev.concevoir.plan'],
  'etude-codebase':    ['dev.comprendre.codebase'],
  'feature-complexe':  ['dev.vert.complexe'],
  'feature-simple':    ['dev.vert.simple'],
  'edits-mecaniques':  ['dev.vert.mecanique'],
  'refactoring':       ['dev.vert.refactoring', 'dev.refactor'],
  'migration':         ['dev.vert.migration'],
  'debug-simple':      ['incident.diagnostiquer.simple'],
  'debug-difficile':   ['incident.diagnostiquer.difficile'],
  'analyse-crash':     ['dev.comprendre.logs', 'incident.diagnostiquer'],
  'tests':             ['dev.rouge'],
  'revue':             ['dev.revue.code'],
  'audit-securite':    ['dev.revue.securite', 'audit.revue-manuelle'],
  'second-avis':       ['dev.revue.second-avis', 'audit.second-avis'],
  'build-deploiement': ['dev.livrer.build'],
  'git':               ['dev.livrer.git'],
  'device-e2e':        ['dev.livrer.device'],
  'documentation':     ['dev.documenter.docs'],
  'synthese':          ['dev.documenter.rapport', 'recherche.synthetiser'],
};

// Étapes de JUGEMENT (0.41.0) : elles travaillent sur un texte fourni (demande,
// artefacts, diff) et rendent du texte — un model sans harnais d'agent peut les
// tenir. Toutes les autres étapes « texte » sont des étapes d'ACTION : lire le
// projet, écrire, exécuter. Décision utilisateur (réponse n° 7) : « tous les
// models doivent pouvoir agir de manière identique » — tant que l'outillage
// NVIDIA / OpenRouter n'existe pas, ils sont limités au jugement.
export const JUDGE_STEPS = new Set([
  'dev.concevoir', 'dev.liste-tests', 'dev.relecture-tests', 'dev.revue',
  'discussion.comprendre', 'discussion.repondre',
  'routage.lire', 'routage.classifier', 'routage.decomposer', 'routage.rapporter',
  'kg.extraire', 'kg.juger', 'kg.entretien',
  'incident.evaluer',
  'recherche.cadrer', 'recherche.recouper', 'recherche.synthetiser',
  'audit.second-avis',
  'redaction.rediger', 'redaction.relire',
  'reunion.trier',
  'nouveau.cadrage',
  'images.cadrer',
  // Pipelines phase 1: read-only steps of the generics.
  'operations.preparer', 'fichiers.inventorier', 'discussion.verifier', 'redaction.cibler',
  // Design (0.146.0): the critique and the second opinion only look.
  'design.critiquer', 'design.second-avis',
  // Interface (0.180.0): the mockup lives in the run's folder, the decision and the visual review only look.
  'interface.maquetter', 'interface.decider', 'interface.revue',
  // Vidéo « montage » (2026-11-09): the editing plan is written from the earlier artefacts.
  'video.plan',
]);
for (const p of PIPELINES) {
  for (const n of p.flow) {
    for (const s of n.kind === 'loop' ? n.steps : [n]) if (JUDGE_STEPS.has(`${p.id}.${s.id}`)) s.judge = true;
  }
}

/** Toutes les étapes d'un pipeline, boucles aplaties, dans l'ordre. */
export function stepsOf(p) {
  const out = [];
  for (const node of p.flow) {
    if (node.kind === 'loop') for (const s of node.steps) out.push({ ...s, loop: node.id });
    else out.push(node);
  }
  return out;
}

/**
 * Pipelines effectifs = ceux du code + les ajouts ACCEPTÉS depuis la page
 * Models (lacunes signalées, 0.42.0). Les ajouts vivent dans model-routing.json
 * (`custom`), jamais dans ce fichier versionné :
 *   pipelines : [{ id, label, icon, purpose, when, flow }]
 *   steps     : [{ pipeline, after, step: { id, n, title, what, example } }]
 *   variants  : [{ pipeline, step, variant: { id, label, what } }]
 *   attach    : [{ pipeline, when }]   (description complétée)
 * Un ajout qui ne trouve pas sa cible est ignoré (jamais d'exception).
 */
export function applyCustom(custom) {
  const ps = JSON.parse(JSON.stringify(PIPELINES));
  if (!custom || typeof custom !== 'object') return ps;
  const find = (id) => ps.find(p => p.id === id);
  const stepIn = (p, id) => stepsOf(p).find(s => s.id === id);
  for (const cp of custom.pipelines || []) {
    if (!cp?.id || find(cp.id) || !Array.isArray(cp.flow)) continue;
    ps.push({ ...cp, custom: true });
  }
  for (const a of custom.attach || []) {
    const p = find(a?.pipeline);
    if (p && a.when && !String(p.when).includes(a.when)) p.when = `${p.when} Aussi : ${a.when}`;
  }
  for (const s of custom.steps || []) {
    const p = find(s?.pipeline);
    if (!p || !s.step?.id || stepIn(p, s.step.id)) continue;
    const i = p.flow.findIndex(n => n.id === s.after || (n.kind === 'loop' && n.steps.some(x => x.id === s.after)));
    p.flow.splice(i < 0 ? p.flow.length : i + 1, 0, { ...s.step, custom: true });
  }
  for (const v of custom.variants || []) {
    const p = find(v?.pipeline);
    const st = p && stepIn(p, v.step);
    if (!st || st.ref || !v.variant?.id) continue;
    st.variants = st.variants || [];
    if (!st.variants.some(x => x.id === v.variant.id)) st.variants.push({ ...v.variant, custom: true });
  }
  for (const p of ps) {
    for (const n of p.flow) for (const s of n.kind === 'loop' ? n.steps : [n]) if (JUDGE_STEPS.has(`${p.id}.${s.id}`)) s.judge = true;
  }
  return ps;
}

/** Cases assignables : `pipeline.étape` et `pipeline.étape.variante`. Les renvois n'en ont pas. */
export function slotsOf(pipelines = PIPELINES) {
  const slots = [];
  for (const p of pipelines) {
    for (const s of stepsOf(p)) {
      // A reference has no case; neither has a step done by the program (phase 1),
      // a stopping point decided by the user (video montage, 2026-11-09) nor a step
      // shown as a tool (user decision 2026-11-09, « C »; its old settings stay in
      // model-routing.json, unread: the engine never asks these steps for a model).
      if (s.ref || s.code || s.user || s.outil) continue;
      const need = s.need || T;
      const judge = !!s.judge;
      slots.push({ id: `${p.id}.${s.id}`, pipeline: p.id, step: s.id, label: `${p.label} · ${s.n} ${s.title}`, need, judge });
      for (const v of s.variants || []) {
        slots.push({ id: `${p.id}.${s.id}.${v.id}`, pipeline: p.id, step: s.id, variant: v.id, label: `${p.label} · ${s.n} ${s.title} · ${v.label}`, need: v.need || need, judge });
      }
    }
  }
  return slots;
}
