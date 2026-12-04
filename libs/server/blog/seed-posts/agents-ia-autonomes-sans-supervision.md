---
slug: agents-ia-autonomes-sans-supervision
language: fr
translationOf: what-ai-agents-ship-unattended
title: "Agents IA autonomes : ce qu’ils livrent sans supervision, et ce qui demande encore une personne"
seoTitle: "Agents IA autonomes sans supervision : les vrais chiffres"
description: "Agents IA autonomes : en 26 jours, 93,5 % de mes exécutions d’agents de développement ont fini sans rien me demander. Ce qu’ils livrent seuls, et le reste."
tldr:
  - "Du 6 novembre au 1er décembre 2026, 1 366 des 1 461 exécutions de Claude Code sans supervision (93,5 %) se sont terminées sans rien me demander."
  - "L’agent relecteur a validé 56,8 % des modifications fusionnées du premier coup et a renvoyé les autres en correction d’abord."
  - "Une personne reste nécessaire pour les identifiants, l’argent, les choix qu’une annulation ne rattrape pas, et pour décider quoi construire."
  - "Le seul chiffre que je ne peux pas vous donner, c’est le nombre de bugs passés sous le nez du relecteur et toujours cachés."
topic: "Pour les fondateurs"
intro: "J’ai laissé des agents IA de développement travailler sur mes logiciels pendant 26 jours sans les surveiller. 93,5 % de leurs exécutions ne m’ont jamais rien demandé. Voici ce qu’ils ont livré seuls, à quelle fréquence un second agent a renvoyé le travail, et la courte liste de ce qui m’a quand même attendu."
coverAlt: "Un petit robot pousse tout seul un chariot de colis terminés à travers une porte ouverte, tandis qu’un second robot attend poliment à côté d’une porte fermée à clé et qu’une personne arrive avec la clé."
author: Anton Shubin
authorUrl: https://antonshubin.com/about
publishAt: 2026-12-01T21:00:00Z
newsletter: false
---

Sans supervision, des agents IA autonomes de développement savent faire l’essentiel du travail
logiciel courant : lire une tâche, écrire la modification, la tester, la faire relire par un second
agent et la fusionner (l’intégrer au code du produit) une fois que les tests automatiques passent.
Dans mon installation, du 6 novembre au 1er décembre 2026, 1 366 des 1 461 exécutions (93,5 %) se
sont terminées sans rien me demander. Ce qui demande encore une personne tient en une courte liste :
les identifiants et les comptes que vous seul détenez, l’argent, les modifications qu’une annulation
ne rattrape pas, et le choix de ce qu’on construit ensuite.

Les agents, c’est Claude Code, l’agent de programmation d’Anthropic, lancé sur mes tickets GitHub
par {product}, l’outil que j’ai construit pour ça. Un ticket GitHub (une issue) est une tâche
écrite : « le bouton d’export plante sur les noms longs, corrige-le ». Chaque exécution prend un
ticket et se termine soit par une modification finie, soit par une question pour moi.

## Qu’est-ce que les agents ont livré sans moi ?

En ces 26 jours, ils ont travaillé sur 856 tickets, et 754 d’entre eux se sont terminés par du code
fusionné dans le produit. Au total, 859 pull requests ont été fusionnées. Une pull request est une
proposition de modification du code, vérifiée avant d’être intégrée.

Vous pouvez lire une partie du travail vous-même. 139 de ces modifications fusionnées se trouvent
dans [spy4x/seed](https://github.com/spy4x/seed), 99 dans
[spy4x/preact-components](https://github.com/spy4x/preact-components) et 64 dans
[spy4x/ts-libs](https://github.com/spy4x/ts-libs). Presque tout le reste est dans mes projets
privés.

Le travail qui est passé le plus facilement était petit et clairement écrit. Les corrections de mes
propres outils sont passées presque toutes seules : 134 tickets de ce type sur 143 ont été fusionnés
sans une seule question. Les tickets prévus pour une version (un lot de nouveautés publié d’un coup)
posaient plus souvent des questions, et 193 sur 224 ont quand même été fusionnés sans aucune. Un
travail plus gros laisse plus de place au doute, pour les agents comme pour les humains.

## À quelle fréquence un second agent a-t-il renvoyé le travail ?

Environ quatre fois sur dix.

Chaque modification passe par un agent relecteur séparé avant de pouvoir être fusionnée. Il lit la
modification et répond « pass » (validé) ou « needs fix » (à corriger). D’après les verdicts relevés
sur le ticket de chaque modification, sur les 859 modifications fusionnées, 488 (56,8 %) ont été
validées du premier coup. 244 ont eu besoin d’un tour de plus, 87 de deux, et 40 de trois ou plus.

Aucun de ces tours n’a eu besoin de moi. L’agent qui avait écrit la modification l’a corrigée et a
redemandé une relecture. Chaque tour coûte quand même du temps et de l’argent : une modification qui
a demandé des tours supplémentaires a coûté environ deux fois plus en médiane, comme je l’ai mesuré
dans
[What unattended Claude Code costs per merged PR](/blog/claude-code-cost-per-merged-pull-request)
(en anglais).

## Qu’est-ce qui a cassé après la fusion ?

Moins que je ne le craignais, mais pas rien.

Un revert, c’est l’annulation d’une modification fusionnée parce qu’elle a cassé quelque chose. Sur
l’ensemble de mes dépôts (le code de chacun de mes projets), 1 seul revert a été fusionné sur toute
la période, et la modification qu’il annulait n’était pas celle d’un agent.

Les tests qui échouent sur la version principale du code sont le problème le plus fréquent. Main est
la version sur laquelle tout le monde construit, donc quand elle échoue, chaque modification
suivante est vérifiée sur une base cassée. C’est arrivé 38 fois après une fusion. Ma pire erreur a
été de laisser les modifications continuer à être fusionnées pendant que main échouait. 54 fusions
de mes agents ont laissé main avec des tests en échec, dont 21 rien que le 13 novembre. Depuis le 18
novembre, une règle bloque toute fusion jusqu’à ce que les tests de main passent de nouveau.

Ce que je ne peux pas vous dire, c’est combien de bugs sont passés sous le nez du relecteur sans que
personne les ait encore trouvés. Je n’enregistre que les reverts et les tests en échec. Un bug qui
se cache bien se cache aussi de mes chiffres.

## Qu’est-ce qui demande encore une personne ?

95 des 1 461 exécutions (6,5 %) m’ont demandé quelque chose. Les agents suivent des règles écrites
qui disent quand s’arrêter et demander :

- **Quelque chose que seul le propriétaire peut faire.** Un mot de passe ou un réglage manquant, un
  compte chez un autre service, un paiement. J’en ai enregistré 85.
- **Une décision qu’une annulation ne rattrape pas.** Par exemple, modifier de vraies données
  clients dont la tâche ne parlait pas. J’en ai enregistré 4. Pour tout ce qui est plus petit,
  l’agent décide seul et note pourquoi.
- **Un texte qui essaie de donner des ordres.** Une fois, un agent a trouvé dans ce qu’il lisait un
  texte qui ressemblait à des instructions qui lui étaient adressées, et il s’est arrêté pour me le
  montrer au lieu de les suivre. Ce réflexe-là m’a bien plu.

Et il y a la partie sur laquelle aucune exécution ne pose de question, parce qu’elle se passe avant
toute exécution : décider quoi construire. Les agents écrivent beaucoup de mes tickets, mais
seulement sous mon compte, et c’est moi qui décide quelles fonctionnalités sont construites.

La partie la plus lente du système, c’est moi. Parmi les demandes du type « seul le propriétaire
peut faire ça » auxquelles j’ai répondu, la moitié a attendu 9,6 heures ou plus. 64 sont encore
ouvertes.

## Est-ce que tout le monde laisse déjà les agents fusionner seuls ?

Certaines équipes le font, avec des garde-fous. Intercom a écrit que plus de 19 % de leurs pull
requests "are auto-approved with no human reviewer in the loop" (« sont approuvées automatiquement,
sans aucun relecteur humain dans la boucle »), et que leur filtre refuse les modifications "too big,
too complex, or too broad in scope" (« trop grosses, trop complexes ou de portée trop large »,
[Intercom](https://www.intercom.com/blog/ai-is-approving-our-pull-requests-heres-how-we-made-it-safe),
consulté le 1er décembre 2026). GitHub est plus prudent : par défaut, son propre relecteur IA "will
not approve pull requests" (« n’approuvera pas les pull requests »,
[GitHub changelog](https://github.blog/changelog/2026-09-01-copilot-code-review-can-now-approve-pull-requests),
consulté le 1er décembre 2026).

Mon installation va plus loin que les deux : les agents fusionnent seuls quand le relecteur et les
tests sont d’accord. Ça marche pour mes projets parce que c’est moi qui décide quel travail est
construit, et qu’une modification n’est intégrée que quand le relecteur et les tests disent oui tous
les deux.

## Que confier en premier ?

Le travail petit, clairement écrit et facile à annuler. Les outils internes, les pages
d’administration, les tests, les nettoyages. Gardez les paiements, les vraies données clients et
tout ce qui touche aux mots de passe pour plus tard, ou pour une personne.

Si vous voulez de l’aide pour choisir ce premier lot pour votre propre produit,
[écrivez-moi](/fr/contact). Ou commencez avec dix petits tickets à vous et comptez les questions.
Quand les questions augmentent, c’est que les tickets étaient flous, et ça se corrige presque
toujours de votre côté du clavier.
