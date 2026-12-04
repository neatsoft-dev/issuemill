# Textes pour les réseaux : Installer des agents IA de développement sur vos serveurs, jour par jour

Hacker News se lit en anglais, donc la version française le remplace par LinuxFr.org (section
« Liens »), qui convient à l’angle Linux, systemd et auto-hébergement de cet article, et par le
Journal du Hacker. Reddit reste, sur r/developpeurs, où l’on parle de ces outils en français.

## X

Sur 1 461 exécutions de Claude Code sans supervision sur un ticket, ma limite de 3 heures n’en a
arrêté qu’une. Toute l’installation sur votre serveur, jour par jour : machine, votre connexion
Claude, étiquettes, limites à partir de 0 $, relecteur.

https://<site>/fr/blog/installer-agents-ia-sur-son-serveur?utm_source=x

## LinkedIn

Ma propre première semaine d’agents IA de développement sans supervision a surtout consisté à
réparer l’installation autour d’eux : 89 modifications en sept jours, dont 37 corrections.

C’est pour ça que je planifie aujourd’hui toute installation sur cinq jours, une étape par jour :

1. La machine, avec votre connexion Claude saisie par vous. Les conditions d’Anthropic interdisent
   de partager un compte, donc elle n’est jamais utilisée sur le serveur de quelqu’un d’autre.
2. Quels dépôts, et quels tickets GitHub les agents ont le droit de prendre.
3. Les limites de dépense, à partir de 0 $.
4. Un agent relecteur, et la règle qui dit quand une modification peut être intégrée.
5. Les premiers vrais tickets.

Ensuite, une semaine à lire ensemble chaque modification fusionnée, parce que cette semaine-là
révèle ce que personne n’a écrit.

Je l’ai rédigé pour les fondateurs et les responsables des opérations, avec chaque chiffre tiré de
ma propre machine :

https://<site>/fr/blog/installer-agents-ia-sur-son-serveur?utm_source=linkedin

## Reddit

Subreddit : r/developpeurs

**Titre :** À quoi ressemble l’installation d’agents IA de développement sur son propre serveur,
étape par étape, avec les chiffres de 26 jours de mes exécutions

**Texte :**

Je fais tourner Claude Code sans supervision sur mes propres tickets GitHub depuis 26 jours, sur une
seule machine Linux : 1 654 exécutions, 859 pull requests fusionnées. L’installation, dans l’ordre
où je la referais :

- **La machine.** Une exécution peut utiliser les 8 Go de mémoire que je lui accorde, et 245 des
  1 661 processus d’agent de mon journal système l’ont fait. Un serveur cloud de 8 Go suffit donc
  pour une exécution à la fois et guère plus.
- **La connexion Claude reste sur cette machine, saisie par son propriétaire.** Consumer Terms
  d’Anthropic : "You also may not make your Account available to anyone else" (vous ne pouvez pas
  mettre votre compte à la disposition de quelqu’un d’autre).
- **Des garde-fous par exécution.** Chaque exécution est une unité systemd avec une limite de
  3 heures, un plafond de 8 Go de mémoire et un plafond de 4 000 processus. La limite de temps a
  arrêté 1 des 1 461 exécutions sur un ticket : un agent occupé par 745 appels d’outils sur un seul
  ticket. Aucune exécution n’a été tuée pour la mémoire, et aucune n’a atteint le plafond de
  processus.
- **Les étiquettes décident de ce que prennent les agents**, et aujourd’hui seuls les tickets que
  j’ai ouverts sont pris.
- **Les limites de dépense partent de 0 $**, par groupe de projets et par jour. Une de mes premières
  règles mettait tout en pause à 90 % du quota hebdomadaire et a laissé la machine inactive environ
  4,7 jours.
- **Un agent relecteur, plus des vérifications vertes, plus une branche main verte** avant toute
  fusion. 54 fusions de mes agents ont laissé main avec des tests en échec, dont 21 en une journée.
  Depuis le 18 novembre, la règle « main doit être vert » bloque toute fusion tant que main est en
  échec.
- **Lisez la première semaine de près.** La mienne : 89 commits sur l’installation, dont 37
  corrections.

L’article complet : https://<site>/fr/blog/installer-agents-ia-sur-son-serveur?utm_source=reddit

## LinuxFr.org

**Titre du lien :** Faire tourner des agents IA de développement sur son propre serveur Linux, avec
systemd comme garde-fou

https://<site>/fr/blog/installer-agents-ia-sur-son-serveur?utm_source=linuxfr

## Journal du Hacker

**Titre :** Installer des agents IA de développement sur son propre serveur, jour par jour

**Étiquettes :** ia, auto-hébergement, linux

https://<site>/fr/blog/installer-agents-ia-sur-son-serveur?utm_source=journalduhacker

## Telegram

Comment installer des agents IA de développement sur votre propre serveur, un jour à la fois.

Mon chiffre préféré de l’article : sur 1 461 exécutions sur un ticket, la limite de 3 heures en a
arrêté exactement une. Cette exécution n’était pas bloquée. Elle était occupée : 745 actions
séparées sur un seul ticket, sans jamais décider qu’elle avait fini.

Le reste : votre propre connexion Claude sur votre propre machine, des étiquettes, des limites à
partir de 0 $, un agent relecteur et une première semaine lue de près.

https://<site>/fr/blog/installer-agents-ia-sur-son-serveur?utm_source=telegram
