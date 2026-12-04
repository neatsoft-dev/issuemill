---
slug: agents-ia-developpement-en-interne-ou-externaliser
language: fr
translationOf: run-ai-coding-agents-yourself-or-hire-someone
title: "Agents IA de développement : les gérer en interne ou externaliser ?"
seoTitle: "Agents IA de développement : en interne ou externaliser ?"
description: "Agents IA de développement : en interne si un de vos développeurs aime gérer une machine, sinon externalisez. Agents et compte Claude restent à vous."
tldr:
  - "Gérez vous-même vos agents IA de développement si quelqu’un chez vous aime faire tourner une machine et peut y consacrer un premier mois chaotique."
  - "Confiez-les à quelqu’un si personne n’en a envie, ou si les heures de cette personne coûtent plus cher que le forfait."
  - "Dans les deux cas, les agents tournent sur votre machine avec votre propre abonnement Claude : les conditions d’Anthropic réservent un compte à la personne qui le détient."
  - "Mon premier mois : 37 corrections du moteur dès la première semaine, 4,7 jours d’arrêt dû au quota hebdomadaire, puis une règle ajoutée après 21 fusions en un jour qui ont cassé les tests."
topic: "Pour les fondateurs"
intro: "Gérez vos agents IA de développement en interne si quelqu’un chez vous aime faire tourner une machine et peut y consacrer un premier mois chaotique ; externalisez si personne n’en a envie. Voici une comparaison honnête, ce que mon propre premier mois m’a coûté, et pourquoi votre abonnement Claude reste à vous dans les deux cas."
coverAlt: "Deux ateliers identiques, chacun avec un petit robot au travail sur un établi : à gauche, une personne allongée sous l’établi répare une fuite avec une clé à molette ; à droite, une personne lit dans un fauteuil pendant qu’un robot assistant avec une caisse à outils répare la même fuite."
author: Anton Shubin
authorUrl: https://antonshubin.com/about
publishAt: 2026-12-01T13:00:00Z
newsletter: false
---

Gardez vos agents IA de développement en interne si quelqu’un chez vous, vous-même ou un
développeur, aime faire tourner une machine et peut y consacrer un premier mois chaotique.
Externalisez si personne n’en a envie, ou si les heures de cette personne coûtent plus cher que le
forfait. Le logiciel est le même dans les deux cas : {product} est gratuit, et les agents tournent
sur votre machine avec votre propre abonnement Claude, parce que les conditions d’Anthropic
réservent un abonnement à la personne qui le détient.

Je construis {product} et je vends de l’aide pour s’en servir, alors lisez ceci en gardant ça en
tête. Je vais d’abord plaider pour le faire vous-même, parce que l’argument est solide.

Les montants en dollars de cet article sont en dollars américains.

## Pourquoi faire tourner les agents vous-même ?

Ça ne coûte que votre temps. {product} est gratuit sous licence AGPL-3.0, avec toutes ses fonctions,
rien de réservé à une offre payante, et vous pourrez le faire tourner vous-même dès l’ouverture du
code source. Votre facture, c’est votre abonnement Claude et une machine. Je détaille ce montant
dans [l’article sur le coût du développement logiciel avec des agents
IA](/fr/blog/cout-developpement-logiciel-agents-ia).

Personne ne se trouve entre vous et votre code. Les agents travaillent sur votre machine, dans votre
GitHub, sur votre compte. Vous voyez chaque tâche qu’ils prennent et chaque modification qu’ils
font, au moment où ils la font.

Vous apprenez le métier. Les agents IA feront désormais partie de la façon dont on construit des
logiciels, et une équipe qui les a fait tourner un mois sait quoi leur demander. Ça, vous ne pouvez
pas me l’acheter sous forme de rapport hebdomadaire.

Si vous avez un développeur que cette liste enthousiasme, arrêtez-vous ici et laissez-le faire.

## Qu’est-ce que le faire moi-même m’a vraiment demandé ?

J’ai écrit le moteur, le programme qui confie les tâches à mes agents et vérifie leur travail, donc
j’avais tous les avantages. Le premier mois a quand même été mouvementé.

### Une semaine de corrections

La première semaine, j’ai apporté 89 modifications au moteur qui pilote les agents, dont 37
corrections. La file d’attente lançait deux fois la même tâche. Une tâche terminée restait
verrouillée comme si un agent la tenait encore. Une modification qui avait passé toutes les
vérifications restait là sans être fusionnée (intégrée au code principal), parce qu’un message de
GitHub n’était jamais arrivé. Rien de tout ça ne tient à une IA brillante ou stupide. C’est de la
plomberie, et la plomberie demande quelqu’un qui aime la plomberie.

### Quatre jours et demi à l’arrêt

Un abonnement Claude a un quota hebdomadaire, une allocation qui se renouvelle une fois par semaine.
Mon moteur était réglé pour s’arrêter à 90 % de ce quota. Le 20 novembre, il l’a fait, et les agents
sont restés inactifs environ 4,7 jours jusqu’au renouvellement. Ensuite, une limite de dépense
quotidienne à zéro les a tenus à l’arrêt jusqu’au 27 novembre. Rien n’était cassé. Le système
attendait, très poliment, que je m’en aperçoive.

### 54 fusions qui ont cassé le code principal

Chacun de mes dépôts (un dépôt, c’est le code d’un projet et son historique) a une copie principale
du code (la branche main), et des tests automatiques tournent dessus après chaque modification.
Quand ces tests échouent, les développeurs disent que main est « au rouge ». Mes agents ne
fusionnaient une modification qu’une fois ses propres tests passés, mais rien n’empêchait la fusion
suivante pendant que main était au rouge. 54 modifications de mes agents ont été fusionnées en
laissant main avec des tests en échec, dont 21 rien que le 13 novembre. Depuis le 18 novembre, une
règle bloque toute fusion tant que main est au rouge, si bien qu’une mauvaise modification ne se
retrouve plus avec vingt autres empilées dessus. Quelques-unes passent encore : la règle ne voit
l’échec de main qu’une fois ses tests terminés, et une fusion peut arriver pendant qu’ils tournent
encore.

Voilà le tableau honnête du « faire soi-même » : l’outil fonctionne, et le premier mois vous apprend
en quoi votre installation diffère de la mienne.

## Qu’est-ce que l’externalisation change ?

Externaliser change qui s’occupe de ce mois-là, et rien d’autre. Votre machine, votre code, votre
GitHub et votre abonnement Claude restent à vous. Si vous arrêtez de me payer, l’installation reste
sur votre machine, et {product} reste gratuit à faire tourner.

Je propose deux niveaux :

- Installation sur vos serveurs, 1 500 $ une fois. Je l’installe sur votre machine avec votre
  abonnement Claude, je connecte jusqu’à cinq dépôts, j’adapte les règles à votre travail, je lis
  avec vous les résultats de la première semaine et je réponds à vos e-mails pendant 30 jours. Les
  cinq premiers clients paient 900 $ : ils acceptent quelques imperfections et me disent ce qui a
  cassé. Après cinq clients, ce prix disparaît.
- Service managé, à partir de 2 000 $ par mois. Je le fais tourner pour vous : je le maintiens en
  marche, je réponds à ce que demandent les agents, je lis chaque semaine ce qui a été fusionné et
  je vous fais un compte rendu en langage clair. Résiliable chaque mois.

Il y a aussi une offre équipe à partir de 6 000 $, pour les entreprises qui ont leurs propres
développeurs et veulent des règles, de la relecture et de la formation pour leur workflow IA. Elle
commence par un appel gratuit.

Si vous penchez pour l’externalisation, [dites-moi ce que vous construisez](/fr/contact). Je préfère
vous convaincre de le faire vous-même que vous vendre un mois dont vous n’avez pas besoin.

## Pourquoi votre abonnement Claude reste-t-il à vous ?

Parce que les conditions le disent, et parce que c’est plus sûr pour vous.

Les Consumer Terms d’Anthropic, qui couvrent les formules Pro, Max et Ultra, disent : "You also may
not make your Account available to anyone else" (« Vous ne pouvez pas non plus mettre votre compte à
la disposition de quelqu’un d’autre »,
[Consumer Terms](https://www.anthropic.com/legal/consumer-terms), section 2, consulté le 1er
décembre 2026).
La page juridique de Claude Code ajoute que les produits construits dessus ne peuvent pas faire
passer des requêtes par un abonnement "on behalf of their users" (« pour le compte de leurs
utilisateurs »), et que "Customers may not pay for, resell, or intermediate Claude usage" (« les
clients ne peuvent pas payer, revendre ou servir d’intermédiaire pour l’usage de Claude »,
[legal and compliance](https://code.claude.com/docs/en/legal-and-compliance), consulté le 1er
décembre
2026).

Ma lecture : votre abonnement est connecté sur votre machine, pour votre travail. Je ne fais jamais
tourner vos tâches sur mon abonnement, et je ne mets jamais le vôtre sur un de mes serveurs. Il
n’existe pas non plus de version cloud de {product} à laquelle s’inscrire. Je ne suis pas votre
avocat, et Anthropic peut faire appliquer ces règles "without prior notice" (« sans préavis », même
page), alors lisez ces deux pages vous-même avant de bâtir une activité dessus.

## Côte à côte

|                                          | Vous-même | Installation                                       | Service managé                                               |
| ---------------------------------------- | --------- | -------------------------------------------------- | ------------------------------------------------------------ |
| Ce que vous me payez                     | Rien      | 1 500 $ une fois, ou 900 $ parmi les cinq premiers | À partir de 2 000 $ par mois                                 |
| Qui répare quand ça casse                | Vous      | Moi pendant 30 jours, puis vous                    | Moi                                                          |
| Qui répond aux agents                    | Vous      | Vous                                               | Moi, et vous pour les décisions que vous seul pouvez prendre |
| Qui lit ce qui a été fusionné            | Vous      | Nous deux la première semaine, puis vous           | Moi, avec un compte rendu clair pour vous                    |
| Votre abonnement Claude et votre machine | À vous    | À vous                                             | À vous                                                       |

## Quand vaut-il mieux le faire vous-même ?

Quand vous avez un développeur qui aimerait la plomberie décrite plus haut. Quand votre travail est
assez petit pour qu’un arrêt dû au quota hebdomadaire ne vous coûte rien. Quand apprendre comment
fonctionnent les agents fait partie de l’objectif. Dans ces trois cas, gardez votre argent.

Externalisez quand la personne qui s’en occuperait, c’est vous, un fondateur dont l’heure rapporte
plus auprès des clients que passée à lire pourquoi une fusion a été bloquée. Ou quand vous avez
essayé, que vous y avez passé un week-end, et que les agents sont maintenant très occupés à faire
quelque chose que vous n’avez pas demandé.

Le déroulé d’un mois en service managé, semaine par semaine, est dans [Développement avec agents IA
en service managé : comment ça marche, semaine par
semaine](/fr/blog/developpement-agents-ia-service-manage). Si vous choisissez l’autre voie et voulez
la partie technique, commencez par
[Running Claude Code unattended on GitHub issues](/blog/running-claude-code-unattended-on-github-issues)
(en anglais).
