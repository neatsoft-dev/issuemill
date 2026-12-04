# Textes pour les réseaux : Agents IA autonomes : ce qu’ils livrent sans supervision

Hacker News se lit en anglais, donc la version française le remplace par le Journal du Hacker,
l’équivalent francophone. Reddit reste, sur r/developpeurs, où l’on parle de ces outils en français.

## X

1 366 des 1 461 exécutions de Claude Code sans supervision (93,5 %) se sont terminées sans rien me
demander. Ce qui a été livré seul, à quelle fréquence l’agent relecteur a renvoyé le travail, et ce
qui a attendu une personne :

https://<site>/fr/blog/agents-ia-autonomes-sans-supervision?utm_source=x

## LinkedIn

Pendant 26 jours, des agents IA de développement ont travaillé sur mes logiciels sans que je les
surveille. 93,5 % de leurs exécutions ne m’ont jamais rien demandé.

Ce qu’ils ont livré seuls : 859 modifications fusionnées, sur 754 des 856 tâches qu’ils ont prises.

Ce qui a eu besoin de moi :

- les choses que seul un propriétaire peut faire, comme un compte chez un autre service ou un
  réglage secret (85 fois) ;
- les décisions qu’une annulation ne rattrape pas, comme modifier de vraies données clients (4
  fois) ;
- décider quoi construire. Les agents écrivent beaucoup des tickets, mais c’est moi qui choisis
  quelles fonctionnalités sont construites.

La partie la plus lente du système, c’était moi. 64 de ces demandes réservées au propriétaire sont
encore ouvertes.

Tous les chiffres, y compris celui que je ne peux pas mesurer :

https://<site>/fr/blog/agents-ia-autonomes-sans-supervision?utm_source=linkedin

## Reddit

Subreddit : r/developpeurs

**Titre :** J’ai laissé Claude Code fusionner son propre travail pendant 26 jours. 93,5 % des
exécutions ne m’ont rien demandé. Voici ce que demandaient les autres.

**Texte :**

L’installation : chaque exécution prend un ticket GitHub, écrit la modification, un agent relecteur
séparé doit la valider, et elle n’est fusionnée que si toutes les vérifications et la branche main
sont au vert. Du 6 novembre au 1er décembre 2026.

- 1 461 exécutions, dont 1 366 (93,5 %) terminées sans question.
- 859 pull requests fusionnées, sur 754 des 856 tickets travaillés.
- Verdicts du relecteur : 56,8 % des PR fusionnées validées à la première relecture ; 244 ont eu
  besoin d’un tour de plus, 87 de deux, 40 de trois ou plus.
- Après fusion : 1 seul revert sur toute la période et sur tous mes dépôts, et il ne visait pas une
  PR d’agent. Main est passé du vert au rouge 38 fois après une fusion.
- 54 fusions de mes agents ont laissé main avec des tests en échec, dont 21 le 13 novembre. Depuis
  le 18 novembre, une règle bloque toute fusion tant que main est au rouge.

Ce qui est quand même allé à une personne : 85 demandes « seul le propriétaire peut faire ça »
(comptes, secrets, paiements), 4 décisions qu’une annulation ne rattrape pas, et 1 injection de
prompt présumée devant laquelle l’agent s’est arrêté au lieu de la suivre.

Ce que je ne peux pas mesurer : les bugs passés sous le nez du relecteur et pas encore trouvés. Je
n’enregistre que les reverts et les tests en échec.

L’article : https://<site>/fr/blog/agents-ia-autonomes-sans-supervision?utm_source=reddit

## Journal du Hacker

**Titre :** Ce que des agents IA de développement ont livré sans supervision en 26 jours

**Étiquettes :** ia, développement

https://<site>/fr/blog/agents-ia-autonomes-sans-supervision?utm_source=journalduhacker

## Telegram

26 jours d’agents IA de développement qui travaillent sans que je les surveille : 93,5 % des
exécutions ne m’ont jamais rien demandé.

Les autres m’ont demandé des choses que moi seul peux faire (comptes, secrets, paiements), 4 vraies
décisions, et une fois, un agent s’est arrêté parce qu’un texte essayait de lui donner des ordres.
Ce réflexe-là m’a bien plu.

La partie la plus lente du système, comme d’habitude, c’est moi.

https://<site>/fr/blog/agents-ia-autonomes-sans-supervision?utm_source=telegram
