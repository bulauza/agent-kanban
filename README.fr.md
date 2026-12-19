<div align="center">

<img src="docs/images/icon.png" alt="" width="96" />

# Worktree Kanban

<strong>Un tableau pour enchaîner des agents de code IA en organigrammes, où les humains prennent les décisions clés.</strong><br />
Implémentez avec Codex, relisez avec Claude et renvoyez le travail si besoin. La fusion reste votre décision.

[Site web](https://kazuya83.github.io/worktree-kanban/) · [Télécharger](https://github.com/kazuya83/worktree-kanban/releases/latest)

[![Release](https://img.shields.io/github/v/release/kazuya83/worktree-kanban?label=release&color=3b5bfd)](https://github.com/kazuya83/worktree-kanban/releases/latest)
[![Platforms](https://img.shields.io/badge/platforms-Mac%20%7C%20Windows%20%7C%20Linux-52525B)](https://github.com/kazuya83/worktree-kanban/releases/latest)
[![Pipeline](https://img.shields.io/badge/pipeline-Codex%20%E2%86%92%20Claude%20%E2%86%92%20you-0891B2)](docs/images/en/feature-pipeline.gif)
[![Agents](https://img.shields.io/badge/agents-Claude%20Code%20%7C%20Codex%20%7C%20Antigravity%20%7C%20Gemini%20%7C%20Cursor%20%7C%20OpenCode%20%7C%20Copilot%20%7C%20Amp%20%7C%20Pi%20%7C%20Droid-7C3AED)](https://github.com/kazuya83/worktree-kanban#readme)
[![License](https://img.shields.io/badge/license-FSL--1.1--ALv2-52525B)](LICENSE)

[English](README.md) · [日本語](README.ja.md) · [Español](README.es.md) · [Français](README.fr.md) · [简体中文](README.zh-CN.md)

</div>

<div align="center">

![Démonstration : décrire un flux en langage naturel, voir Codex implémenter et Claude relire puis renvoyer le travail, approuver une commande, vérifier le diff et fusionner](docs/images/fr/demo.gif)

</div>

Application de bureau (Electron, Mac / Windows / Linux) qui lance en parallèle les CLI d'agents de code IA (Claude Code / Codex CLI / Antigravity CLI / Gemini CLI / Cursor CLI / OpenCode / Copilot CLI / Amp / Pi / Droid), chaque tâche dans son propre git worktree, et les suit sur un tableau kanban. **Elle ne se limite pas à un seul dépôt : elle peut aussi faire avancer en même temps des tâches de plusieurs dépôts.**

![Tableau : colonnes À faire, En cours, Revue et Terminé. Les cartes en cours affichent une question, une attente d'approbation ou un travail en cours](docs/images/fr/board.png)

## Nouveautés de la 0.3.0

La 0.3.0 est une mise à jour majeure. L'application a un nouveau look, et de nombreuses fonctions réduisent le temps pendant lequel les agents attendent les personnes ainsi que le temps de revue. La liste complète est dans les [notes de version](https://github.com/kazuya83/worktree-kanban/releases/tag/v0.3.0) et le [CHANGELOG](CHANGELOG.md#030).

- **Nouveau look** — une palette du bleu marine au violet en thème sombre et clair, des cartes qui se soulèvent, glissent et rebondissent, et des célébrations quand une tâche est terminée ou fusionnée (atténuables ou désactivables).
- **Tout ce qui vous attend, au même endroit** — l'écran « Approbations et questions », « Pendant votre absence », la recherche dans tout (⌘K / Ctrl+K), une chronologie des attentes de personnes, et « Plus tard » pour mettre des tâches de côté.
- **Revue plus rapide** — marqueurs de risque sur le diff, visite guidée des changements, questions sur une ligne du diff, liste de critères de fin, résultats de tests sur la carte, écrans avant/après, et l'agent qui vérifie lui-même ses changements à l'écran.
- **Plus de contrôle sur l'exécution** — priorités et ordre d'exécution, revue d'un plan avant l'implémentation, choix du modèle par tâche, estimations et budgets, références `@` / `#` en écrivant les instructions, et saisie vocale.
- **Moins de fusions bloquées** — file de fusion, rattrapage de la branche de base, alerte précoce quand des tâches touchent les mêmes fichiers, et repérage des tests instables.
- **L'application apprend votre dépôt** — carte du dépôt, notes « ce qui a été appris », enregistrements de décisions d'architecture (ADR) et propositions d'amélioration.
- **Prise en main** — au premier lancement, une fenêtre d'accueil vérifie vos outils et vous guide avec un dépôt d'entraînement.

## Pourquoi Worktree Kanban ?

- **Des agents en organigramme** — décrivez un flux en langage naturel ou dessinez-le, et les agents se passent le travail étape par étape, en suivant branches, boucles et étapes parallèles.
- **L'avancement d'un coup d'œil** — chaque agent devient un robot en pixel art qui travaille directement sur sa carte. Modification, exécution de commandes, attente d'approbation ou de revue : tout se voit en mouvement, et dans l'onglet Progression le robot parcourt une route de drapeaux TODO et saute à l'arrivée.
- **Vous gardez la main** — vérifiez le diff avant de fusionner ou d'ouvrir une PR. Avec Claude Code, Codex et Cursor, vous approuvez aussi les actions sur la carte.
- **Moins d'attente des personnes** — les approbations et questions de tous les dépôts sur un seul écran, traitées au clavier, et une chronologie qui montre où les tâches ont attendu.
- **Une tâche, un worktree** — chaque tâche a son propre worktree git et sa branche : elles n'entrent en conflit ni entre elles ni avec votre arbre de travail.
- **Plusieurs dépôts à la fois** — ouvrez jusqu'à 5 dépôts en onglets ; changer d'onglet n'arrête rien. « Tous » affiche sur un seul tableau les cartes de tous les dépôts ouverts, avec une couleur par dépôt.
- **Les CLI que vous utilisez déjà** — Claude Code, Codex CLI, Antigravity CLI, Gemini CLI, Cursor CLI, OpenCode, Copilot CLI, Amp, Pi et Droid, avec votre connexion et vos réglages actuels.
- **Contrôle à distance Mac ⇄ Windows** — faites tourner les agents sur un PC et pilotez le même tableau depuis l'autre : approuvez, répondez aux questions, envoyez des instructions et fusionnez.
- **Tout en local** — l'état du tableau reste sur votre machine. Il n'y a pas de serveur externe. Votre machine communique directement avec les services que vous connectez.

## Fonctionnement

```mermaid
flowchart LR
    C["PC client"] -- "Tunnel SSH" --> B
    subgraph H["PC hôte"]
        B["Tableau"] --> W1["worktree et branche 1"] --> A1["CLI de l'agent"]
        B --> W2["worktree et branche 2"] --> A2["CLI de l'agent"]
        A1 --> R["Votre dépôt"]
        A2 --> R
    end
    R -- "Fusion / PR" --> O(("main"))
```

- **1 tâche = 1 worktree = 1 branche.** Elle crée un worktree dans `<repo>.worktrees/<id>`, à côté du dépôt, et travaille sur une branche `agent/<résumé>-<id>`. Les tâches ne se gênent pas entre elles, ni avec l'arbre de travail que vous avez ouvert
- **L'agent est la CLI, lancée telle quelle.** Claude Code s'exécute avec `claude -p --input-format stream-json --output-format stream-json`, et sa sortie s'affiche sur la carte comme journal. La connexion, le modèle, `CLAUDE.md` et les skills sont ceux que vous utilisez dans le terminal
- **L'approbation passe par `--permission-prompt-tool` de Claude Code, `codex app-server` de Codex et ACP pour Cursor, Gemini, OpenCode et Copilot (`cursor-agent acp`, etc.).** Seules les actions que le mode de permission ou `--allowedTools` (le réglage des outils autorisés de Worktree Kanban) n'autorise pas tout seul apparaissent sur la carte comme attente d'approbation
- **Une fois terminé, vous intégrez le travail par un merge (`--no-ff`) ou en ouvrant une PR / MR (`gh` pour GitHub, l'API pour GitLab).** Vous choisissez la branche cible, et vous pouvez pousser vers origin après le merge
- L'état du tableau est enregistré dans `board.json`, dans le dossier userData d'Electron. Il n'y a pas de serveur externe

En dehors de Claude Code, les fonctions disponibles dépendent de la CLI. L'approbation sur la carte fonctionne avec Codex, Cursor, Gemini, OpenCode et Copilot, et les questions à choix multiples avec Codex et Cursor. btw est transmis à Codex sans interrompre son travail, et les CLI passant par ACP (Cursor, Gemini, OpenCode, Copilot, et Amp ou Pi avec un adaptateur) interrompent le travail en cours puis continuent avec le message. Le coût s'affiche quand une CLI ACP le signale. Rien de cela n'est disponible avec Antigravity ni Droid (voir [docs/agents.md](docs/agents.md) (English)).

## Fonctions principales

### L'avancement d'un coup d'œil : un robot montre où en est chaque tâche
Chaque agent a son robot en pixel art, qui mime ce qu'il est en train de faire. Un simple coup d'œil au tableau suffit pour savoir ce que fait chaque tâche et où vous êtes attendu, sans lire les journaux.

![Le robot de chaque carte travaille et, dans l'onglet Progression, il parcourt une route de drapeaux TODO et saute à l'arrivée quand la tâche est terminée](docs/images/fr/feature-progress.gif)

- **Sur la carte** : le robot est assis à un bureau, et une bulle montre ce qu'il fait (modifier des fichiers, lancer une commande, chercher dans le code, consulter le web, etc.). Son antenne clignote quand il attend votre approbation ou votre réponse, et une barre en segments montre l'avancement des TODO. À chaque TODO terminé, des étincelles jaillissent de son segment
- **Dans l'onglet Progression** : le robot marche sur une route de drapeaux TODO jusqu'au TODO en cours. Les drapeaux terminés flottent en vert. Quand la tâche attend votre revue, le robot attend juste avant l'arrivée ; quand elle est terminée, il saute à l'arrivée sous une pluie de confettis. Si l'exécution s'arrête, un nuage de pluie apparaît au-dessus de sa tête
- **Combien de temps avant la revue** : une tâche en cours affiche son avancement et le temps restant estimé, par exemple « 60 % · environ 8 min restantes », à côté de la barre de la carte et dans l'onglet Progression. L'avancement vient des TODO de l'agent s'il en a, sinon de `[[PROGRESS:nombre]]` que l'agent écrit dans ses réponses (l'application ajoute cette règle aux instructions). Activez « Demander à l'agent de toujours créer une liste de TODO en commençant le travail » dans les réglages Tâche (par projet, désactivé par défaut) pour qu'il crée des TODO même pour un petit travail ou une instruction supplémentaire. Le temps restant est calculé à partir du temps écoulé et de l'avancement. Pour une tâche parente avec des sous-tâches et pour les Pipelines, l'estimation couvre toute la tâche : les sous-tâches ou étapes terminées plus celles en cours. Si vous envoyez une instruction supplémentaire à une tâche en revue, l'avancement et le temps restant ne comptent que le travail de cette instruction jusqu'au retour en revue (les TODO terminés de l'exécution précédente ne sont pas utilisés)
- Chaque agent (Claude Code, Codex, Gemini, etc.) a sa propre couleur de robot, et les agents personnalisés prennent la couleur que vous choisissez
- Si « Réduire les animations » est activé dans votre système, le robot est affiché en image fixe

### Approbations et questions au même endroit

Le bouton « Approbations et questions » en haut liste toutes les demandes d'approbation, questions des agents et questions de spécification des tâches de tous les dépôts, de la plus ancienne à la plus récente. Traitez-les au clavier (J / K pour se déplacer, Y pour autoriser ou répondre, N pour refuser, 1–9 pour choisir une option). Les approbations similaires, comme le même type de commande, sont regroupées pour être autorisées ensemble.

![Approbations et questions : deux approbations similaires « npm test » de dépôts différents regroupées en une entrée, et une question d'un agent](docs/images/fr/inbox.png)

### Chronologie

L'écran « Chronologie » du menu place les tâches sur un axe du temps (24 heures, 3 jours ou 7 jours) et montre combien de temps elles ont tourné, attendu dans la file, attendu une approbation ou une réponse, et attendu la revue, avec les plus longues attentes de personnes en haut.

![Chronologie : barres par tâche pour l'exécution, l'attente d'approbation et l'attente de revue, avec un résumé du temps d'attente des personnes](docs/images/fr/timeline.png)

### Piloter depuis un autre PC (RC)

Vous pouvez piloter le tableau du PC qui fait tourner les agents (l'hôte) depuis Worktree Kanban sur un autre PC (le client). Mac ou Windows peuvent être l'hôte, et l'un ou l'autre peut être le client. Sur le client, vous approuvez, répondez aux questions, envoyez des instructions supplémentaires, mergez, etc., comme sur l'écran de l'hôte.

![Se connecter depuis un autre PC et approuver sur le tableau de l’hôte](docs/images/fr/feature-remote.gif)

- L'application hôte n'écoute que sur `127.0.0.1`. L'application cliente se connecte avec un tunnel `ssh -N -L` : l'hôte n'a donc besoin que d'un serveur SSH. Pour vous connecter depuis l'extérieur, utilisez Tailscale ou un réseau du même genre
- SSH se connecte avec une clé. Dans les « Réglages RC » du client, créez une clé ed25519 (`~/.ssh/agent-kanban_ed25519`) et enregistrez la clé publique dans les « Réglages RC » de l'hôte
- La première fois, l'appairage se fait avec un code à 6 chiffres affiché sur l'hôte. Ensuite, un jeton enregistré reconnecte la destination précédente

![Réglages RC du client (destination SSH et clé)](docs/images/fr/rc-settings.png)

![Pilotage du tableau de l'hôte depuis le client (en haut : « Contrôle à distance → SSH 100.101.102.103 »)](docs/images/fr/rc-client.png)

La procédure, et comment réparer une connexion qui échoue, se trouve dans [docs/remote.md](docs/remote.md) (English).

### Utiliser depuis le téléphone
Où que vous soyez, vous pouvez voir le tableau dans le navigateur du téléphone (Safari sur iPhone, Chrome sur Android), créer des tâches, envoyer des instructions complémentaires, approuver et répondre aux questions. Rien n'est à installer sur le téléphone.

- L'application du PC démarre [Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/) (`cloudflared`, gratuit) et crée une URL HTTPS. Aucune redirection de port sur le routeur n'est nécessaire. Choisissez un Quick Tunnel sans compte, ou un tunnel nommé dont l'URL ne change pas
- Cliquez sur « Téléphone » en haut, puis sur « Connecter un téléphone », et scannez le code QR avec le téléphone. Les jetons expirent après 30 jours, et vous pouvez révoquer un téléphone connecté à tout moment
- La fusion, les PR et la modification des réglages ne sont pas disponibles depuis le téléphone. Les agents tournent toujours sur le PC, et cela ne fonctionne que tant que l'application est ouverte sur le PC

La procédure, et comment réparer une connexion qui échoue, se trouve dans [docs/mobile.md](docs/mobile.md) (English).

### Utiliser depuis d'autres outils (CLI et MCP)
Les agents et les scripts peuvent créer des tâches, consulter leur état et les piloter : démarrer, approuver, répondre, fusionner, ouvrir des PR, supprimer et lancer des Pipelines.

- `wtk` est une commande pour le terminal et les scripts (`wtk create "Fix the login bug" --start`, `wtk tasks`, `wtk merge <id>`). Installez-la depuis Réglages > « CLI / MCP »
- `wtk mcp` est un serveur MCP, pour que Claude Code et d'autres agents pilotent eux-mêmes le tableau
- Si l'application n'est pas lancée, wtk la démarre en mode résident. D'autres ordinateurs peuvent l'utiliser via un tunnel SSH après un appairage avec un code à usage unique

Voir [docs/cli.md](docs/cli.md) (English).

Également : changer l'état (colonne) d'une carte par glisser-déposer, messages à un agent en cours d'exécution (btw), pièces jointes image et fichier, compétition (plusieurs agents résolvent la même tâche), et dépôts WSL sous Windows. L'utilisation est résumée dans [docs/usage.md](docs/usage.md) (English).

### Pipeline : décrivez un flux en langage naturel et lancez vos tâches dessus
Écrivez le flux voulu en langage naturel, par exemple « implémenter avec Codex, relire avec Claude et revenir à l’implémentation s’il y a des corrections à faire », et l’agent construit l’organigramme. Choisissez ce Pipeline en créant une tâche : les agents se passent le travail étape par étape, en suivant ses branches et ses boucles. Vous pouvez aussi modifier l’organigramme à la main.

![Écrire un flux en langage naturel, le choisir pour une nouvelle tâche, puis voir les étapes avancer et revenir en arrière après une relecture](docs/images/fr/feature-pipeline.gif)

Les détails sont dans [docs/agents.md](docs/agents.md) (English).

### Sous-tâches
Quand une tâche est grande, l’agent peut proposer de la découper en sous-tâches. Elles partent de la branche parente, avancent en parallèle ou dans l’ordre, et y sont fusionnées une fois terminées. Une seule sous-tâche peut aussi être démarrée, et les sous-issues GitHub, GitLab, Linear et Jira sont prises en charge.

![Accepter la proposition de découpage, puis voir les sous-tâches avancer et être fusionnées](docs/images/fr/feature-subtasks.gif)

### Exécuter automatiquement jusqu’à la fin
Activez « Mener automatiquement les nouvelles tâches jusqu’à la fin » dans les paramètres du projet : vous ne répondez plus qu’aux questions de spécification. Ensuite, la tâche ne s’arrête plus pour les approbations ni les questions : elle passe par les tests, une relecture par un autre agent, une PR et la CI, puis est fusionnée automatiquement (dès la création de la PR s’il n’y a pas de CI). Si quelque chose ne peut pas être corrigé ou en cas de conflit, elle s’arrête et vous prévient, et « Reprendre l’auto » repart de là. Désactivé par défaut (voir [docs/usage.md](docs/usage.md) (English)).

### Lancer plusieurs dépôts en parallèle

Les dépôts s'ouvrent en onglets (5 au plus). Changer d'onglet n'arrête pas les tâches des autres dépôts. Un onglet qui n'est pas sélectionné affiche **combien de tâches tournent** (bleu) et **combien attendent une action de votre part** (approbation, question, etc., en orange) : les onglets suffisent pour voir quel dépôt a besoin de vous. La limite du nombre de tâches lancées en même temps (le réglage correspondant) est partagée par tous les dépôts. Avec deux onglets ou plus, **Tous**, à gauche des onglets, affiche les cartes de tous les dépôts ouverts sur un seul tableau (Todo, En cours, Revue, Terminé), chaque carte ayant la couleur de son dépôt. Les cartes qui vous attendent viennent en premier, puis les plus prioritaires ; vous pouvez changer la priorité sur la carte, et les tâches en file affichent leur rang parmi tous les dépôts. Cliquer sur une carte l'ouvre dans l'onglet de son dépôt. La chronologie peut aussi afficher tous les dépôts.

![Changer d’onglet de dépôt pendant que les tâches des autres continuent](docs/images/fr/feature-repos.gif)

![Trois dépôts ouverts en onglets. Les onglets inactifs indiquent combien de tâches tournent et combien attendent une action](docs/images/fr/repo-tabs.png)

Le « + » de la barre d'onglets, ou un clic sur l'onglet ouvert, permet de choisir parmi les dépôts ouverts récemment. Vous pouvez aussi cloner depuis une URL ou créer un nouveau dépôt depuis là.

Vous pouvez ouvrir un dossier qui n'est pas un dépôt git (production vidéo et autre travail qui n'est pas du code). La tâche s'exécute alors directement dans le dossier, sans worktree, et vous la terminez avec « Marquer comme terminée » (détails dans [docs/usage.md](docs/usage.md) (English)).

![Dialogue de choix du dépôt (dépôts récents et ceux ouverts en onglets)](docs/images/fr/repo-switch.png)

### Approbation

Quand une action a besoin d'une permission, vous lisez la commande et l'entrée en entier sur la carte et dans le panneau de détail, puis vous choisissez autoriser, refuser, ou toujours autoriser pour cette tâche. En cas de refus, vous pouvez renvoyer une raison à l'agent.

![Lire la commande complète, puis l’approuver](docs/images/fr/feature-approval.gif)

<details>
<summary>Voir l'écran</summary>

![Carte en attente d'approbation et panneau de détail](docs/images/fr/detail-permission.png)

</details>

### Intégrations (GitHub, GitLab, Linear, Jira, Slack)

Créez des tâches depuis des Issues et gardez leur statut synchronisé. Vous pouvez aussi publier des notifications dans Slack et lancer des tâches depuis Slack.

| Service | Saisie pour la tâche | Corps de la PR / MR | Synchronisation du statut | Ce qu'il faut pour se connecter |
| --- | --- | --- | --- | --- |
| GitHub | `21, 22, 24` | `Closes #21` | Status de GitHub Projects | `gh` |
| GitLab | `12`, `group/project#12`, URL | `Closes #12` | Labels et ouvert / fermé | URL, Personal Access Token (`api`) |
| Linear | `ENG-123`, URL | `Ref ENG-123 <URL>` | État du workflow | Clé d'API |
| Jira | `ABC-123`, URL | `ABC-123 <URL>` | Transition | URL, et un jeton d'API avec e-mail (Cloud) ou un Personal Access Token (Data Center) |

Les instructions sont construites à partir du titre, du corps et des commentaires de l'Issue, et une carte est créée par Issue. Les branches s'appellent par exemple `agent/issue-21-…`. Les sous-issues fonctionnent avec les quatre services, et les commentaires renvoyés sur l'Issue avec GitLab, Linear et Jira.

- **GitLab** : fonctionne avec gitlab.com et les instances auto-hébergées. Si origin appartient au GitLab connecté, l'application utilise l'API au lieu de `gh` pour créer les MR et vérifier les fusions, les conflits et les résultats de pipeline
- **Linear et Jira** : ils ne gèrent que les issues. Les PR et MR sont créées sur l'hébergeur du dépôt. Jira fonctionne avec Cloud et Data Center
- **Slack** : publie les fins de tâche, les échecs et ce qui attend votre confirmation. Les utilisateurs Slack autorisés peuvent lancer une tâche par une mention ou une commande slash dans un canal configuré. Ils peuvent aussi approuver et répondre aux questions avec les boutons des notifications. Par défaut, personne ne peut le faire. Socket Mode évite d'ouvrir un port, mais cela ne fonctionne que pendant que l'application est ouverte

Pour configurer :

1. Dans « Réglages » → « Intégrations », saisissez l'adresse et le jeton, puis enregistrez. Les jetons sont chiffrés avec une clé du stockage sécurisé du système
2. Dans « Réglages » → « Lien avec les Issues », choisissez « Gestionnaire d’issues à utiliser » pour chaque projet
3. Saisissez des numéros ou des URL dans l'onglet Issue de « Nouvelle tâche »

La création de l'application Slack et les détails de chaque service sont dans [docs/integrations.md](docs/integrations.md) (English).

![Saisir des numéros d’Issue pour créer une carte par Issue](docs/images/fr/feature-issue.gif)

<details>
<summary>Voir l'écran</summary>

![Dialogue de création de tâches depuis des Issues](docs/images/fr/issue-dialog.png)

</details>

### Questions de l'agent

Quand Claude Code pose une question avec `AskUserQuestion`, la carte devient une question et un formulaire de réponse s'affiche. Le choix multiple et le texte libre (Autre) sont pris en charge.

![Répondre à une question de l’agent en choisissant une option](docs/images/fr/feature-question.gif)

<details>
<summary>Voir l'écran</summary>

![Formulaire de réponse à une question](docs/images/fr/question.png)

</details>

### worktree et diff

L'onglet « worktree » montre les commits de la branche, les changements non commités, le rapport avec la base, et les autres worktrees du même dépôt. Dans l'onglet « diff », vous choisissez les fichiers modifiés dans un arbre groupé par dossier et vous lisez le diff fichier par fichier.

![Relire le diff, puis fusionner](docs/images/fr/feature-merge.gif)

<details>
<summary>Voir l'écran</summary>

![Onglet worktree](docs/images/fr/worktree.png)

![Onglet diff](docs/images/fr/diff.png)

</details>

### Conversation

Dans « Conversation », vous pouvez interroger l'agent sur le dépôt sans créer de tâche (worktree). Les réponses s'affichent en Markdown. Quand vous voulez qu'il se mette au travail, « En faire une tâche » poursuit cette conversation comme une tâche.

![Poser une question sur le code dans une conversation, puis en faire une tâche](docs/images/fr/feature-chat.gif)

<details>
<summary>Voir l'écran</summary>

![Conversation](docs/images/fr/chat.png)

</details>

### Terminal

Ouvrez un shell dans l'application. L'onglet « Terminal » d'une tâche s'ouvre dans le worktree de cette tâche, et le bouton « Terminal » en haut (Ctrl + `) ouvre un panneau en bas où vous pouvez ouvrir autant de shells que vous voulez, indépendamment des tâches. Les shells continuent de tourner quand vous changez d'onglet ou masquez le panneau, jusqu'à ce que vous les fermiez. Pendant le contrôle à distance, le shell tourne sur l'hôte, et vous pouvez aussi l'autoriser depuis le téléphone.

### Notifications

L'attente d'approbation, les questions, l'attente d'une réponse, l'attente de revue et la fin de tâche s'accumulent sur l'icône de cloche en haut à droite, et une notification de bureau s'affiche aussi. Un clic sur une notification ouvre cette tâche. Elles peuvent aussi aller dans Slack (voir « Intégrations » plus haut).

![Ouvrir une notification pour aller à la carte qui vous attend](docs/images/fr/feature-notifications.gif)

<details>
<summary>Voir l'écran</summary>

![Liste des notifications](docs/images/fr/notifications.png)

</details>

### Résoudre les conflits

Si un merge entre en conflit, la carte devient un conflit. Une fois la branche de base intégrée dans la branche de la tâche, vous pouvez faire résoudre le conflit par l'agent ou le corriger vous-même dans un éditeur. Dans les deux cas, la branche de base ne change pas tant que vous n'avez pas mergé.

![Laisser l’agent résoudre un conflit, puis fusionner](docs/images/fr/feature-conflict.gif)

<details>
<summary>Voir l'écran</summary>

![Résolution d'un conflit](docs/images/fr/conflict.png)

</details>

### Skills et conversations passées

À la création d'une tâche, vous pouvez choisir une skill de Claude Code (elle est passée comme `/nom-de-la-skill`). Vous pouvez aussi choisir une conversation passée de Claude Code (session) et reprendre là où elle s'était arrêtée.

![Choisir une skill et une conversation passée pour une nouvelle tâche](docs/images/fr/feature-skills.gif)

<details>
<summary>Voir l'écran</summary>

![Nouvelle tâche (une skill et une conversation sont choisies)](docs/images/fr/new-task.png)

</details>

### Planificateur de tâches

Depuis le menu de la barre du haut, passez au « Planificateur de tâches » pour gérer, sous forme de cartes, des planifications qui créent et lancent une tâche à une date donnée (une fois, toutes les heures, tous les jours, toutes les semaines ou tous les mois). Vous pouvez enregistrer une tâche du kanban comme planification, et créer tout de suite une tâche à partir d'une planification. Les planifications ne tournent que tant que l'application est ouverte (détails dans [docs/usage.md](docs/usage.md) (English)).

![Enregistrer une vérification quotidienne des dépendances, la lancer tout de suite et voir le résultat sur le tableau](docs/images/fr/feature-scheduler.gif)

## Prérequis

- git
- La CLI de l'agent que vous utilisez (l'un de Claude Code / Codex CLI / Antigravity CLI / Gemini CLI / Cursor CLI / OpenCode / Copilot CLI / Amp / Pi / Droid), déjà connectée
- `gh`, si vous utilisez les Issues et les PR GitHub (vous pouvez aussi l'installer depuis l'application)
- Un jeton pour chaque service connecté (GitLab, Linear, Jira, Slack). Pour les enregistrer, il faut le stockage sécurisé du système (sous Linux, GNOME Keyring, KWallet ou équivalent). Les Issues et MR d'un dépôt GitLab n'ont pas besoin de `gh`

## Installation

**Mac / Linux**

```bash
curl -fsSL https://raw.githubusercontent.com/kazuya83/worktree-kanban/main/install.sh | bash
```

**Windows** (PowerShell)

```powershell
irm https://raw.githubusercontent.com/kazuya83/worktree-kanban/main/install.ps1 | iex
```

Les mêmes commandes mettent à jour vers la dernière version. Vous pouvez aussi mettre à jour depuis l'application : « Réglages » → « Mise à jour de l'application » → « Mettre à jour vers la nouvelle version ». Si vous cochez « Mettre à jour automatiquement quand une nouvelle version sort », elle se remplace et se relance lorsqu'aucune tâche ne tourne. Pour choisir une version, désinstaller, installer depuis un fichier et l'avertissement du premier lancement, voir [docs/install.md](docs/install.md) (English).

## Utilisation

1. Dans « Choisir un dépôt », choisissez le dépôt git sur lequel travailler (vous pouvez aussi cloner depuis une URL ou en créer un nouveau)
2. Dans « Nouvelle tâche », écrivez les instructions et créez-la
3. Quand elle attend une approbation, autorisez-la sur la carte
4. Quand elle passe dans la colonne Revue, vérifiez le diff et appuyez sur « Merge » ou « Créer un PR »

## Documentation

| Document | Contenu |
| --- | --- |
| [Écran et utilisation](docs/usage.md) (English) | Utilisation de chaque fonction : approbation, questions, vérification de la spécification, planificateur de tâches, skills, conversation, btw, merge / PR, état des Issues, notifications, conflits, et le reste |
| [Agents et orchestration](docs/agents.md) (English) | Différences entre Claude Code / Codex / Antigravity / Gemini / Cursor / OpenCode / Copilot / Amp / Pi / Droid, Pipeline et compétition |
| [Réglages](docs/settings.md) (English) | Dev Container par projet (expérimental). Activez cette option uniquement pour les dépôts de confiance. Le conteneur délimite l’isolation. Le bac à sable de Codex y est désactivé, le mode plan est indisponible et acceptEdits peut demander moins de confirmations. Le code du conteneur peut accéder au volume de connexion du projet. Les scripts de préparation, de nettoyage et d’exécution et les appels auxiliaires à l’IA restent sur l’hôte. |
| [Intégrations](docs/integrations.md) (English) | Configurer GitLab, Linear, Jira et Slack, et ce qu'ils peuvent ou non faire |
| [Contrôle à distance](docs/remote.md) (English) | Comment piloter le tableau depuis un autre PC par un tunnel SSH, et comment réparer une connexion qui échoue |
| [Utiliser depuis le téléphone](docs/mobile.md) (English) | Comment piloter le tableau depuis le navigateur du téléphone où que vous soyez (Cloudflare Tunnel), et comment réparer une connexion qui échoue |
| [CLI et MCP](docs/cli.md) (English) | Créer et piloter des tâches depuis des scripts et des agents avec `wtk` et son serveur MCP, aussi depuis un autre ordinateur |
| [Mode résident](docs/headless.md) (English) | Le garder en marche sans fenêtre (aussi sur un serveur Linux) : le planificateur, Slack, la surveillance des Issues et l’hôte de contrôle à distance |
| [Installation](docs/install.md) (English) | Installation, mise à jour, désinstallation, et utilisation d'un dépôt WSL sous Windows |
| [Pour les développeurs](docs/development.md) (English) | Lancer depuis les sources, compiler, publier, comment l'application est faite, et les tests |
| [Migrer depuis Vibe Kanban](https://kazuya83.github.io/worktree-kanban/migrate-from-vibe-kanban.html) (English) | Ce qui a changé chez Vibe Kanban, ce qui est conservé et les étapes de migration |
| [Migrer depuis Conductor](https://kazuya83.github.io/worktree-kanban/migrate-from-conductor.html) (English) | Ce qui change chez Conductor, comment exporter les données Cloud, ce qui est conservé et les étapes de migration |

## Contact

- **Auteur sur GitHub** : [@kazuya83](https://github.com/kazuya83)
- **E-mail** : [kzy83ishi15@gmail.com](mailto:kzy83ishi15@gmail.com)
- **Issues** : [worktree-kanban/issues](https://github.com/kazuya83/worktree-kanban/issues) — bogues et demandes de fonctionnalités

## Licence

Publié sous [Functional Source License 1.1 (FSL-1.1-ALv2)](LICENSE). Vous pouvez l'utiliser, le modifier et le redistribuer à toute fin, sauf pour un produit ou service commercial concurrent. Chaque version devient disponible sous Apache License 2.0 deux ans après sa publication.
