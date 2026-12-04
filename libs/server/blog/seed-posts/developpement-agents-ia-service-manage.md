---
slug: developpement-agents-ia-service-manage
language: fr
translationOf: managed-ai-development-week-by-week
title: "Développement avec agents IA en service managé : comment ça marche, semaine par semaine"
seoTitle: "Développement avec agents IA en service managé"
description: "Développement avec agents IA en service managé : les agents traitent vos tâches sur votre machine, une personne les pilote et rend compte chaque semaine."
tldr:
  - "En service managé, des agents IA traitent chaque jour votre liste de tâches sur votre propre machine, et une personne les fait tourner pour vous."
  - "Chaque semaine, cette personne répond à ce que demandent les agents, lit tout ce qui a été fusionné et vous dit en langage clair ce qui a changé."
  - "Vous écrivez toujours les tâches, fixez l’ordre et prenez les décisions que vous seul pouvez prendre : quatre, pendant mon propre premier mois."
  - "Mes quatre premières semaines sont passées des réparations du moteur au rythme de croisière, avec un arrêt et une frayeur en chemin."
topic: "Pour les fondateurs"
intro: "Dans le développement avec agents IA en service managé, des agents IA traitent votre liste de tâches sur votre machine, et une personne les fait tourner pour vous, répond à leurs questions et vous rend compte chaque semaine. Voici à quoi ressemblent ces semaines, avec mon propre premier mois comme exemple."
coverAlt: "Dans une serre, de petits robots entretiennent quatre bacs surélevés dont les plantes grandissent de gauche à droite, un robot fait la sieste dans un hamac au-dessus du troisième bac, et une personne avec un porte-bloc longe les rangées."
author: Anton Shubin
authorUrl: https://antonshubin.com/about
publishAt: 2026-12-01T14:00:00Z
newsletter: false
---

Le développement avec agents IA en service managé fonctionne ainsi : des agents IA traitent chaque
jour votre liste de tâches sur votre propre machine, et une personne les fait tourner pour vous.
Cette personne maintient la machine en marche, répond à ce que demandent les agents, lit chaque
semaine tout ce qui a été fusionné (intégré au code) et vous dit en langage clair ce qui a changé.
Dans mon offre, cette personne, c’est moi, à partir de 2 000 $ (dollars américains) par mois,
résiliable chaque mois. Voici à quoi ressemblent les semaines, à travers mon propre premier mois
avec la même installation.

## Qu’est-ce qui tourne pendant que personne ne regarde ?

L’outil s’appelle {product}. Il prend la tâche suivante de votre liste, la confie à Claude Code
(l’agent de programmation d’Anthropic) et laisse un second agent, l’agent relecteur, vérifier le
travail. La modification n’est fusionnée que lorsque le relecteur l’a validée et que tous les tests
automatiques passent. Puis il passe à la tâche suivante.

Vos tâches sont des tickets GitHub (des issues) : une courte note par chose que vous voulez, là où
vit déjà votre code. Des étiquettes posées dessus fixent l’ordre. Une tâche que les agents ne
peuvent pas terminer sans vous m’arrive d’abord, et ne vous parvient que si c’est une décision que
vous seul pouvez prendre.

Tout tourne sur votre machine, avec votre propre abonnement Claude. Les conditions d’Anthropic
disent : "You also may not make your Account available to anyone else" (« Vous ne pouvez pas non
plus mettre votre compte à la disposition de quelqu’un d’autre »,
[Consumer Terms](https://www.anthropic.com/legal/consumer-terms), section 2, consulté le 1er
décembre 2026).
Je ne fais donc jamais tourner votre travail sur mon abonnement. Le reste des règles est dans
[Agents IA de développement : les gérer en interne ou
externaliser ?](/fr/blog/agents-ia-developpement-en-interne-ou-externaliser).

## Première semaine : est-ce que ça colle à votre installation ?

Ma première semaine n’a duré que trois jours, parce que j’ai commencé le vendredi 6 novembre. En ces
quelques jours, 204 exécutions principales d’agents ont fusionné 79 modifications. L’essentiel de
mon propre effort est allé au moteur, le programme qui confie les tâches aux agents et vérifie leur
travail : au 12 novembre, je l’avais modifié 89 fois, et 37 de ces modifications étaient des
corrections. La file d’attente lançait deux fois la même tâche. Une modification qui passait tous
ses tests attendait un message de GitHub qui n’est jamais venu.

Votre première semaine ne sera pas la mienne, parce que le moteur intègre maintenant ces
corrections. Elle aura ses propres surprises : un test qui a besoin d’un mot de passe que personne
n’a noté, un dépôt (le code d’un projet) aux règles bizarres, une tâche écrite pour un humain qui
connaît le contexte. Dans l’offre de service managé, j’installe {product} sur votre machine, je
passe cette semaine à trouver ces problèmes et à les corriger, et nous lisons ensemble ce qui a été
fusionné.

## Deuxième semaine : la vitesse, et la première frayeur

Ma deuxième semaine a été la plus chargée : 520 exécutions principales et 344 modifications
fusionnées. Au tarif public de l’API, le travail de cette semaine aurait coûté 2 811 $ ; je payais
un abonnement Claude, donc ce chiffre est ce que coûterait le même travail facturé au volume de
texte, et l’abonnement était ma vraie facture.

C’est aussi la semaine où j’ai compris ce que veut dire « main au rouge » à grande échelle. Chaque
dépôt a une copie principale de son code (la branche main), et des tests tournent dessus après
chaque modification ; « au rouge » veut dire qu’ils échouent. Mes agents ne fusionnaient que des
modifications dont les propres tests passaient, mais rien ne les empêchait de fusionner pendant que
main était au rouge. Rien que le 13 novembre, 21 fusions de mes agents ont laissé main avec des
tests en échec. Depuis le 18 novembre, chaque fusion attend tant que main est au rouge, du moment
que ses tests l’ont signalé.

Voilà ce que « lire chaque semaine ce qui a été fusionné » veut dire en pratique. Il s’agit moins
d’admirer le résultat que de repérer la tendance avant qu’elle vous coûte un week-end.

## Troisième semaine : la pause du quota

La troisième semaine, 304 modifications ont été fusionnées, puis le moteur s’est tu. Un abonnement
Claude a un quota hebdomadaire, une allocation qui se renouvelle une fois par semaine. Le 20
novembre, mon moteur a atteint 90 % de ce quota et s’est mis en pause tout seul, comme je l’avais
prévu, pendant environ 4,7 jours. Une limite de dépense quotidienne à zéro l’a ensuite tenu à
l’arrêt jusqu’au 27 novembre.

Rien n’était cassé, et c’est pour ça que personne ne l’a remarqué. Un service managé, c’est surtout
ça : quelqu’un dont le métier est de remarquer le silence.

## Quatrième semaine : le rythme de croisière

La quatrième semaine, 99 modifications ont été fusionnées, alors que le moteur n’a tourné qu’à
partir du 27 novembre. Le 28 novembre, j’ai remplacé l’arrêt au pourcentage par une limite
quotidienne en dollars par groupe de projets, donc le moteur s’arrête maintenant à une dépense que
j’ai choisie. Après les trois premières semaines, l’objectif était l’ennui, et la quatrième semaine
a été ennuyeuse : des tâches qui entrent, des modifications relues qui sortent.

## Que dit le compte rendu hebdomadaire ?

Voici le compte rendu qu’aurait produit ma semaine du 16 novembre, écrit pour un fondateur plutôt
que pour un développeur. Je ne l’ai jamais envoyé, puisque j’en étais le seul lecteur, mais c’est la
forme que vous recevez :

> Cette semaine, les agents ont fusionné 304 modifications. La plupart concernaient le parcours
> d’inscription et les pages de paramètres que vous aviez demandés. Deux tâches vous attendent : une
> clé de test d’un prestataire de paiement, et un choix entre deux mises en page pour la page de
> tarifs (je penche pour la première, raisons dans la note). À partir de vendredi, les agents
> étaient à l’arrêt, parce que le moteur s’est mis en pause près du quota hebdomadaire de
> l’abonnement ; ils repartent après le renouvellement. La semaine prochaine, je veux découper la
> tâche des rapports, qui est revenue trois fois en correction.

Le parcours d’inscription, la page de tarifs, la clé de paiement et la tâche des rapports sont des
exemples pour montrer la forme ; ma propre semaine était répartie sur mes propres projets. Le nombre
de modifications et le vendredi à l’arrêt sont réels. Ceci aussi : sur tout mon premier mois, une
seule modification a été annulée dans l’ensemble de mes dépôts, et ce n’était pas une de celles des
agents.

Si vous voulez des semaines comme celles-là sans être celui qui les fait tourner,
[dites-moi ce que vous construisez](/fr/contact). Si votre projet est assez petit pour que vous
soyez mieux servi en le faisant tourner vous-même, je vous le dirai aussi.

## Que vous reste-t-il à faire ?

Trois choses, et aucune ne demande de développeur.

Vous écrivez les tâches sous forme de tickets GitHub, avec des mots simples : ce que vous voulez et
comment vous saurez que ça marche. Une tâche claire coûte moins cher : pendant mon mois, une
modification renvoyée ne serait-ce qu’une fois par l’agent relecteur coûtait environ deux fois plus
en médiane (8,00 $ contre 4,19 $).

Vous fixez l’ordre. Une étiquette ou un jalon (un groupe de tâches daté) dit ce qui passe en
premier, et le moteur l’applique automatiquement, par son code.

Vous prenez les décisions que seul un propriétaire peut prendre. Pendant mon premier mois, sur 1 461
exécutions principales d’agents, il y a eu quatre vraies décisions. J’ai répondu à trois d’entre
elles en moins de six heures, et une est toujours ouverte, ce qui en dit plus sur moi que sur le
système.

## Est-ce que ça s’améliore chaque semaine ?

Chez moi, globalement oui. Je mesure chaque semaine le nombre de tâches fusionnées pour 100 $ de
travail d’agent au tarif public. Il est passé de 10,1 pendant mes trois premiers jours à 12,7 la
troisième semaine, puis il est redescendu à 12,6 la quatrième. Une rétrospective quotidienne, une
exécution d’agent de plus, lit les exécutions de la journée, note ce qui a fait perdre du temps
(l’attente des tests, les relectures refusées, les tâches floues) et crée un ticket pour corriger le
pire de la liste. Je ne peux pas prouver quelle part de la hausse elle explique, puisqu’elle
tournait dès le premier jour, mais je ne m’en passerais pas.

Chez vous, ça peut aller plus vite ou plus lentement. Votre code, vos tâches et vos tests ne sont
pas les miens, donc je promets le travail et les comptes rendus, jamais un chiffre. Le côté coûts de
tout ça est dans [Combien coûte le développement logiciel avec des agents
IA ?](/fr/blog/cout-developpement-logiciel-agents-ia), et l’installation technique derrière dans
[Running Claude Code unattended on GitHub issues](/blog/running-claude-code-unattended-on-github-issues)
(en anglais).
