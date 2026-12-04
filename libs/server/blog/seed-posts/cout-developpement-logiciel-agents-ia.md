---
slug: cout-developpement-logiciel-agents-ia
language: fr
translationOf: what-ai-agents-cost-to-build-your-software
title: "Combien coûte le développement logiciel avec des agents IA ? Mes chiffres"
seoTitle: "Coût du développement logiciel avec des agents IA"
description: "Coût du développement logiciel avec des agents IA : abonnement Claude, machine, temps humain. Agents : en médiane 5,59 $ par modification fusionnée."
tldr:
  - "Chaque formule demande votre propre abonnement Claude (de 20 à 200 $ par mois) et une machine sur laquelle tournent les agents."
  - "Le travail des agents coûte peu : 5,59 $ de Claude en médiane par modification fusionnée, sur 859 des miennes, au tarif public de l’API, alors que je payais un abonnement."
  - "Le vrai coût, c’est une personne : quelqu’un qui répond aux agents, lit ce qu’ils livrent et fait tourner la machine."
  - "{product} sera gratuit à faire tourner vous-même dès l’ouverture du code source ; l’installation coûte 1 500 $ (900 $ pour les cinq premiers clients), le service managé à partir de 2 000 $ par mois."
topic: "Pour les fondateurs"
intro: "Le développement logiciel avec des agents IA coûte un abonnement Claude, une machine et le temps d’une personne. Le travail des agents est la petite partie : la modification médiane fusionnée par mes agents en novembre a consommé 5,59 $ de Claude au tarif public de l’API, alors que je payais un abonnement. Voici chaque coût, avec mes propres chiffres."
coverAlt: "Sur une balance, un petit robot qui empile des cubes en bois pour faire une maisonnette monte dans le plateau léger, tandis que le plateau lourd s’enfonce sous un grand sablier et une chaise de bureau vide avec une tasse de café sur l’assise."
author: Anton Shubin
authorUrl: https://antonshubin.com/about
publishAt: 2026-12-01T12:00:00Z
newsletter: false
---

Le coût du développement logiciel avec des agents IA tient en trois postes : votre propre abonnement
Claude (de 20 à 200 $ par mois), une machine sur laquelle tournent les agents, et le temps d’une
personne pour les configurer, répondre à leurs questions et lire ce qu’ils livrent. Le travail des
agents lui-même est la petite partie. Sur les 859 modifications que mes agents ont fusionnées
(c’est-à-dire intégrées au code principal) entre le 6 novembre et le 1er décembre 2026, la
modification médiane a consommé 5,59 $ de Claude au tarif public de l’API, alors que je payais un
abonnement forfaitaire. La partie chère, c’est la personne,
que ce soit vous, votre développeur ou moi.

Les montants en dollars de cet article sont en dollars américains.

## Combien payez-vous selon la formule ?

Je fais tourner des agents IA sur ma propre machine avec {product}, l’outil que j’ai construit pour
ça. Il confie à Claude Code (l’agent de programmation d’Anthropic) une tâche de votre liste à la
fois, vérifie le résultat et n’accepte la modification dans votre code que si les vérifications
passent. Vous pouvez l’avoir de quatre façons :

| Formule                          | Vous payez                                              | Qui fait le travail                            |
| -------------------------------- | ------------------------------------------------------- | ---------------------------------------------- |
| Vous le faites tourner vous-même | 0 $ pour {product}                                      | Vous, ou votre développeur                     |
| Installation sur vos serveurs    | 1 500 $ une fois (900 $ pour les cinq premiers clients) | Je l’installe, vous le faites tourner          |
| Service managé                   | À partir de 2 000 $ par mois, résiliable chaque mois    | Je le fais tourner pour vous                   |
| Workflow IA pour une équipe      | À partir de 6 000 $                                     | Pour une équipe qui a ses propres développeurs |

À chaque ligne s’ajoutent votre propre abonnement Claude et votre propre machine. Dans aucune
formule je ne vous revends Claude, et les sections suivantes expliquent pourquoi.

« Vous le faites tourner vous-même » veut dire le produit entier, avec toutes ses fonctions, sous
licence AGPL-3.0 : libre à utiliser et à modifier, et si vous proposez une copie modifiée à d’autres
personnes sous forme de service, vous partagez vos modifications. Vous pourrez le télécharger quand
le code source sera ouvert. D’ici là, les trois autres lignes sont le moyen de l’obtenir.

Les frais d’installation couvrent l’installation sur votre machine, jusqu’à cinq de vos dépôts de
code connectés (un dépôt, c’est le code d’un projet et son historique), les règles adaptées à votre
travail, la première semaine relue ensemble et 30 jours d’aide par e-mail. Le prix de 900 $ est un
pilote pour les cinq premiers clients : vous acceptez quelques imperfections et vous me
dites ce qui a cassé. Après cinq clients, il disparaît.

## Combien coûte l’abonnement Claude ?

Anthropic vend trois formules qui incluent Claude Code : Pro à 20 $ par mois, Max à 100 $ et Ultra à
200 $ ([claude.com/pricing](https://claude.com/pricing), consulté le 1er décembre 2026). Chacune a
un quota hebdomadaire, une allocation qui se renouvelle une fois par semaine. Anthropic ne publie
aucun chiffre en heures. La vitesse à laquelle vous l’atteignez "depends on the model you use"
(« dépend du modèle que vous utilisez », même page).

L’abonnement est à votre nom, connecté sur votre machine. Les conditions d’Anthropic disent : "You
also may not make your Account available to anyone else" (« Vous ne pouvez pas non plus mettre votre
compte à la disposition de quelqu’un d’autre »,
[Consumer Terms](https://www.anthropic.com/legal/consumer-terms), section 2, consulté le 1er
décembre 2026).
C’est pour ça que je ne fais jamais tourner votre travail sur mon abonnement. Le reste des règles
est dans [Agents IA de développement : les gérer en interne ou
externaliser ?](/fr/blog/agents-ia-developpement-en-interne-ou-externaliser).

## Combien coûte la machine ?

N’importe quel ordinateur qui reste allumé fera l’affaire, et le vôtre est le moins cher. J’utilise
mon propre ordinateur. Un serveur loué, c’est un prix mensuel fixe : chez Hetzner, un serveur cloud
à 4 cœurs avec 8 Go de mémoire coûte 30,49 € par mois, et un serveur dédié à 8 cœurs avec 64 Go
coûte 99 € par mois plus 49 € de frais de mise en service
([Hetzner cloud](https://www.hetzner.com/cloud/regular-performance) et
[dédié](https://www.hetzner.com/dedicated-rootserver/matrix-ax/), consulté le 1er décembre 2026,
hors TVA). Je donne à chaque agent jusqu’à 8 Go de mémoire, donc si vous en voulez plusieurs en même
temps, c’est le plus gros que je louerais.

## Combien coûte le travail des agents lui-même ?

L’unité qui mérite d’être payée, c’est la modification fusionnée : une fonctionnalité, une
correction ou un nettoyage qui est vraiment entré dans votre produit. L’agent propose chaque
modification de votre code sous forme de pull request (une demande de modification), qui n’est
fusionnée qu’une fois toutes les vérifications passées.

Du 6 novembre au 1er décembre, mes agents ont fusionné 859 pull requests dans 14 de mes dépôts. La
médiane a consommé 5,59 $ de Claude, et 9 sur 10 ont coûté moins de 14,76 $. Ce sont des tarifs
publics de l’API : le prix que Claude Code annonce pour le même travail si vous payiez Anthropic au
volume de texte traité. Je payais un abonnement, donc ma facture était l’abonnement, et le chiffre
en dollars sert d’étalon pour comparer le travail. C’est ainsi que je l’utilise.

Ce qui fait bouger le prix, c’est la taille de la modification et le nombre de fois où l’agent
relecteur (un second agent dont le seul rôle est de vérifier le travail du premier) la renvoie :

| À quoi ressemblait la modification | Coût médian |
| ---------------------------------- | ----------- |
| Moins de 100 lignes modifiées      | 2,40 $      |
| 2 000 lignes ou plus               | 15,10 $     |
| Acceptée à la première relecture   | 4,19 $      |
| Renvoyée trois fois ou plus        | 10,69 $     |

Le geste le plus efficace pour votre facture, c’est donc d’écrire des tâches petites et claires. Ma
modification la plus chère a coûté 65,29 $ : cinq exécutions, deux séries de corrections et plus de
7 000 nouvelles lignes. Une tâche de cette taille, ce sont deux tâches déguisées en une seule.

Le travail qui n’a abouti à aucune fusion m’a coûté 385,55 $ sur les mêmes semaines, environ un
dollar sur dix-huit. Les agents essaient des choses qui ne marchent pas, comme les humains, mais
plus vite et sans bouder.

## Que change un abonnement par rapport à une facture ?

Avec un abonnement, vous ne voyez jamais de facture de 6 970 $, ce que toutes mes exécutions de ces
26 jours auraient coûté au tarif public. Vous voyez le quota hebdomadaire à la place. Quand il est
épuisé, les agents attendent le renouvellement. En novembre, les miens sont restés inactifs environ
4,7 jours d’affilée, parce que mon moteur (le programme qui distribue les tâches aux agents)
s’arrêtait à 90 % du quota de la semaine et attendait le renouvellement. Depuis, j’ai remplacé cet
arrêt par une limite quotidienne en dollars, que je choisis.

C’est un compromis honnête : un abonnement plafonne vos dépenses, et le quota plafonne votre
vitesse.

## Combien coûte le temps d’une personne ?

C’est la ligne qui compte le plus, et elle ne figure pas sur la page de tarifs d’Anthropic. Des
agents sans surveillance ont quand même besoin de quelqu’un pour trois tâches.

### Répondre à leurs questions

Sur mes 1 461 exécutions principales d’agents, 95 se sont arrêtées pour me demander quelque chose.
Parmi les demandes enregistrées, 85 portaient sur des choses que moi seul pouvais faire, comme
ajouter un mot de passe que j’étais le seul à détenir, et quatre étaient de vraies décisions. Quand
je répondais à une demande du premier type, il me fallait en médiane 9,6 heures, ce qui prouve au
moins que j’ai une vie. La tâche attend pendant ce temps ; les agents continuent sur d’autres.

### Lire ce qui a été fusionné

Il faut bien que quelqu’un sache ce qui a changé dans son propre produit. Les vérifications
automatiques repèrent le code cassé. Elles ne repèrent pas une fonctionnalité qui marche
parfaitement et qui n’était pas ce que vous vouliez.

### Faire tourner la machine

La première semaine, j’ai apporté 89 modifications au moteur qui pilote les agents, dont 37
corrections. J’ai écrit ce moteur moi-même, et il m’a quand même fallu une semaine pour qu’il arrête
de me surprendre chaque matin.

Si vous avez un développeur qui aime ce genre de travail, son temps est le coût et {product} est
gratuit. Sinon, cette personne peut être moi : l’installation si vous voulez le faire tourner
vous-même après la première semaine, le service managé si vous préférez ne jamais y penser.
[Dites-moi ce que vous voulez construire](/fr/contact), et je vous dirai quelle formule vous
convient, y compris « aucune ».

## Quelle formule vous coûte le moins ?

Comptez d’abord les heures de la personne, puis tout le reste. Même la formule Claude la plus chère
et le plus gros serveur ci-dessus font environ 300 $ par mois. Le travail des agents se chiffre à
quelques dollars par modification. C’est dans les heures passées à répondre, à lire et à réparer que
part l’argent, donc la formule la moins chère est celle où ces heures coûtent le moins.

Pour un fondateur sans développeur, ce sont en général les heures de quelqu’un d’autre. Pour une
équipe avec un ingénieur senior qui s’ennuie et adore les serveurs, c’est gratuit, et je vous envie.

Pour voir à quoi ressemble vraiment un mois en service managé, je l’ai décrit
[semaine par semaine](/fr/blog/developpement-agents-ia-service-manage). La partie technique derrière
chaque chiffre de cet article se trouve dans
[Running Claude Code unattended on GitHub issues](/blog/running-claude-code-unattended-on-github-issues)
(en anglais).
