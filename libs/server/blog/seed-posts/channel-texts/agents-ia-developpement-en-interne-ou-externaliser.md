# Textes pour les réseaux : Agents IA de développement : les gérer en interne ou externaliser ?

Hacker News se lit en anglais, donc la version française le remplace par le Journal du Hacker,
l’équivalent francophone. Reddit reste, sur r/developpeurs, où l’on parle de ces outils en français.

## X

J’ai écrit moi-même le moteur de mes agents IA, et la première semaine a quand même demandé 37
corrections. Puis 4,7 jours d’arrêt dû au quota hebdomadaire. Puis 21 fusions en un jour qui ont
cassé les tests du code principal. En interne ou externalisé ?

https://<site>/fr/blog/agents-ia-developpement-en-interne-ou-externaliser?utm_source=x

## LinkedIn

J’ai construit le moteur qui fait tourner mes agents IA de développement, et mon premier mois avec
lui s’est quand même passé comme ça : 37 corrections la première semaine, 4,7 jours d’arrêt quand le
moteur s’est mis en pause près du quota hebdomadaire de Claude, et 54 fusions de mes agents qui ont
laissé le code principal avec des tests en échec, dont 21 en une seule journée. Depuis le 18
novembre, une règle bloque toute fusion tant que le code principal est en échec.

Alors, un fondateur doit-il gérer ses agents IA de développement en interne, ou confier ça à
quelqu’un ?

Si un développeur de votre équipe aime ce genre de plomberie, gardez-les en interne et économisez
l’argent. Si personne n’en a envie, externalisez. Dans les deux cas, l’abonnement Claude reste le
vôtre, sur votre machine : les conditions d’Anthropic interdisent de mettre un compte à la
disposition de quelqu’un d’autre.

La comparaison honnête, en commençant par les arguments pour le faire vous-même :

https://<site>/fr/blog/agents-ia-developpement-en-interne-ou-externaliser?utm_source=linkedin

## Reddit

Subreddit : r/developpeurs

**Titre :** Ce qu’a demandé le premier mois d’agents IA de développement auto-hébergés, raconté par
celui qui a écrit le moteur

**Texte :**

Je fais tourner Claude Code sans supervision sur mes propres tickets GitHub, sur ma propre machine.
Même avec un moteur écrit par moi, le premier mois a connu trois types d’ennuis qu’il vaut mieux
connaître avant d’auto-héberger :

- La plomberie. Première semaine : 89 commits sur le moteur, dont 37 corrections. Des tâches lancées
  deux fois, des verrous qui restaient en place, un webhook manqué qui laissait une PR au vert sans
  fusion.
- Le quota. Un abonnement a un quota hebdomadaire. Mon moteur se mettait en pause à 90 % et il est
  resté inactif environ 4,7 jours.
- La branche main cassée. Le moteur ne fusionnait que des PR aux vérifications vertes, mais rien ne
  bloquait la fusion suivante quand main était au rouge. 54 fusions d’agents ont laissé main au
  rouge, dont 21 le 13 novembre. Depuis le 18 novembre, une règle « bloquer tant que main est au
  rouge » empêche les fusions de s’empiler sur un main cassé. Quelques-unes passent encore pendant
  que les tests de main tournent.

Côté conditions : les Consumer Terms d’Anthropic disent "You also may not make your Account
available to anyone else" (vous ne pouvez pas mettre votre compte à la disposition de quelqu’un
d’autre), et la page juridique de Claude Code dit que les clients ne peuvent pas payer, revendre ou
servir d’intermédiaire pour l’usage de Claude. Donc, qui que ce soit qui le fasse tourner,
l’abonnement devrait appartenir à l’utilisateur, sur sa propre machine.

L’article, avec les sources :
https://<site>/fr/blog/agents-ia-developpement-en-interne-ou-externaliser?utm_source=reddit

## Journal du Hacker

**Titre :** Auto-héberger des agents IA de développement : ce qu’a demandé le premier mois

**Étiquettes :** ia, auto-hébergement

https://<site>/fr/blog/agents-ia-developpement-en-interne-ou-externaliser?utm_source=journalduhacker

## Telegram

Agents IA de développement : les gérer en interne ou externaliser ? J’ai écrit le moteur moi-même,
et j’ai quand même eu 37 corrections la première semaine, 4,7 jours d’arrêt dû au quota
hebdomadaire et 54 fusions d’agents qui ont laissé le code principal avec des tests en échec.

Mon avis : si un de vos développeurs aime ce genre de plomberie, faites-le en interne. Sinon,
externalisez. Et dans les deux cas, votre abonnement Claude reste sur votre machine, selon les
conditions d’Anthropic.

https://<site>/fr/blog/agents-ia-developpement-en-interne-ou-externaliser?utm_source=telegram
