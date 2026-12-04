---
slug: software-mit-ki-ohne-programmierkenntnisse
language: de
translationOf: non-technical-founder-ai-agents
title: "Software mit KI entwickeln ohne Programmierkenntnisse: Geht das als Gründer?"
seoTitle: "Software mit KI entwickeln ohne Programmierkenntnisse?"
description: "Software mit KI entwickeln ohne Programmierkenntnisse geht, wenn ein Entwickler Limits setzt und Sie bestimmen, was entsteht. Meine Agenten fragten 89-mal."
tldr:
  - Ja, als Gründer ohne Programmierkenntnisse können Sie Software von KI-Agenten bauen lassen, wenn jemand Technisches einmal die Leitplanken aufstellt.
  - "Ihr Teil: entscheiden, was gebaut wird, es klar aufschreiben und antworten, wenn die Agenten fragen."
  - In 26 Tagen haben mich meine Agenten um 85 Dinge gebeten, die nur ich erledigen konnte, und um 4 echte Entscheidungen.
  - Nicht überspringen können Sie die erste Woche, denn dann geht die Einrichtung auf eine Weise kaputt, die nur ein Entwickler bemerkt.
topic: Für Gründer
intro: "Ja, als Gründer ohne Programmierkenntnisse können Sie Ihr Produkt von KI-Agenten bauen lassen, unter zwei Bedingungen: Jemand Technisches stellt einmal die Leitplanken auf, und Sie übernehmen den Teil, den nur ein Inhaber übernehmen kann. So sah dieser Teil bei mir über 26 Tage aus, in echten Zahlen."
coverAlt: "Ein Mensch skizziert am Schreibtisch ein einfaches Haus auf einem großen Blatt Papier, während hinter ihm kleine Roboter das echte Haus aus Bausteinen bauen und sich ein Roboter umdreht und zwei verschiedene Türen hochhält, zwischen denen der Mensch wählen soll."
author: Anton Shubin
authorUrl: https://antonshubin.com/about
publishAt: 2026-12-01T22:00:00Z
newsletter: false
---

Ja, Sie können Software mit KI entwickeln lassen, auch ohne Programmierkenntnisse, unter zwei
Bedingungen. Jemand Technisches stellt einmal die Leitplanken auf: Fristen, Ausgabenlimits, einen
Prüf-Agenten und eine Regel, wann eine Änderung übernommen werden darf. Und Sie übernehmen den Teil,
den nur ein Inhaber übernehmen kann: entscheiden, was gebaut wird, es klar aufschreiben und
antworten, wenn die Agenten fragen. Code schreiben, testen und prüfen erledigen die Agenten selbst.

Den zweiten Teil kenne ich gut, weil ich in meiner eigenen Einrichtung der Inhaber bin. Vom 6.
November bis zum 1. Dezember 2026 hat Claude Code, der Programmier-Agent von Anthropic, meine
Aufgabenliste abgearbeitet, gesteuert von {product}, dem Werkzeug, das ich dafür gebaut habe. 859
seiner Änderungen wurden in meine Produkte übernommen. Dabei bat es mich um 85 Dinge, die nur ich
erledigen konnte, und um 4 echte Entscheidungen.

Vorab eine Einschränkung. Ich bin Entwickler, diese Zahlen stammen also von einem Inhaber, der den
Code lesen kann. Unten sage ich, wo das eine Rolle gespielt hat.

## Was machen die Agenten ohne Sie?

Fast alles zwischen „hier ist die Aufgabe“ und „ist übernommen“. Ein Lauf liest eine Aufgabe,
schreibt den Code, führt die Tests aus und übergibt die Änderung an einen zweiten Agenten, der sie
prüft. Sagt der Prüf-Agent „bestanden“ und ist jeder automatische Test grün, wird die Änderung
übernommen. Niemand klickt irgendetwas.

Von 1.461 Läufen, die an einer Aufgabe gearbeitet haben, endeten 1.366, ohne mir eine einzige Frage
zu stellen. Das meiste von dem, was sie getan haben, habe ich erst hinterher gesehen, in der Liste
dessen, was übernommen wurde.

## Was bleibt für Sie?

Drei Aufgaben.

### Entscheiden, was gebaut wird

Die Agenten nehmen ihre Aufgaben aus GitHub-Issues. GitHub ist die Plattform, auf der Ihr Code
liegt, und ein Issue ist dort eine kurze Notiz: was sich ändern soll und woran Sie erkennen, dass
es erledigt ist. Auch Agenten schreiben viele meiner
Issues, aber welche Funktionen gebaut werden, entscheide ich.

Wie Sie diese Notizen schreiben, zählt mehr als alles andere, was Sie tun. Eine gute liest sich wie
eine Nachricht an einen neuen Mitarbeiter: „Auf der Rechnungsseite ignoriert die Summe den Rabatt.
Sie soll ihn abziehen. Erledigt, wenn eine Rechnung mit 10 % Rabatt die richtige Summe zeigt.“ Eine
schlechte sagt: „Rechnungen sind komisch.“

Meine eigenen Zahlen bestätigen das. Kleine, klare Korrekturen an meinen Werkzeugen wurden 134 von
143 Mal ohne eine einzige Frage übernommen. Bei größeren geplanten Funktionen fragten die Agenten
öfter nach, und trotzdem wurden 193 von 224 ohne Frage übernommen.

### Erledigen, was nur ein Inhaber erledigen kann

Manche Schritte brauchen Sie, weil die Agenten die Schlüssel nicht haben sollten. Ein Konto bei
einem anderen Dienst anlegen. Dafür bezahlen. Ein Passwort oder eine geheime Einstellung dort
hinterlegen, wo die Software sie lesen kann. Ein Agent, der so etwas braucht, hält an, sagt genau,
was er braucht, und wartet.

In 26 Tagen bekam ich 85 solcher Anfragen. Worum es jeweils ging, habe ich nicht festgehalten,
deshalb kann ich sie Ihnen nicht nach Art aufschlüsseln.

Sagen kann ich Ihnen, dass ich der langsame Teil war. Von den Anfragen, die ich beantwortet habe,
wartete die Hälfte 9,6 Stunden oder länger. 64 sind noch offen. Die Agenten sind geduldig. Sie
machen einfach mit anderen Aufgaben weiter, während Ihre Antwort aussteht.

### Entscheidungen treffen, die sich nicht rückgängig machen lassen

Kleine Dinge entscheiden die Agenten selbst und schreiben auf, warum. Sie halten an und fragen,
bevor sie etwas tun, das sich nicht einfach rückgängig machen lässt, etwa echte Kundendaten ändern,
die die Aufgabe nicht erwähnt hat.

Das kam 4-mal vor. Drei davon habe ich nach 1,1, 4,8 und 5,8 Stunden beantwortet. Das sind die
Fragen, für die es einen Inhaber braucht, und sie sind selten.

## Was können Sie nicht überspringen?

Jemand Technisches, zumindest am Anfang.

Meine eigene erste Woche bestand vor allem darin, die Einrichtung rund um die Agenten zu reparieren:
89 Änderungen daran in sieben Tagen, 37 davon Fehlerbehebungen. Aufgaben wurden doppelt gestartet.
Eine fertige Änderung wurde nicht übernommen, weil eine Nachricht von GitHub verloren ging. Von
außen sehen solche Probleme nach nichts aus. Alles wirkt beschäftigt.

Das Schlimmste hat auch mich getäuscht, und ich bin Entwickler. Bei 54 übernommenen Änderungen
meiner Agenten schlugen danach die Tests auf der Hauptfassung des Codes fehl, bei 21 davon allein
am 13. November. Seit dem 18. November hält eine Regel jede Übernahme an, solange die Tests
fehlschlagen. Von außen sah es aus, als würde geliefert. Darunter ging der Code, auf dem alle
aufbauen, immer wieder kaputt.

Die Einrichtung braucht also einen Menschen, der so etwas sieht. Nach der ersten Woche würde ich
einmal pro Woche Zeit einplanen, um zu lesen, was übernommen wurde.

## Wie finden Sie diesen Menschen?

Drei Wege, vom günstigsten an:

- **Ein Entwickler, den Sie schon kennen**, richtet es ein. {product} ist kostenlos und steht unter
  der Lizenz AGPL-3.0. Sobald der Quellcode veröffentlicht ist, bekommen Sie es mit jeder Funktion.
- **Ich richte es für Sie ein**: $1.500, fest, auf Ihrer Maschine mit Ihren eigenen Claude-Abos,
  bis zu fünf Repositories (ein Repository ist der Code eines Projekts), die erste Woche gemeinsam
  gelesen und 30 Tage Hilfe per E-Mail. Die ersten fünf Kunden zahlen $900.
- **Ich betreibe es für Sie**, ab $2.000 im Monat: Ich halte es am Laufen, beantworte, was die
  Agenten fragen, lese jede Woche, was übernommen wurde, und sage Ihnen in einfachen Worten, was
  passiert ist. Monatlich kündbar.

Der Unterschied zwischen den letzten beiden ist vor allem, wer den Agenten um 3 Uhr nachts
antwortet. Mehr zu dieser Wahl steht in
[KI-Agenten selbst betreiben oder beauftragen?](/de/blog/ki-agenten-selbst-betreiben-oder-beauftragen).
Wenn Sie über Ihr Produkt sprechen möchten, [schreiben Sie mir](/de/contact).

## Was kostet der Betrieb?

Zwei Rechnungen: ein Claude-Abo, $100 im Monat für Max oder $200 für Ultra
([claude.com/pricing](https://claude.com/pricing), abgerufen am 1. Dezember 2026), und eine
Maschine, auf der alles läuft. Das Abo muss Ihres sein, auf Ihrer Maschine. In Anthropics
Bedingungen steht: „You also may not make your Account available to anyone else“, auf Deutsch: Sie
dürfen Ihr Konto auch niemand anderem zur Verfügung stellen
([Consumer Terms](https://www.anthropic.com/legal/consumer-terms), Abschnitt 2, abgerufen am 1.
Dezember 2026).

Zur Einordnung: Eine übernommene Änderung kostete im Median $5,59 zu
API-Listenpreisen. So viel würde dieselbe Arbeit kosten, wenn man pro Nutzung statt per Abo zahlt.
Die ganze Aufstellung steht in
[Was kostet Softwareentwicklung mit KI-Agenten?](/de/blog/was-kostet-softwareentwicklung-mit-ki-agenten).

## Worauf würde ich an Ihrer Stelle achten?

Auf die Zahl der Fragen pro Woche. Steigt sie, sind Ihre Issues vage geworden. Bleibt sie lange bei
null, prüfen Sie, ob die Agenten überhaupt noch laufen. Stille ist entweder eine sehr gute Woche
oder eine Maschine, die stillsteht.
