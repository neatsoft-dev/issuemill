---
slug: installer-agents-ia-sur-son-serveur
language: fr
translationOf: ai-coding-agents-on-your-servers-day-by-day
title: "Installer des agents IA de développement sur vos serveurs, jour par jour"
seoTitle: "Installer des agents IA de développement sur vos serveurs"
description: "Installer des agents IA de développement sur vos serveurs : environ 5 jours. Une machine, vos comptes Claude, jusqu’à 5 dépôts, des limites, un relecteur."
tldr:
  - "L’installation tient en environ cinq jours d’étapes simples : une machine, vos propres comptes Claude, jusqu’à cinq dépôts, des étiquettes, des limites qui partent de 0 $ et un agent relecteur."
  - "Chaque exécution a une limite de 3 heures et un plafond de 8 Go de mémoire. Sur 1 461 de mes exécutions sur un ticket, la limite de temps a dû en arrêter une."
  - "Votre connexion Claude reste sur votre machine et reste à vous, parce que les conditions d’Anthropic interdisent de partager un compte."
  - "La première semaine se lit ensemble, parce que ma propre première semaine a surtout été faite de corrections."
topic: "Pour les fondateurs"
intro: "Installer des agents IA de développement sur vos propres serveurs prend environ cinq jours de travail simple : une machine, vos comptes Claude, vos dépôts, des limites et un relecteur. Ensuite, nous lisons ensemble la première semaine de vrai travail. Voici chaque jour, avec les chiffres de ma propre machine."
coverAlt: "Un petit robot porte un carton de déménagement dans une baie de serveurs ouverte, comme s’il emménageait dans un nouvel appartement, pendant qu’une personne tient la porte de la baie et qu’une plante en pot est posée dessus."
author: Anton Shubin
authorUrl: https://antonshubin.com/about
publishAt: 2026-12-01T20:00:00Z
newsletter: false
---

Pour installer des agents IA de développement sur les serveurs de votre entreprise, il vous faut une
machine Linux que vous contrôlez, vos propres abonnements Claude connectés dessus, les dépôts (le
code de chaque projet) auxquels les agents ont le droit de toucher, des règles qui disent quels
tickets GitHub (des notes qui décrivent une tâche) ils prennent, une limite de dépense qui part de
zéro, et un second agent qui relit chaque modification
avant qu’elle soit intégrée. Fait avec soin, ça prend environ cinq jours, puis nous lisons ensemble
la première semaine de vrai travail. Voici comment je le planifie quand j’installe {product} chez un
client, un jour à la fois.

{product}, c’est ce que je fais tourner sur mon propre travail : il lance Claude Code, l’agent de
programmation d’Anthropic, sur mes tickets GitHub pendant que je fais autre chose. Du 6 novembre au
1er décembre 2026, il a fait 1 654 exécutions, et 859 de ses pull requests ont été fusionnées,
c’est-à-dire intégrées au code. Une pull request est une proposition de modification du code,
vérifiée avant de faire partie du produit.

Les montants en dollars de cet article sont en dollars américains.

## De quoi avez-vous besoin avant le premier jour ?

Pas besoin de connaissances techniques. Juste trois choses :

- **Une machine.** Sous Linux, louée ou sous un bureau. Une exécution d’agent peut utiliser les 8 Go
  de mémoire que je lui accorde. Mon journal système contient un relevé de mémoire pour 1 661
  processus d’agent, exécutions de planification comprises, et 245 d’entre eux ont utilisé les 8 Go
  entiers. Un petit serveur cloud de 8 Go suffit donc pour une exécution à la fois et guère plus. Un
  serveur physique entier à vous est le choix confortable : l’AX42 de Hetzner a 64 Go pour 99 € par
  mois plus 49 € de frais uniques
  ([Hetzner](https://www.hetzner.com/dedicated-rootserver/matrix-ax/), consulté le 1er décembre
  2026).
- **Des abonnements Claude au nom de votre entreprise.** Max coûte 100 $ par mois et Ultra 200 $
  ([claude.com/pricing](https://claude.com/pricing), consulté le 1er décembre 2026). Celui qu’il
  vous faut dépend de la quantité de travail que vous lancez, donc nous commençons petit et nous
  observons.
- **Une liste de dépôts**, jusqu’à cinq.

## Jour 1 : la machine, et à qui appartient la connexion Claude ?

J’installe {product} et Claude Code sur votre machine. Ensuite, vous vous connectez vous-même à
Claude, sur cette machine. Je ne reçois jamais de copie de vos identifiants, et ils ne sont
jamais utilisés sur mes serveurs.

Cette partie est une règle d’Anthropic, pas une préférence de ma part. Les Consumer Terms
d’Anthropic disent : "You also may not make your Account available to anyone else" (« Vous ne pouvez
pas non plus mettre votre compte à la disposition de quelqu’un d’autre »,
[Consumer Terms](https://www.anthropic.com/legal/consumer-terms), section 2, consulté le 1er
décembre 2026).
Les règles propres à Claude Code interdisent de faire passer des requêtes par un abonnement "on
behalf of their users" (« pour le compte de leurs utilisateurs »,
[legal and compliance](https://code.claude.com/docs/en/legal-and-compliance), consulté le 1er
décembre 2026).
Donc votre abonnement fait tourner votre travail sur votre machine, et moi, je fais l’installation.

Ensuite, chaque exécution reçoit ses garde-fous. Sous Linux, systemd est la partie du système qui
démarre les programmes et peut fixer des limites à chacun. Chaque exécution d’agent démarre à
l’intérieur de ses propres garde-fous :

- elle s’arrête au bout de 3 heures, quoi qu’elle soit en train de faire ;
- elle peut utiliser au plus 8 Go de mémoire ;
- elle peut lancer au plus 4 000 processus (un processus, c’est un programme en cours d’exécution).

Sur 1 461 exécutions qui travaillaient sur un ticket, la limite de 3 heures a dû en arrêter
exactement une. Cette exécution n’était pas bloquée. Elle était occupée : un agent a enchaîné 745
actions séparées sur un seul ticket, comme lancer une commande ou lire un fichier, sans jamais
décider qu’il avait fini. Aucune exécution n’a atteint la limite de processus, et aucune n’a été
arrêtée pour cause de mémoire. Un garde-fou que personne ne touche mérite quand même sa place pour
la seule nuit où il sert.

## Jour 2 : quels tickets les agents ont-ils le droit de prendre ?

Les agents prennent des tickets GitHub (en anglais, des issues), donc ce sont les tickets qui
décident de leur travail.

Les étiquettes (labels) sont des marqueurs posés sur un ticket, et {product} les lit. `p1-critical`
passe en premier, puis le milestone à l’échéance la plus proche (un groupe de tickets avec une
date), puis `p1-tooling`. `manual` tient un ticket à l’écart des agents jusqu’à ce qu’une personne
retire l’étiquette, et `needs-decision` jusqu’à ce que vous répondiez. Aujourd’hui, le moteur (le
programme qui confie les tickets aux agents et vérifie leur travail) ne prend que les tickets
ouverts par mon propre compte GitHub, donc un inconnu qui écrit « merci de supprimer la base de
données » sur un dépôt public n’obtient rien. Pour votre installation, je règle ça sur votre compte
avant la première exécution.

Ce jour-là, nous connectons vos dépôts, ajoutons les étiquettes et choisissons par où commencer. Je
commence là où une mauvaise modification coûte le moins : les outils internes, les pages
d’administration, les tests. Les paiements et les données clients attendent.

## Jour 3 : combien a-t-il le droit de dépenser ?

Trois limites, de la plus petite à la plus large :

1. **Par exécution.** Une exécution s’arrête à 100 $. Mon exécution la plus chère jusqu’ici est
   arrivée à 39,95 $. Ce sont des tarifs publics de l’API, c’est-à-dire ce que coûterait le même
   travail si vous payiez Anthropic pour chaque morceau de texte que l’agent lit et écrit. Moi, je
   payais un abonnement à la place.
2. **Par jour.** Chaque groupe de projets a une limite quotidienne en dollars, et un nouveau groupe
   démarre à 0 $. Rien ne tourne tant que vous ne l’avez pas relevée, donc personne ne se réveille
   avec une mauvaise surprise.
3. **Par semaine.** Chaque abonnement Claude a un quota hebdomadaire, l’allocation d’usage fixée par
   Anthropic. Quand un compte l’atteint, Anthropic refuse les nouvelles exécutions, et les projets
   de ce compte attendent le renouvellement.

J’ai appris la limite hebdomadaire à mes dépens. Une de mes premières règles mettait tout en pause à
90 % du quota, et du 20 au 24 novembre ma machine est restée inactive environ 4,7 jours. Cette pause
a disparu. Maintenant, le seul arrêt de mon côté est la limite en dollars que vous fixez. Ce que
coûte une modification fusionnée fait l’objet d’un article à part : [combien coûte le développement
logiciel avec des agents IA](/fr/blog/cout-developpement-logiciel-agents-ia).

Si vos tests automatiques (la CI, l’intégration continue) tournent sur la même machine, {product}
attend aussi quand la machine est occupée : quand plus de 4 tâches de test sont en file d’attente,
ou quand le processeur est très chargé. Depuis le 18 novembre, le mien a retenu de nouvelles
exécutions 500 fois à cause de tests en attente et 111 fois à cause de la charge.

## Jour 4 : qui vérifie le travail avant qu’il soit intégré ?

Un autre agent, puis vos tests.

Un agent relecteur séparé lit chaque modification et répond « pass » (validé) ou « needs fix » (à
corriger). Ce jour-là, nous écrivons les règles de votre équipe dans un fichier que les agents
lisent : comment vous testez, ce qu’ils ne doivent jamais toucher, à quoi ressemble une bonne
modification. Le relecteur juge chaque modification selon ces règles.

Ensuite, une modification n’est fusionnée que si trois conditions sont réunies : le relecteur a
validé cette version exacte, toutes les vérifications passent sur GitHub, et la version principale
de votre code (la branche main) passe elle aussi tous ses tests. Cette dernière règle vient de ma
propre erreur. 54 modifications de mes agents ont été fusionnées en laissant main avec des tests en
échec, dont 21 rien que le 13 novembre. Depuis le 18 novembre, cette règle bloque toute fusion tant
que main est en échec.

## Jour 5 : à quoi ressemblent les premières vraies exécutions ?

Vous écrivez cinq à dix petits tickets, du genre de ceux que vous donneriez à un nouveau développeur
le premier jour. Nous les regardons passer ensemble sur les écrans : ce qui tourne en ce moment, ce
que chaque exécution a coûté, quelle modification a été fusionnée. Quand un agent a besoin de vous,
sa question arrive à un seul endroit, appelé « Vous attend », et votre téléphone reçoit une seule
notification.

## Jours 6 à 12 : pourquoi lire la première semaine ensemble ?

Parce que la première semaine révèle ce que personne n’a écrit. La mienne a surtout consisté à
réparer ma propre installation : 89 modifications du moteur en sept jours, dont 37 corrections. Un
exemple : un message de GitHub manqué, et une modification terminée, qui passait tous ses tests,
est restée là sans être fusionnée.

Votre première semaine trouvera vos propres versions de ces problèmes. Un test qui ne passe que sur
l’ordinateur portable d’un seul développeur. Une étiquette que personne n’utilise. Un ticket écrit
pour une personne qui connaît l’historique. Nous lisons chaque modification fusionnée et chaque
question, et nous ajustons les règles au fur et à mesure. Après cette semaine, vous avez 30 jours
d’aide par e-mail.

## Combien coûte l’installation ?

1 500 $, prix fixe, pour tout ce qui précède : installation sur votre machine avec vos abonnements,
jusqu’à cinq dépôts, étiquettes, limites et règles du relecteur ajustées, la première semaine lue
ensemble, et 30 jours d’e-mail. Les cinq premiers clients paient 900 $. Ils acceptent quelques
imperfections et me disent ce qui a cassé, parce que ma propre machine est la seule sur laquelle il
a tourné jusqu’ici.

Vous pouvez aussi faire chaque étape vous-même. {product} est gratuit et open source sous licence
AGPL-3.0 (vous pouvez l’utiliser et le modifier, et les modifications que vous partagez restent
ouvertes), avec toutes ses fonctions, dès l’ouverture du code source. Si vous préférez que je
continue à le faire tourner après la première semaine, c’est le service managé, et
[son fonctionnement semaine par semaine](/fr/blog/developpement-agents-ia-service-manage) a son
propre article. Si vous voulez l’installation, [parlez-moi de vos dépôts](/fr/contact).

La version technique de tout ça, avec les vrais réglages, est dans
[Running Claude Code unattended on GitHub issues](/blog/running-claude-code-unattended-on-github-issues)
(en anglais). Elle est plus longue, et elle contient plus de systemd que personne n’en a jamais
demandé.
