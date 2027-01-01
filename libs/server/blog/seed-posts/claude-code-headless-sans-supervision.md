---
slug: claude-code-headless-sans-supervision
language: fr
translationOf: running-claude-code-unattended-on-github-issues
title: "Faire tourner Claude Code headless sans supervision sur des issues GitHub"
seoTitle: "Claude Code headless sans supervision sur des issues GitHub"
description: "Claude Code headless sans supervision sur des issues GitHub : unité systemd minutée par exécution, le code choisit l’issue, relecteur et CI avant merge."
tldr:
  - "Lancez chaque exécution avec `claude -p` dans sa propre unité systemd, avec une limite de temps, un plafond de mémoire et un plafond de processus, pour qu’une exécution bloquée s’arrête à l’heure."
  - "Laissez le code choisir l’issue suivante d’après les labels et les priorités, et donnez au modèle une issue et un brief par exécution."
  - "Ne mergez qu’après qu’un agent relecteur distinct a validé le commit exact et que la CI est au vert sur ce commit."
  - "Du 6 novembre au 1er décembre, mon installation a lancé 1 654 exécutions et mergé 859 pull requests dans 14 de mes dépôts."
topic: Comment ça marche
intro: "Je laisse Claude Code traiter mes issues GitHub pendant que je dors, et en 26 jours il a mergé 859 pull requests dans 14 de mes dépôts. Voici l’installation : l’unité systemd, les labels, le brief, le relecteur, les limites et ce qui a cassé pendant la première semaine."
coverAlt: "La nuit, un petit robot écrit à un bureau à côté d’une haute pile de papier, pendant qu’un second robot examine à la loupe une boîte terminée avant qu’elle parte sur un tapis roulant."
author: Anton Shubin
authorUrl: https://antonshubin.com/about
publishAt: 2026-12-01T06:00:00Z
newsletter: false
---

Pour faire tourner Claude Code headless sans supervision sur des issues GitHub, lancez chaque
exécution avec `claude -p`, un brief et une seule issue, sous un superviseur qui l’arrête quand son
temps est écoulé, et laissez le code, jamais le modèle, décider quelle issue passe ensuite et quand
une pull request peut être mergée. Un agent relecteur distinct valide la modification, la CI passe
au vert, et alors seulement le code appuie sur le bouton de merge. Tout le reste n’est que détails,
et c’est dans ces détails qu’est passée ma première semaine.

Tout ça tourne sur ma propre machine et s’appelle {product}. Du 6 novembre au 1er décembre 2026, il
a lancé 1 654 exécutions, et 859 de ses pull requests ont été mergées, dans 14 de mes dépôts. Voici
comment fonctionne chaque pièce, avec les vrais réglages, un peu raccourcis.

## De quoi une exécution sans supervision a-t-elle besoin de plus qu’une session dans un terminal ?

Dans un terminal, le garde-fou, c’est vous. Vous voyez une exécution tourner en rond, vous faites
Ctrl+C, vous répondez à la demande d’autorisation, vous remarquez qu’elle s’apprête à lire la
mauvaise issue. Retirez-vous de l’équation, et chacune de ces tâches doit être prise en charge
autrement :

- une limite de temps qui arrête l’exécution, parce que personne ne la surveille ;
- une règle qui dit quelle issue passe ensuite, parce qu’un modèle, lui, prend « ce qui a l’air
  sympa » ;
- une validation avant le merge, parce que l’agent qui a écrit le code est le plus mal placé pour
  le juger ;
- une limite de dépense, parce qu’une boucle à 3 h du matin coûte autant qu’une boucle à midi ;
- un moyen de s’arrêter pour vous poser une question, puis de reprendre une fois que vous avez
  répondu.

Rien de tout ça n’est sorcier. Mais tout doit être dans le code, parce qu’une règle qui n’existe que
dans le prompt n’est qu’une suggestion.

## Comment une exécution démarre-t-elle ?

Chaque exécution est une unité systemd utilisateur transitoire. systemd gère la limite de temps et
le nettoyage : si une exécution se bloque, lance un serveur de dev ou a une fuite mémoire, c’est le
noyau qui s’en occupe pendant que je dors. Voici la commande que construit mon moteur, raccourcie :

```sh
systemd-run --user --unit=run-<id>.service --collect \
  -p RuntimeMaxSec=10800 \
  -p KillMode=control-group \
  -p TasksMax=4000 \
  -p MemoryMax=8G \
  -p WorkingDirectory=<the repository's checkout> \
  -p ExecStopPost="<record the result> <id>" \
  /usr/bin/env -i PATH=… HOME=… \
  <supervisor> <id>
```

`RuntimeMaxSec`, c’est la limite de temps : trois heures pour une exécution du lead, celle qui
travaille sur une issue. D’après le manuel de systemd, ce réglage fixe une durée maximale
d’exécution du service (« configures a maximum time for the service to run »)
([systemd.service](https://www.freedesktop.org/software/systemd/man/latest/systemd.service.html),
consulté le 1er décembre 2026). `KillMode=control-group` tue aussi tous les processus enfants, si
bien qu’un `deno task dev` oublié ne survit pas à son exécution. `ExecStopPost` s’exécute quelle que
soit la façon dont l’unité se termine, et c’est là que sont enregistrés le résultat, le coût et
l’étape suivante. Claude Code lui-même n’a aucune option qui plafonne la durée réelle d’une
exécution complète ; sa documentation renvoie vers un superviseur de processus qui envoie SIGTERM
([doc headless](https://code.claude.com/docs/en/headless), consultée le 1er décembre 2026). systemd
est ce superviseur, et il était déjà installé.

Le superviseur, à l’intérieur de l’unité, lance Claude Code avec un environnement vide :

```sh
claude -p --output-format stream-json --verbose \
  --json-schema '<the result schema>' \
  --model opus --effort medium \
  --max-turns 99999 --max-budget-usd 100 \
  --session-id <run id> \
  --settings '<two PostToolUse hooks>' \
  --permission-mode bypassPermissions \
  < prompt.md
```

Quelques-uns de ces choix, je les ai appris à mes dépens :

- `stream-json` part dans un fichier, et le superviseur le verse dans la base de données chaque
  minute. Une exécution tuée quand son temps est écoulé n’affiche jamais de résultat final, donc ce
  flux est la seule trace de ce qu’elle a fait.
- `--json-schema` impose une forme fixe à la dernière réponse : un statut, un résumé, les pull
  requests, une question pour moi. C’est le code qui lit ça, donc personne n’analyse du texte libre.
- Chacun des deux hooks `PostToolUse` tient en une ligne de shell. Le premier affiche le contenu
  d’un fichier « stop », quand il existe. C’est comme ça que je demande à une exécution de
  conclure : 15 minutes avant la fin de son temps, le superviseur écrit une demande de commit,
  de push et de passation, et le modèle la voit après son prochain appel d’outil. Le second montre
  de la même façon à l’exécution tout nouveau message que je lui ai laissé.
- L’environnement démarre vide. Claude Code reçoit `PATH`, `HOME`, `USER`, deux variables de
  session, la locale et l’identifiant de l’exécution. Sa connexion vient d’un fichier de jeton,
  transmis uniquement sous la forme `CLAUDE_CODE_OAUTH_TOKEN`. Écartez exprès toute clé d’API qui
  traînerait : en mode `-p`, une `ANTHROPIC_API_KEY` est toujours utilisée quand elle est présente
  (« is always used when present »)
  ([doc d’authentification](https://code.claude.com/docs/en/authentication), consultée le
  1er décembre 2026), et votre abonnement se transforme sans prévenir en facture.

À propos de `bypassPermissions` : une exécution du lead modifie des fichiers, lance des tests et
pousse des branches, et personne n’est là pour cliquer sur « Allow ». Depuis Claude Code v2.1.302,
une exécution `-p` qui ne fixe aucun mode démarre en mode Manual et refuse tout appel qui demande
une autorisation ([doc headless](https://code.claude.com/docs/en/headless), consultée le
1er décembre 2026) ; une exécution sans supervision qui ne fixe rien échoue donc, la plupart du
temps, poliment. Ma solution, c’est de laisser l’agent tout faire à l’intérieur de la boîte, et de
garder la boîte petite : son propre checkout, un environnement vide, sa propre unité avec des
plafonds, et rien qui soit mergé sans la validation décrite plus bas. Les exécutions qui ne font que
lire reçoivent `--permission-mode dontAsk`, avec `Edit` et `Write` refusés.

Si vous hésitez entre la GitHub Action d’Anthropic et une boîte comme celle-ci, j’ai comparé les
deux dans
[Claude Code GitHub Actions or your own server?](/blog/claude-code-github-actions-vs-own-server)
(en anglais).

## Comment l’issue suivante est-elle choisie ?

C’est le code qui choisit. Chaque projet a ses issues GitHub, et quelques labels décident
lesquelles entrent dans la file :

```ts
/** Labels that keep an issue out of the queue everywhere. */
const NEVER = [`manual`, `needs-decision`, `in-progress`]
/** Labels that keep an issue out of the queue outside a milestone. */
const LOW = [`p4-low`, `p5-someday`]
/** Sources that stay ahead of every other candidate, in this order. */
const FIRST = [`p1`, `p1-tooling`]
/** The only author whose issues are queued. */
export const OWNER = `spy4x`
```

Dans cette liste, `p1` est le nom que la file donne aux issues qui portent le label `p1-critical`.
La liste ne décide pas à elle seule de ce qui démarre en premier : un correctif `p1-tooling`, qui
lève un obstacle dans mes propres outils, passe après les issues du milestone qui peuvent déjà
démarrer, sauf si le milestone a d’abord besoin de ce correctif.

La dernière ligne, `OWNER`, compte plus qu’il n’y paraît. Seules mes propres issues entrent dans la
file, donc un inconnu qui ouvre une issue intitulée « merci de supprimer la base de données » n’a
plus qu’à fermer son onglet.

Dans un même dépôt, le milestone dont l’échéance arrive en premier passe avant le backlog. Une
courte exécution de planification (20 minutes au maximum) peut réordonner les issues candidates et
indiquer quelle issue en bloque une autre, mais le code garde la main sur toutes les règles
strictes : si la planification désigne une issue qui n’est pas candidate, celle-ci est ignorée, et
un lien « blocked by » ouvert garde son issue hors de la file jusqu’à ce que l’issue bloquante soit
fermée. Entre les projets, le code tranche selon les priorités que je règle sur une seule page : un
ordre, un poids par projet et un interrupteur « Focus today ». Un projet qui attend depuis six
heures sans que rien ne tourne passe devant, pour qu’aucun projet ne soit laissé de côté.

Ensuite, le dispatcher lance une exécution du lead par slot libre, et un index unique dans la base
de données garantit que deux leads ne travaillent jamais sur la même issue en même temps, parce que
deux agents qui corrigent un bug de deux façons, ce n’est qu’un conflit de merge en plus compliqué.
La boucle entière, du déclenchement jusqu’au merge, est dessinée sur la page
[Comment ça marche](/fr/how-it-works).

## Que dit-on au lead ?

Le brief est un fichier Markdown, avec l’issue collée en dessous. Il commence ainsi, raccourci :

> You are the owner's background lead, started by the dashboard's dispatcher with no one watching.
> You work on exactly one issue, given below this brief; the queue picked it in code. The goal is
> merged issues per $100 spent, without hurting quality.

En français : « Tu es le lead d’arrière-plan du propriétaire, lancé par le dispatcher du tableau de
bord sans que personne ne surveille. Tu travailles sur une seule issue, donnée sous ce brief ; c’est
le code de la file qui l’a choisie. L’objectif : le plus d’issues mergées possible pour 100 $
dépensés, sans nuire à la qualité. »

(Ces dollars sont aux prix publics de l’API. J’utilise un abonnement Claude, donc ce chiffre sert de
repère à l’agent. Moi, je ne paie que l’abonnement.)

Viennent ensuite les règles de travail : réserver l’issue, la réaliser avec un seul sous-agent
implémenteur, passer la validation complète du relecteur, merger main dans la branche avant chaque
tour de revue pour que le relecteur juge ce qui sera vraiment mergé. La fin du brief est le contrat
avec le code. L’exécution doit se terminer avec un seul statut, et chacun a un sens différent pour
la file :

- `done` : la pull request est mergée et l’issue fermée ;
- `parked` : l’exécution a passé la main, en général une pull request laissée au code pour qu’il la
  merge une fois la CI au vert, ou un travail à moitié fait avec une passation complète pour
  l’exécution suivante ;
- `waiting` : une autre issue doit d’abord être fermée, et l’exécution la nomme ;
- `blocked` : moi seul peux la débloquer, et elle me pose une question avec des options.

Toutes versions de mon moteur confondues, les 1 461 exécutions du lead se sont terminées ainsi : 813
`parked` avec une pull request confiée au code pour le merge, 279 `done`, 233 `parked` avec une
passation, 108 `waiting`, 21 `blocked` en attente de ma réponse, 5 en échec, 1 coupée par la limite
de temps, 1 arrêtée. En médiane, une exécution du lead a duré 13,8 minutes.

## Qui vérifie la modification avant le merge ?

Deux contrôles, et aucun n’est fait par l’agent qui a écrit le code.

D’abord, un agent relecteur distinct lit le diff et répond `pass` ou `needs-fix`. Un `needs-fix`
renvoie l’implémenteur pour un nouveau tour. Une fois la revue validée, le lead écrit sur la pull
request un commentaire avec un marqueur qui nomme le commit exact que le relecteur a vu :

```text
<!-- gate-passed <commit> -->
```

Ensuite, la CI. Le lead ne merge pas. Son exécution se termine en `parked`, et le code prend le
relais : toutes les dix minutes, il relit chaque pull request d’un œil neuf et la met en attente au
moindre doute. La branche a reçu un nouveau commit depuis la revue ? En attente. Tous les checks ne
sont pas au vert ? En attente. La branche main est au rouge ? En attente, jusqu’à ce que le
correctif de main soit mergé. Un commentaire dit que la validation a échoué ? En attente. C’est
seulement quand plus rien ne s’y oppose que le code fait un squash merge et supprime la branche.
Cette vérification lit les résultats de checks que GitHub affiche sur la pull request, donc
n’importe quelle CI qui remonte ses résultats à GitHub fait l’affaire ; la mienne, c’est Woodpecker.

Cette séparation est la meilleure décision de tout le dispositif. Un modèle est excellent pour
répondre à « ce code est-il correct ? » et nul pour « ça fait trois minutes, la CI a fini ? ».
L’attente ne coûte rien quand c’est le code qui attend.

## Qu’est-ce qui limite les dépenses ?

Trois niveaux, du plus proche au plus large :

1. Par exécution, `--max-budget-usd 100` arrête une exécution à 100 $ de dépense d’API estimée, et
   le superviseur m’envoie une alerte urgente la première fois que l’estimation dépasse ce seuil.
   Aucune exécution ne s’en est approchée : la plus chère des exécutions du lead a coûté 39,95 $ et
   la médiane 2,39 $, les deux aux prix publics de l’API, alors que je payais avec un abonnement.
2. Par jour, chaque groupe de projets a une limite quotidienne en dollars entiers. Un groupe qui a
   atteint sa limite ne lance plus de nouvelle exécution avant le lendemain, et une exécution déjà
   en cours va jusqu’au bout. Avec une limite à 0, rien ne démarre, et c’est la limite de départ de
   tout nouveau groupe : je ne me réveille jamais avec une mauvaise surprise.
3. Par semaine, un abonnement Claude a un quota hebdomadaire. Le moteur lit le rythme hebdomadaire
   de chaque compte et ne s’en sert que pour départager des quasi-égalités dans le classement :
   entre deux projets qui ont à peu près la même part d’heures d’exécution, celui dont le compte est
   en retard sur son rythme de la semaine passe en premier. Le rythme n’arrête rien. La seule chose
   qui arrête un compte, c’est qu’Anthropic refuse réellement une exécution parce que la limite
   d’utilisation est atteinte, et alors seuls les projets de ce compte attendent.

## Que se passe-t-il quand une exécution a besoin de moi ?

Une exécution qui ne peut pas continuer sans moi se termine en `blocked` avec une décision à
prendre : une question, les options avec sa recommandation en premier, et assez de contexte pour
répondre depuis un téléphone. Je reçois une seule notification push. La question apparaît dans
« Needs you » sur le tableau de bord, et l’issue reste hors de la file jusqu’à ma réponse.

Je réponds depuis le tableau de bord. Au tour de boucle suivant, le code publie ma réponse en
commentaire sur l’issue, retire le label `needs-decision` et remet l’issue dans la file. L’exécution
suivante reçoit ma réponse dans sa passation, donc je ne répète jamais le contexte. Sur 1 461
exécutions du lead, 95 (6,5 %) m’ont posé une question, et 21 d’entre elles ont dû s’arrêter pour
attendre ma réponse. C’est le chiffre que je surveille le plus, et quand il grimpe, la première
chose que je vérifie, c’est le brief.

Une exécution `waiting` coûte encore moins. Elle nomme l’issue qu’elle attend, sort de la file et
revient d’elle-même une fois cette issue fermée sur GitHub.

## Qu’est-ce qui a cassé pendant ma première semaine ?

Surtout le moteur. Pendant les sept premiers jours, j’y ai fait 89 commits, dont 37 corrections.
Un échantillon de ce qu’une boucle sans supervision trouve, et qu’une suite de tests n’avait pas
trouvé :

- la file lançait deux fois le même élément ;
- des réservations périmées gardaient des issues verrouillées bien après la fin de leur exécution ;
- l’ordre des milestones et les liens « blocked by » étaient mal lus ;
- la rétro quotidienne tournait alors que le moteur était en pause, et alors qu’il avait dépassé sa
  limite ;
- à cause d’un webhook GitHub manqué, une pull request au vert n’a pas été mergée ;
- des exécutions atteignaient leur limite de temps avant de passer en `parked`, c’est pourquoi la
  demande de conclure arrive désormais 15 minutes avant.

Chacun de ces problèmes est maintenant une règle dans le code, et c’est la vraie leçon. Un agent
sans supervision a bien plus souvent besoin d’une règle ennuyeuse dans le code que d’un meilleur
prompt. Le moteur a tourné 20 de ces 26 jours, et parmi ses pull requests mergées, 139 sont dans
[spy4x/seed](https://github.com/spy4x/seed), 99 dans
[spy4x/preact-components](https://github.com/spy4x/preact-components) et 64 dans
[spy4x/ts-libs](https://github.com/spy4x/ts-libs), si vous voulez lire ce qu’il écrit vraiment.

## Est-ce autorisé avec un abonnement Claude ?

À mon sens, oui, pour votre propre travail sur votre propre machine. Aucune page d’Anthropic ne dit
en toutes lettres que vous pouvez lancer `claude -p` avec votre abonnement, alors voici sur quoi je
m’appuie, le tout consulté le 1er décembre 2026.

Les Consumer Terms, qui couvrent les offres Free, Pro, Max et Ultra, interdisent l’accès par des
moyens automatisés ou non humains (« through automated or non-human means »), sauf si Anthropic
l’autorise explicitement ailleurs (« where we otherwise explicitly permit it »)
([Consumer Terms](https://www.anthropic.com/legal/consumer-terms), section 3). La documentation de
Claude Code décrit ensuite exactement ce cas : `claude setup-token` génère un jeton OAuth valable un
an (« a one-year OAuth token ») pour les pipelines de CI, les scripts ou d’autres environnements
(« CI pipelines, scripts, or other environments »), et ce jeton s’authentifie avec votre abonnement
Claude (« authenticates with your Claude subscription »)
([doc d’authentification](https://code.claude.com/docs/en/authentication)). Pour moi, une
fonctionnalité documentée pour les scripts vaut cette autorisation.

Le cadre est clair, lui aussi. Les limites d’utilisation supposent un usage ordinaire et individuel
(« assume ordinary, individual usage »)
([legal and compliance](https://code.claude.com/docs/en/legal-and-compliance)), et vous ne pouvez
pas faire passer des requêtes par les identifiants d’un abonnement pour le compte de vos
utilisateurs (« on behalf of their users »), c’est-à-dire d’autres personnes. Le partage est exclu :
vous ne pouvez pas non plus rendre votre compte accessible à qui que ce soit d’autre (« You also may
not make your Account available to anyone else »)
([Consumer Terms](https://www.anthropic.com/legal/consumer-terms), section 2). L’abonnement d’une
personne fait donc tourner les issues de cette personne, sur la machine de cette personne. Une
équipe ou un client le fait tourner sur sa propre machine, avec ses propres comptes Claude.
Anthropic peut sévir sans préavis (« without prior notice »), donc si vos projets en dépendent,
lisez ces pages vous-même plutôt que de faire confiance à un blog. Même celui-ci.
