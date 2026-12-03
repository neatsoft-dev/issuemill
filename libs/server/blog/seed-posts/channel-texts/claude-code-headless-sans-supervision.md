# Textes pour les réseaux : Claude Code headless sans supervision sur des issues GitHub

Hacker News et les subreddits anglophones reçoivent déjà la version anglaise. Pour la version
française, Hacker News est remplacé par le Journal du Hacker, l’agrégateur de liens francophone qui
joue le même rôle, et Reddit par un journal sur LinuxFr.org : le billet parle surtout de systemd,
d’unités utilisateur et de plafonds de processus, ce que ce public lit volontiers, et un journal y
est un texte complet, pas un simple lien. r/developpeurs est écarté : on y parle surtout de
carrière, et un lien vers son propre blog y passe pour de l’autopromotion.

## X

Sur 1 461 exécutions du lead de Claude Code sans supervision sur mes issues GitHub, 95 m’ont posé
une question. Le dispositif : une unité systemd avec limite de temps, le code choisit l’issue, un
agent relecteur et une CI au vert avant le merge.

https://<site>/fr/blog/claude-code-headless-sans-supervision?utm_source=x

## LinkedIn

Pendant la première semaine où j’ai laissé Claude Code traiter mes issues GitHub sans supervision,
j’ai fait 89 commits sur le moteur qui l’entoure, dont 37 corrections.

Quelques exemples : la file lançait deux fois le même élément. Des réservations périmées gardaient
des issues verrouillées. À cause d’un webhook manqué, une pull request au vert n’a pas été mergée.
Des exécutions atteignaient leur limite de temps avant d’avoir passé la main.

Chacun de ces problèmes est devenu une règle dans le code. C’est toute la leçon : un agent sans
supervision a bien plus souvent besoin de règles ennuyeuses dans le code que d’un meilleur prompt.

En 26 jours, il a lancé 1 654 exécutions, et 859 de ses pull requests ont été mergées. J’ai décrit
toute l’installation : l’unité systemd, les labels qui décident de ce qui passe ensuite, le brief,
la validation par le relecteur, la limite quotidienne, et la question de savoir si c’est autorisé
avec un abonnement Claude.

https://<site>/fr/blog/claude-code-headless-sans-supervision?utm_source=linkedin

## Journal du Hacker

**Titre :** Faire tourner Claude Code headless sans supervision sur des issues GitHub, avec systemd
et un agent relecteur

**Lien :** https://<site>/fr/blog/claude-code-headless-sans-supervision?utm_source=journalduhacker

**Tags :** ia, systemd, devops

**Description :** 26 jours de `claude -p` sur mes propres issues GitHub : 1 654 exécutions, 859 pull
requests mergées. Une unité systemd par exécution avec une limite de temps, le code choisit l’issue,
un agent relecteur et la CI passent avant chaque merge, et ce que disent les conditions d’Anthropic
sur l’usage avec un abonnement.

## LinuxFr.org

**Format :** un journal, avec tout le résumé dans le texte et le lien seulement à la fin, parce
qu’un journal qui ne fait que renvoyer vers son propre blog y est mal reçu.

**Titre :** Claude Code headless sans supervision sur mes issues GitHub,
avec systemd et un relecteur

**Texte :**

Depuis 26 jours, `claude -p` traite mes propres issues GitHub sur une seule machine : 1 654
exécutions et 859 pull requests mergées. Ce qui a fait marcher le tout, en bref :

- Chaque exécution est une unité transitoire `systemd-run --user` avec `RuntimeMaxSec=10800`,
  `KillMode=control-group`, `MemoryMax=8G` et `TasksMax=4000`. Claude Code n’a aucune option qui
  plafonne la durée totale d’une exécution ; sa documentation renvoie vers un superviseur de
  processus, et systemd en est un.
- Claude Code démarre avec un environnement vide. En mode `-p`, une `ANTHROPIC_API_KEY` présente
  passe avant votre abonnement, donc garder l’environnement vide évite qu’une clé d’API oubliée ne
  déclenche une facture.
- Le code choisit l’issue suivante d’après les labels (`p1-critical` d’abord, `manual` /
  `needs-decision` / `in-progress` jamais, `p4-low` seulement dans un milestone) et ne met dans la
  file que les issues que j’ai ouvertes moi-même.
- L’exécution se termine par une réponse au format d’un schéma JSON : `done`, `parked`, `waiting`
  ou `blocked`. C’est le code qui la lit.
- Un agent relecteur distinct valide un commit précis. L’exécution ne merge pas : le code relit la
  pull request plus tard et ne la merge que si son dernier commit est toujours celui-là et que tous
  les checks sont au vert.
- Un hook `PostToolUse` affiche le contenu d’un fichier stop : c’est comme ça qu’on demande à
  l’exécution de conclure, 15 minutes avant la fin de son temps.

Sur 1 461 exécutions du lead, la médiane a duré 13,8 minutes, et 95 (6,5 %) m’ont posé une
question. La première semaine a surtout servi à réparer la boucle autour de l’agent : 37 commits
sur 89 étaient des corrections.

Le billet complet, avec la vraie configuration et les conditions d’Anthropic citées :
https://<site>/fr/blog/claude-code-headless-sans-supervision?utm_source=linuxfr

## Telegram

Depuis 26 jours, Claude Code traite mes issues GitHub la nuit : 859 pull requests mergées.

Le plus drôle : pendant la première semaine, j’ai fait 89 commits sur le moteur qui l’entoure, dont
37 corrections. Une file qui lançait deux fois le même élément, des réservations périmées, des
exécutions qui atteignaient leur limite de temps avant d’avoir passé la main.

J’ai décrit toute l’installation (l’unité systemd, les labels, la validation par le relecteur) et ce
que disent les conditions d’Anthropic sur l’usage avec un abonnement :

https://<site>/fr/blog/claude-code-headless-sans-supervision?utm_source=telegram
