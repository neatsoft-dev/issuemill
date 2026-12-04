---
slug: creer-logiciel-ia-sans-savoir-coder
language: fr
translationOf: non-technical-founder-ai-agents
title: "Peut-on créer un logiciel avec l’IA sans savoir coder ?"
seoTitle: "Créer un logiciel avec l’IA sans savoir coder ?"
description: "Créer un logiciel avec l’IA sans savoir coder ? Oui, si une personne technique pose des garde-fous et si vous décidez quoi faire. 89 demandes en 26 jours."
tldr:
  - "Oui, un fondateur non technique peut faire construire son logiciel par des agents IA, si quelqu’un de technique installe les garde-fous une fois."
  - "Votre part : décider quoi construire, l’écrire simplement et répondre quand les agents posent une question."
  - "En 26 jours, mes agents m’ont demandé 85 choses que moi seul pouvais faire et 4 vraies décisions."
  - "La partie que vous ne pouvez pas sauter, c’est la première semaine, parce que c’est là que l’installation casse d’une façon que seul un développeur remarque."
topic: "Pour les fondateurs"
intro: "Oui, un fondateur non technique peut faire construire son produit par des agents IA, à deux conditions : quelqu’un de technique installe les garde-fous une fois, et vous faites la partie que seul un propriétaire peut faire. Voici à quoi cette partie a ressemblé pour moi pendant 26 jours, en chiffres réels."
coverAlt: "Une personne dessine une maison simple sur une grande feuille de papier à un bureau, pendant que de petits robots construisent la vraie maison en cubes derrière elle, et qu’un robot se retourne en tenant deux portes différentes pour qu’elle choisisse."
author: Anton Shubin
authorUrl: https://antonshubin.com/about
publishAt: 2026-12-01T22:00:00Z
newsletter: false
---

Oui, on peut créer un logiciel avec l’IA sans savoir coder, en confiant le travail à des agents IA,
à deux conditions. Quelqu’un de technique installe les garde-fous une fois : des limites de temps,
des limites de dépense, un relecteur, et une règle qui dit quand une modification peut être
intégrée. Et vous faites la partie que seul un propriétaire peut faire : décider quoi construire,
l’écrire simplement et répondre quand les agents posent une question. Les agents écrivent, testent
et relisent le code eux-mêmes.

Je connais bien la deuxième partie, parce que c’est moi le propriétaire dans ma propre installation.
Du 6 novembre au 1er décembre 2026, Claude Code, l’agent de programmation d’Anthropic, a traité ma
liste de tâches avec {product}, l’outil que j’ai construit pour le faire tourner. 859 de ses
modifications ont été intégrées (fusionnées) dans mes produits, et il m’a demandé 85 choses que moi
seul pouvais faire et 4 vraies décisions.

Une réserve d’abord. Je suis développeur, donc ces chiffres viennent d’un propriétaire qui sait lire
le code. Je précise plus bas là où ça a compté.

## Que font les agents sans vous ?

Presque tout ce qui se passe entre « voici la tâche » et « c’est fusionné ». Une exécution lit une
tâche, écrit le code, lance les tests et passe la modification à un second agent qui la relit. Quand
le relecteur dit « pass » (validé) et que tous les tests automatiques passent, la modification est
intégrée. Personne ne clique sur rien.

Sur 1 461 exécutions qui ont travaillé sur une tâche, 1 366 se sont terminées sans me poser une
seule question. La plupart de ce qu’elles ont fait, je ne l’ai vu qu’après coup, dans la liste de ce
qui avait été fusionné.

## Que vous reste-t-il à faire ?

Trois tâches.

### Décider quoi construire

Les agents prennent leurs tâches dans des tickets GitHub (des issues). Un ticket est une courte note
dans GitHub : ce qui doit changer, et comment vous saurez que c’est fait. Les agents écrivent aussi
beaucoup de mes tickets, mais c’est moi qui décide quelles fonctionnalités sont construites.

La façon dont vous écrivez ces notes compte plus que tout ce que vous faites d’autre. Une bonne note
se lit comme un message à un nouvel employé : « Sur la page de facture, le total ignore la remise.
Il devrait la soustraire. C’est fait quand une facture avec 10 % de remise affiche le bon total. »
Une mauvaise note dit « les factures sont bizarres ».

Mes propres chiffres vont dans ce sens. Les petites corrections claires de mes outils ont été
fusionnées sans une seule question 134 fois sur 143. Les fonctionnalités planifiées, plus grosses,
posaient plus de questions, et 193 sur 224 ont été fusionnées sans aucune.

### Faire ce que seul un propriétaire peut faire

Certaines étapes ont besoin de vous parce que les agents ne doivent pas avoir les clés. Créer un
compte chez un autre service. Le payer. Mettre un mot de passe ou un réglage secret là où le
logiciel peut le lire. Un agent qui a besoin de l’une de ces choses s’arrête, dit exactement ce
qu’il lui faut, et attend.

En 26 jours, j’en ai reçu 85. Je n’ai pas noté le sujet de chacune, donc je ne peux pas vous les
répartir par type.

Ce que je peux vous dire, c’est que la partie lente, c’était moi. Parmi celles auxquelles j’ai
répondu, la moitié a attendu 9,6 heures ou plus. 64 sont encore ouvertes. Les agents sont patients.
Ils passent simplement à d’autres tâches pendant que la vôtre attend.

### Trancher ce qu’une annulation ne rattrape pas

Les agents décident seuls des petites choses et notent pourquoi. Ils s’arrêtent et demandent avant
tout ce qu’une simple annulation ne peut pas réparer, comme modifier de vraies données clients dont
la tâche ne parlait pas.

C’est arrivé 4 fois. J’ai répondu à trois d’entre elles en 1,1, 4,8 et 5,8 heures. Ce sont les
questions qui demandent un propriétaire, et elles sont rares.

## Qu’est-ce que vous ne pouvez pas sauter ?

Quelqu’un de technique, au moins au début.

Ma propre première semaine a surtout consisté à réparer l’installation autour des agents : 89
modifications en sept jours, dont 37 corrections. Des tâches démarraient deux fois. Une modification
terminée restait sans être fusionnée parce qu’un message de GitHub s’était perdu. De l’extérieur,
ces problèmes ne se voient pas. Tout a l’air occupé.

Le pire m’a trompé moi aussi, et je suis développeur. 54 modifications de mes agents ont été
fusionnées en laissant la version principale du code avec des tests en échec, dont 21 rien que le 13
novembre. Depuis le 18 novembre, une règle bloque toute fusion tant que les tests échouent. Vu de
loin, les livraisons avaient l’air de s’enchaîner. En dessous, le code sur lequel tout le monde
construit n’arrêtait pas de casser.

L’installation a donc besoin d’une personne capable de voir ça. Après la première semaine, je
prévoirais une lecture hebdomadaire de ce qui a été fusionné.

## Comment trouver cette personne ?

Trois façons, de la moins chère à la plus chère :

- **Un développeur que vous connaissez déjà** fait l’installation. {product} est gratuit et open
  source sous licence AGPL-3.0, avec toutes ses fonctions, dès l’ouverture du code source.
- **Je l’installe pour vous** : 1 500 $ (dollars américains), prix fixe, sur votre machine avec vos
  propres abonnements Claude, jusqu’à cinq dépôts (un dépôt, c’est le code d’un projet), la première
  semaine lue ensemble et 30 jours d’aide par e-mail. Les cinq premiers clients paient 900 $.
- **Je le fais tourner pour vous**, à partir de 2 000 $ par mois : je le maintiens en marche, je
  réponds à ce que demandent les agents, je lis chaque semaine ce qui a été fusionné et je vous dis
  en langage clair ce qui s’est passé. Résiliable chaque mois.

La différence entre les deux dernières, c’est surtout qui répond aux agents à 3 heures du matin.
J’ai écrit plus en détail sur ce choix dans [Agents IA de développement : les gérer en interne ou
externaliser ?](/fr/blog/agents-ia-developpement-en-interne-ou-externaliser). Si vous voulez parler
de votre produit, [écrivez-moi](/fr/contact).

## Combien ça coûte à faire tourner ?

Deux factures : un abonnement Claude, 100 $ par mois pour Max ou 200 $ pour Ultra
([claude.com/pricing](https://claude.com/pricing), consulté le 1er décembre 2026), et une machine
sur laquelle le faire tourner. L’abonnement doit être le vôtre, sur votre machine. Les conditions
d’Anthropic disent : "You also may not make your Account available to anyone else" (« Vous ne pouvez
pas non plus mettre votre compte à la disposition de quelqu’un d’autre »,
[Consumer Terms](https://www.anthropic.com/legal/consumer-terms), section 2, consulté le 1er
décembre 2026).

Pour vous donner une idée de ce que vous obtenez : une modification fusionnée revenait en médiane à
5,59 $ au tarif public de l’API, c’est-à-dire ce que coûterait le même travail payé à l’usage plutôt
que par abonnement. Le détail complet est dans [combien coûte le développement logiciel avec des
agents IA](/fr/blog/cout-developpement-logiciel-agents-ia).

## Que surveillerais-je, à votre place ?

Le nombre de questions par semaine. Quand il grimpe, vos tickets sont devenus flous. Quand il tombe
à zéro pendant longtemps, vérifiez que les agents tournent encore. Le silence, c’est soit une très
bonne semaine, soit une machine très calme.
