# Piloter le Chrome de rog depuis stephane — mode d'emploi

Ce que cela permet : l'orchestrateur de **stephane** ouvre des pages, clique, lit et
fait des captures dans un **Chrome dédié de rog**, comme s'il était sur stephane.

Comment : rog fait tourner un serveur SSH joignable **seulement par Tailscale**, et
**seulement avec la clé de stephane** (aucun mot de passe). Sur rog, un « Chrome
piloté » avec son **propre profil** ouvre le pilotage à distance (DevTools) sur
`127.0.0.1` seulement. stephane ouvre un tunnel SSH vers ce port : le Chrome de rog
apparaît sur stephane à l'adresse `http://127.0.0.1:9334` (port 9333 sur rog ; 9334
sur stephane, où un Chrome local tient déjà 9333).

Votre Chrome personnel de rog n'est jamais touché : autre profil, autre processus.

---

## 0. Déjà fait sur stephane

- Clé dédiée générée (sans phrase de passe, voir « Choix de la clé » plus bas) :
  `C:\Users\steph\.ssh\orchestrateur-rog\id_ed25519` (privée, ne quitte jamais
  stephane) et `id_ed25519.pub` (publique, à copier sur rog).
- Adresse de rog enregistrée : `C:\Users\steph\.ssh\orchestrateur-rog\rog.json`.

Pour la refaire un jour : `node scripts\remote-browser.mjs keygen rog` puis
`node scripts\remote-browser.mjs init rog --host <IP Tailscale de rog>`.

## 1. Copier 4 fichiers sur rog

Les trois scripts de `docs\rog\` et la clé **publique** :

- `setup-rog.ps1`, `remove-rog.ps1`, `chrome-pilote.ps1`
- `C:\Users\steph\.ssh\orchestrateur-rog\id_ed25519.pub`

Par Taildrop, depuis stephane (dans `I:\Dev\orchestrateur-dev`) :

    tailscale file cp docs\rog\setup-rog.ps1 docs\rog\remove-rog.ps1 docs\rog\chrome-pilote.ps1 C:\Users\steph\.ssh\orchestrateur-rog\id_ed25519.pub rog:

puis sur rog : `mkdir C:\orchestrateur-rog` et `tailscale file get C:\orchestrateur-rog`.
Une clé USB ou un dossier partagé conviennent aussi. **Ne copiez jamais le fichier
`id_ed25519` sans `.pub`.**

## 2. Sur rog : installer (PowerShell « Exécuter en tant qu'administrateur »)

    cd C:\orchestrateur-rog
    Unblock-File .\*.ps1
    powershell -ExecutionPolicy Bypass -File .\setup-rog.ps1 -PublicKey .\id_ed25519.pub

Le script (relançable sans risque) :

1. installe et démarre OpenSSH Server (démarrage différé, relancé s'il tombe) ;
2. le fait écouter **seulement** sur l'adresse Tailscale de rog ; pare-feu : le port
   22 n'est ouvert que depuis `100.64.0.0/10` (Tailscale), la règle Windows par
   défaut qui l'ouvre à tous est désactivée ; un SSH déjà en place (autre port, autre
   compte) est gardé, voir « Garder un SSH existant » plus bas ;
3. clé seulement : `PasswordAuthentication no`, `AuthenticationMethods publickey`,
   `AllowUsers orchestrateur` ;
4. crée le compte **`orchestrateur`**, non administrateur, caché de l'écran de
   connexion, mot de passe aléatoire que personne ne connaît, et y installe la clé de
   stephane **limitée au seul tunnel vers `127.0.0.1:9333`** (pas de terminal, aucune
   commande, pas de sftp, pas d'autre port : `command="exit 1"` sur la clé et
   `ForceCommand exit 1` dans sshd, depuis 0.176.2) ;
5. crée sur le bureau le raccourci **« Chrome pilote (orchestrateur) »** ;
6. affiche un **CONTRÔLE FINAL** : sshd en marche, adresse d'écoute (votre IP
   Tailscale:22 uniquement), mot de passe refusé, compte autorisé, tunnel permis,
   règle de pare-feu, **empreinte de rog** (notez-la pour l'étape 4).

La vue « par compte » (`sshd -T -C user=orchestrateur…`) échoue quand on la lance en
administrateur plutôt qu'en SYSTEM : la section Windows par défaut `Match Group
administrators` doit ouvrir un jeton de l'utilisateur (« ga_init, unable to resolve
user orchestrateur »). Ce n'est pas un refus de connexion : sshd, lui, tourne en
SYSTEM. Depuis 0.176.2 le contrôle le dit, affiche les réglages globaux et le bloc
`Match User` tel qu'écrit ; la vraie preuve est la connexion depuis stephane.

S'il signale « sshd_config contient aussi ces réglages » (un ancien SSH sur rog, par
exemple un port 4977 ou un compte `sshtmp`), ces lignes sont laissées telles quelles :
lisez-les, et retirez-les vous-même si elles ne servent plus. Une autre `ListenAddress`
ou un autre `AllowUsers` ajoutent, eux, une écoute ou un compte.

### Garder un SSH existant (autre port, autre compte)

**Incident du 2026-11-27.** Avant la correction du 2026-11-27, le script coupait un SSH déjà en place :
sa ligne `ListenAddress <IP Tailscale>:22` rendait sans effet un `Port 4977` existant
(dès qu'une `ListenAddress` porte un port, sshd n'écoute plus que là), et
`AllowUsers orchestrateur` refusait tout autre compte, dont `sshtmp`. Ce n'était pas
une expiration : c'est notre installation du 11/11 qui a coupé l'accès `sshtmp`.

Depuis cette correction :

- chaque ligne `Port N` déjà présente dans `sshd_config` est **gardée d'office** : le
  script ajoute `ListenAddress <IP Tailscale>:N` et ouvre N dans sa règle de pare-feu,
  **depuis Tailscale seulement** (comme le 22). `-KeepPort N` fait de même pour un port
  sans ligne `Port` ;
- `-KeepUser <compte>` garde un compte existant dans `AllowUsers`. Il garde son accès
  par clé ; les limites du tunnel (`ForceCommand exit 1`, `PermitOpen`, pas de
  terminal) restent dans le seul bloc `Match User orchestrateur` et ne le touchent
  pas. Aucun mot de passe n'est activé (`PasswordAuthentication no` reste global) ;
- ces choix sont enregistrés (`state.json`) : une relance sans option les garde ;
  `-ResetKeep` les oublie ;
- le contrôle final affiche chaque écoute attendue (`OK` ou `MANQUE`), les comptes
  autorisés, et signale les comptes qui ont une clé SSH mais que sshd refuse (avec
  l'option qui les garde).

**Remettre `sshtmp` (port 4977) sur rog.** Depuis stephane, dans
`I:\Dev\orchestrateur-dev` (une fois cette version intégrée) :

    tailscale file cp docs\rog\setup-rog.ps1 rog:

puis sur rog, dans un PowerShell « Exécuter en tant qu'administrateur » :

    tailscale file get --conflict=overwrite C:\orchestrateur-rog
    cd C:\orchestrateur-rog
    Unblock-File .\setup-rog.ps1
    powershell -ExecutionPolicy Bypass -File .\setup-rog.ps1 -PublicKey .\id_ed25519.pub -KeepPort 4977 -KeepUser sshtmp

Attendu dans le CONTRÔLE FINAL : `Ecoute attendue : <IP Tailscale>:22 OK` et
`…:4977 OK`, `Comptes autorises : orchestrateur, sshtmp`, et le bloc
`Match User orchestrateur` avec `ForceCommand exit 1`. Le redémarrage de sshd ferme
un tunnel Chrome ouvert : il se rouvre à la tâche suivante (`remote-browser.mjs open rog`).
Si `id_ed25519.pub` n'est plus dans `C:\orchestrateur-rog`, recopiez-le avec le script
(étape 1).

**Variante compte administrateur** (déconseillée) : `-Mode Admin -AdminUser <votre
compte>`. La clé va alors dans `C:\ProgramData\ssh\administrators_authorized_keys`
(Windows ignore le fichier personnel pour les administrateurs). Avec `-AllowShell`
en plus, qui détient la clé devient administrateur de rog.

| Compte dédié (par défaut) | Votre compte administrateur |
| --- | --- |
| + une clé volée ne permet pas d'administrer rog | − avec `-AllowShell`, la clé = administrateur de rog |
| + révocable en supprimant le compte | − révoquer = éditer le fichier de clés des administrateurs |
| − ne peut ni lancer ni fermer le Chrome de votre session (vous le faites avec le raccourci) | + pourrait un jour administrer rog à distance |

## 3. Sur rog : lancer le Chrome piloté

Double-cliquez sur **« Chrome pilote (orchestrateur) »**. Une nouvelle fenêtre Chrome,
vide, s'ouvre avec son propre profil (`%LOCALAPPDATA%\OrchestrateurChrome`). Pour
vérifier :

    powershell -ExecutionPolicy Bypass -File C:\orchestrateur-rog\chrome-pilote.ps1 -Check

Attendu : « Port DevTools 9333 : 127.0.0.1 (chrome) OK (boucle locale seulement) ».

Pour l'arrêter : fermez sa fenêtre, ou `chrome-pilote.ps1 -Stop`. **Règle
permanente : on ne ferme jamais tous les Chrome**, seulement celui du profil dédié ;
c'est ce que fait `-Stop`.

## 4. Sur stephane : ouvrir le tunnel et vérifier

Dans `I:\Dev\orchestrateur-dev` (ou `I:\orchestrateur` une fois la version passée en
prod) :

    node scripts\remote-browser.mjs open rog
    node scripts\remote-browser.mjs check rog

Attendu : « Tunnel ouvert (pid …) — Chrome/… — http://127.0.0.1:9334 ».

**Avant** la première connexion, enregistrez l'empreinte de rog après l'avoir comparée
à celle du contrôle final (sinon la première connexion l'accepte sans comparaison) :

    C:\Windows\System32\OpenSSH\ssh-keyscan.exe -t ed25519 <IP Tailscale de rog> > C:\Users\steph\.ssh\orchestrateur-rog\known_hosts
    C:\Windows\System32\OpenSSH\ssh-keygen.exe -lf C:\Users\steph\.ssh\orchestrateur-rog\known_hosts

Les deux `SHA256:…` doivent être identiques ; sinon, supprimez ce `known_hosts` et
n'allez pas plus loin.

## 5. Premier essai : une page dans le Chrome de rog, et une capture

    node scripts\remote-browser.mjs screenshot https://example.com C:\temp\rog-essai.png --browser rog

Sur rog, un onglet s'ouvre sur example.com puis se referme ; sur stephane, la capture
est écrite dans `C:\temp\rog-essai.png` (le dossier doit exister).

## 6. Fermer

    node scripts\remote-browser.mjs close rog

Ferme seulement le tunnel ouvert par l'orchestrateur (son pid est vérifié avant).

## 7. Faire utiliser le Chrome de rog par un musicien

Par défaut, rien ne change : chaque musicien garde le Chrome local. Le choix se fait,
dans cet ordre (le premier gagne) :

1. **pour une tâche** : `--browser rog` (ou `--browser local`) sur la commande, ou la
   variable `ORCH_BROWSER=rog` ;
2. **pour un projet** : `"browser": "rog"` dans son entrée de `config.json` ;
3. **pour toute la flotte** : `"defaults": {"browser": "rog"}` ;
4. sinon le Chrome local.

Dans un script Playwright d'un musicien :

    import { connectBrowser } from 'I:/orchestrateur/scripts/remote-browser.mjs';
    const { kind, browser, endpoint } = await connectBrowser(); // ouvre le tunnel au besoin
    if (kind === 'local') { /* lancer le Chrome local comme avant */ }
    const page = await browser.contexts()[0].newPage();
    // … puis page.close() ; ne fermez pas le navigateur de rog.

Adresse seule (pour un autre outil) :
`node scripts\remote-browser.mjs endpoint --ensure` → `http://127.0.0.1:9334` ou `local`.

MCP chrome-devtools (session Claude interactive de stephane ; les musiciens tournent
sans MCP externe, `--strict-mcp-config`) :

    claude mcp add chrome-devtools-rog -- npx chrome-devtools-mcp@latest --browserUrl=http://127.0.0.1:9334

## 8. Risques — à lire

- **Qui contrôle stephane contrôle ce Chrome de rog**, et tout compte qui y est
  connecté (n'importe quel programme de stephane peut joindre `127.0.0.1:9334` quand
  le tunnel est ouvert). **Ne connectez dans le Chrome piloté que les comptes utiles
  aux tâches**, jamais votre messagerie, votre banque ou votre gestionnaire de mots
  de passe.
- La clé privée de stephane n'a pas de phrase de passe : qui la vole peut ouvrir le
  même tunnel depuis le réseau Tailscale. Elle ne donne **que** ce tunnel (clé
  limitée côté rog, compte non administrateur). En cas de doute : `remove-rog.ps1`,
  puis `keygen` d'une nouvelle clé.
- Sur rog, tout programme local peut aussi piloter ce Chrome tant qu'il tourne
  (c'est le fonctionnement du port DevTools) : fermez-le quand il ne sert pas.
- Chrome n'est jamais ouvert au réseau : pas de `--remote-debugging-address`, pas
  de `--remote-allow-origins` (une page web ne peut pas le piloter).

## 9. Tout retirer

Sur rog (administrateur) :

    powershell -ExecutionPolicy Bypass -File C:\orchestrateur-rog\remove-rog.ps1

Il arrête seulement le Chrome piloté, supprime son raccourci et son profil
(`-KeepChromeProfile` pour garder le profil), retire la clé, les blocs ajoutés à
`sshd_config`, la règle de pare-feu, réactive la règle par défaut si elle l'était,
supprime le compte `orchestrateur`, et désinstalle OpenSSH Server s'il l'avait
installé (`-KeepOpenSsh` pour le garder). Sur stephane : supprimer
`C:\Users\steph\.ssh\orchestrateur-rog`.

## 10. Dépannage (codes de `remote-browser.mjs`)

| Code | Message | Que faire |
| --- | --- | --- |
| 2 | rog injoignable | rog allumé ? `tailscale status` sur stephane : rog en ligne ? sshd démarré sur rog ? |
| 3 | Chrome piloté ne répond pas | lancer le raccourci sur rog ; le tunnel reste ouvert |
| 4 | rog refuse la clé | relancer `setup-rog.ps1 -PublicKey …` avec la bonne `.pub` |
| 5 | port local pris | un autre programme utilise 9334 sur stephane : `init rog --host … --local-port 9335` |
| 6 | clé d'hôte changée | rog réinstallé ? comparer l'empreinte, puis retirer la ligne de `known_hosts` |
| 64 | réglage manquant | suivre le message (`keygen`, `init`) |

## Choix de la clé

**Sans phrase de passe**, parce que le tunnel est ouvert par des tours de l'orchestrateur
sans personne devant l'écran. L'agent SSH de Windows (clé chiffrée dans le compte
Windows) aurait évité le fichier en clair, mais demande d'activer un service en
administrateur, et tout programme de la session pourrait l'utiliser de la même façon.
La protection retenue est côté rog : clé limitée au seul tunnel, compte sans droits.
Le fichier est réservé à votre compte (et SYSTEM / Administrateurs), hors du dépôt,
jamais lu par l'orchestrateur (seul son chemin est passé à `ssh`).

## Sources vérifiées (2026-11-11)

- OpenSSH Server sous Windows : <https://learn.microsoft.com/en-us/windows-server/administration/openssh/openssh_install_firstuse>
- Clés, `administrators_authorized_keys` et ses droits : <https://learn.microsoft.com/en-us/windows-server/administration/openssh/openssh_keymanagement>
- `sshd_config` sous Windows (AllowUsers en minuscules, Match) : <https://learn.microsoft.com/en-us/windows-server/administration/openssh/openssh-server-configuration>
- Chrome 136 : `--remote-debugging-port` ignoré sur le profil par défaut, `--user-data-dir` obligatoire : <https://developer.chrome.com/blog/remote-debugging-port>
- Liaison à 127.0.0.1 par défaut : <https://chromium.googlesource.com/chromium/src/+/main/chrome/browser/devtools/remote_debugging_server.cc>
- Contrôle d'origine (`--remote-allow-origins`, sans en-tête Origin = accepté) et d'hôte : <https://chromium.googlesource.com/chromium/src/+/master/content/browser/devtools/devtools_http_handler.cc>
- MCP chrome-devtools, `--browserUrl` : <https://developer.chrome.com/docs/devtools/agents/get-started/configuration>
