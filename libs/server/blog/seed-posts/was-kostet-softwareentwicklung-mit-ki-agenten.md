---
slug: was-kostet-softwareentwicklung-mit-ki-agenten
language: de
translationOf: what-ai-agents-cost-to-build-your-software
title: "Was kostet Softwareentwicklung mit KI-Agenten? Meine echten Zahlen"
seoTitle: "Was kostet Softwareentwicklung mit KI-Agenten?"
description: "Softwareentwicklung mit KI-Agenten kostet ein Claude-Abo, eine Maschine und die Zeit eines Menschen. Agenten: im Median $5,59 pro übernommener Änderung."
tldr:
  - Jede Variante braucht Ihr eigenes Claude-Abo ($20 bis $200 im Monat) und eine Maschine, auf der die Agenten laufen.
  - "Die Arbeit der Agenten ist günstig: im Median $5,59 an Claude pro übernommener Änderung, über 859 meiner Änderungen, zu API-Listenpreisen, obwohl ich ein Abo bezahlt habe."
  - "Der eigentliche Kostenpunkt ist ein Mensch: Jemand beantwortet die Fragen der Agenten, liest, was sie liefern, und hält die Maschine am Laufen."
  - "{product} ist kostenlos, wenn Sie es selbst betreiben, sobald der Quellcode offen ist. Die Einrichtung kostet $1.500 ($900 für die ersten fünf Kunden), der Managed Service ab $2.000 im Monat."
topic: Für Gründer
intro: "Softwareentwicklung mit KI-Agenten kostet ein Claude-Abo, eine Maschine und die Zeit eines Menschen. Die Arbeit der Agenten ist der kleine Posten: Die mittlere Änderung, die meine Agenten im November übernommen haben, verbrauchte $5,59 an Claude zu API-Listenpreisen, obwohl ich ein Abo bezahlt habe. Hier ist jeder Kostenpunkt, mit meinen eigenen Zahlen."
coverAlt: "Auf einer Balkenwaage schwebt ein kleiner Roboter, der Spielzeugklötze zu einem Häuschen stapelt, oben in der leichten Schale, während die schwere Schale unter einer großen Sanduhr und einem leeren Bürostuhl mit einer Kaffeetasse auf dem Sitz nach unten sinkt."
author: Anton Shubin
authorUrl: https://antonshubin.com/about
publishAt: 2026-12-01T12:00:00Z
newsletter: false
---

Was kostet Softwareentwicklung mit KI-Agenten? Drei Dinge: Ihr eigenes Claude-Abo ($20 bis $200
im Monat), eine Maschine, auf der die Agenten laufen, und die Zeit eines Menschen, der sie
einrichtet, ihre Fragen beantwortet und liest, was sie liefern. Die Arbeit der Agenten selbst ist
der kleine Posten. Zwischen dem 6. November und dem 1. Dezember 2026 haben meine Agenten 859
Änderungen in den Code übernommen. Die mittlere davon (der Median) verbrauchte $5,59 an Claude zu
API-Listenpreisen, obwohl ich ein Abo mit festem Preis bezahlt habe. Teuer ist der Mensch, egal ob
das Sie sind, Ihr Entwickler oder ich.

Alle Dollarbeträge in diesem Artikel sind US-Dollar.

## Was zahlen Sie in welcher Variante?

Ich betreibe KI-Agenten auf meiner eigenen Maschine mit {product}, dem Werkzeug, das ich dafür
gebaut habe. Es gibt Claude Code (dem Programmier-Agenten von Anthropic) eine Aufgabe nach der
anderen aus Ihrer Liste, prüft das Ergebnis und übernimmt die Änderung erst dann in Ihren Code, wenn
alle Prüfungen bestanden sind. Sie können es auf vier Arten haben:

| Variante                      | Sie zahlen                                        | Wer die Arbeit macht                 |
| ----------------------------- | ------------------------------------------------- | ------------------------------------ |
| Selbst betreiben              | $0 für {product}                                  | Sie oder Ihr Entwickler              |
| Einrichtung auf Ihren Servern | $1.500 einmalig ($900 für die ersten fünf Kunden) | Ich installiere, Sie betreiben       |
| Managed Service               | Ab $2.000 im Monat, monatlich kündbar             | Ich betreibe es für Sie              |
| KI-Workflow für Teams         | Ab $6.000                                         | Für ein Team mit eigenen Entwicklern |

Zu jeder Zeile kommen Ihr eigenes Claude-Abo und Ihre eigene Maschine. In keiner Variante verkaufe
ich Ihnen Claude weiter, und warum, steht in den nächsten Abschnitten.

„Selbst betreiben“ heißt: das ganze Produkt mit jeder Funktion, unter der Lizenz AGPL-3.0. Sie
dürfen es frei nutzen und ändern. Wenn Sie eine geänderte Fassung anderen als Dienst anbieten, legen
Sie Ihre Änderungen offen. Herunterladen können Sie es, sobald der Quellcode offen ist. Bis dahin
bekommen Sie es über die anderen drei Zeilen.

Die Einrichtungsgebühr umfasst die Installation auf Ihrer Maschine und bis zu fünf angebundene
Code-Repositories (ein Repository ist der Code eines Projekts samt seiner Geschichte). Dazu kommen
Regeln, die auf Ihre Arbeit abgestimmt sind, die erste Woche, die wir gemeinsam durchgehen, und 30
Tage Hilfe per E-Mail. Der Preis von $900 ist ein Pilotpreis für die ersten fünf Kunden: Sie nehmen
Ecken und Kanten in Kauf und sagen mir, was kaputtging. Nach fünf Kunden endet er.

## Was kostet das Claude-Abo?

Anthropic verkauft drei Tarife, in denen Claude Code enthalten ist: Pro für $20 im Monat, Max für
$100 und Ultra für $200 ([claude.com/pricing](https://claude.com/pricing), abgerufen am 1. Dezember
2026). Jeder Tarif hat ein Wochenkontingent, also ein Nutzungsvolumen, das einmal pro Woche
zurückgesetzt wird. Stundenangaben dazu veröffentlicht Anthropic nicht. Wie schnell Sie es
erreichen, hängt vom genutzten Modell ab („depends on the model you use“, dieselbe Seite).

Das Abo läuft auf Ihren Namen und ist auf Ihrer Maschine angemeldet. In Anthropics
Nutzungsbedingungen steht: „You also may not make your Account available to anyone else“, auf
Deutsch: Sie dürfen Ihr Konto auch niemand anderem zur Verfügung stellen
([Consumer Terms](https://www.anthropic.com/legal/consumer-terms), Abschnitt 2, abgerufen am 1.
Dezember 2026). Deshalb lasse ich Ihre Arbeit nie über mein Abo laufen. Die übrigen Regeln stehen in
[KI-Agenten selbst betreiben oder beauftragen?](/de/blog/ki-agenten-selbst-betreiben-oder-beauftragen).

## Was kostet die Maschine?

Jeder Rechner, der durchgehend läuft, reicht aus, und Ihr eigener ist der günstigste. Ich nutze
meinen eigenen Computer. Ein gemieteter Server kostet einen festen Monatspreis. Bei Hetzner kostet
ein Cloud-Server mit 4 Kernen und 8 GB Arbeitsspeicher 30,49 € im Monat. Ein dedizierter Server
(ein ganzer physischer Rechner nur für Sie) mit 8 Kernen und 64 GB kostet 99 € im Monat plus 49 €
Einrichtungsgebühr ([Hetzner Cloud](https://www.hetzner.com/cloud/regular-performance) und
[dedizierte Server](https://www.hetzner.com/dedicated-rootserver/matrix-ax/), abgerufen am 1.
Dezember 2026, ohne MwSt.). Ich gebe jedem Agenten bis zu 8 GB Arbeitsspeicher. Wenn mehrere
gleichzeitig arbeiten sollen, würde ich also den größeren mieten.

## Was kostet die Arbeit der Agenten selbst?

Die Einheit, für die sich das Bezahlen lohnt, ist eine übernommene Änderung. Der Agent schlägt eine
Änderung an Ihrem Code als Pull Request vor. Hat ein Pull Request jede Prüfung bestanden und wurde
er in die Hauptfassung des Codes aufgenommen, ist er „gemergt“. Das ist dann eine Funktion, eine
Fehlerbehebung oder eine Aufräumarbeit, die Sie tatsächlich haben.

Vom 6. November bis zum 1. Dezember haben meine Agenten 859 Pull Requests in 14 meiner Repositories
gemergt. Der mittlere verbrauchte $5,59 an Claude, und 9 von 10 verbrauchten weniger als $14,76.
Das sind API-Listenpreise: Claude Code meldet, was dieselbe Arbeit kosten würde, wenn Sie Anthropic
pro verarbeitetem Wort bezahlten. Ich habe ein Abo bezahlt, meine Rechnung war also das Abo. Der
Dollarbetrag ist ein Maßstab, um Arbeit zu vergleichen, und genau dafür nutze ich ihn.

Den Preis bestimmen zwei Dinge: die Größe der Änderung und wie oft der Prüf-Agent sie zurückschickt.
Der Prüf-Agent ist ein zweiter Agent, der nur eine Aufgabe hat: die Arbeit des ersten zu prüfen.

| Wie die Änderung aussah             | Mediankosten |
| ----------------------------------- | ------------ |
| Weniger als 100 geänderte Zeilen    | $2,40        |
| 2.000 Zeilen oder mehr              | $15,10       |
| Prüfung beim ersten Mal bestanden   | $4,19        |
| Drei- oder mehrmals zurückgeschickt | $10,69       |

Das Günstigste, was Sie für Ihre Rechnung tun können, sind also kleine, klare Aufgaben. Meine
teuerste Änderung kostete $65,29: fünf Läufe, zwei Korrekturrunden und über 7.000 neue Zeilen. Eine
Aufgabe dieser Größe sind eigentlich zwei Aufgaben, die sich als eine verkleidet haben.

Arbeit, aus der nichts übernommen wurde, kostete mich in denselben Wochen $385,55, etwa einen
Dollar von achtzehn. Agenten probieren Dinge aus, die nicht klappen, genau wie Menschen. Nur
schneller und ohne zu schmollen.

## Was bekommen Sie mit einem Abo statt einer Rechnung?

Mit einem Abo sehen Sie nie eine Rechnung über $6.970. So viel hätten alle meine Läufe in diesen 26
Tagen zu Listenpreisen gekostet. Sie sehen stattdessen das Wochenkontingent. Ist es aufgebraucht,
warten die Agenten, bis es zurückgesetzt wird. Im November standen meine Agenten am Stück etwa 4,7
Tage still. Meine Engine (das Programm, das den Agenten die Aufgaben zuteilt) hielt bei 90 % des
Wochenkontingents an und wartete auf das Zurücksetzen. Inzwischen habe ich das durch ein Tageslimit
in Dollar ersetzt, das ich selbst festlege.

Das ist der ehrliche Tausch: Das Abo deckelt Ihre Ausgaben, und das Kontingent deckelt Ihr Tempo.

## Was kostet die Zeit eines Menschen?

Das ist der wichtigste Posten, und er steht nicht auf Anthropics Preisseite. Auch Agenten, die
unbeaufsichtigt arbeiten, brauchen jemanden für drei Aufgaben.

### Ihre Fragen beantworten

Von meinen 1.461 Hauptläufen der Agenten hielten 95 an, um mich etwas zu fragen. Von den
erfassten Fragen betrafen 85 Dinge, die nur ich erledigen konnte, etwa ein Passwort eintragen,
das nur ich hatte. Vier waren echte Entscheidungen. Für eine Frage der ersten Art brauchte ich im
Median 9,6 Stunden bis zur Antwort, was Ihnen verrät, dass ich auch noch ein Leben habe. Die
Aufgabe wartet so lange, und die Agenten machen mit anderen weiter.

### Lesen, was übernommen wurde

Jemand muss wissen, was sich im eigenen Produkt geändert hat. Automatische Prüfungen finden
kaputten Code. Sie finden keine Funktion, die tadellos läuft und trotzdem nicht das ist, was Sie
gemeint haben.

### Die Maschine am Laufen halten

In meiner ersten Woche habe ich die Engine rund um die Agenten 89-mal geändert, und 37 dieser
Änderungen waren Fehlerbehebungen. Ich habe das Ding selbst geschrieben, und trotzdem dauerte es
eine Woche, bis es mich nicht mehr jeden Morgen überraschte.

Haben Sie einen Entwickler, dem diese Arbeit Spaß macht, dann ist seine Zeit der Kostenpunkt, und
{product} ist kostenlos. Wenn nicht, kann diese Person ich sein: die Einrichtung, wenn Sie es nach
der ersten Woche selbst betreiben wollen, oder der Managed Service, wenn Sie nie wieder daran
denken möchten. [Sagen Sie mir, was Sie bauen lassen wollen](/de/contact), und ich sage Ihnen,
was passt, auch wenn die Antwort „keins von beiden“ lautet.

## Welche Variante ist für Sie am günstigsten?

Zählen Sie zuerst die Stunden des Menschen, dann alles andere. Selbst der größte Claude-Tarif und
der größere Server von oben kommen zusammen auf etwa $300 im Monat. Die Arbeit der Agenten kostet
einstellige Dollarbeträge pro Änderung. Das Geld fließt in die Stunden fürs Antworten, Lesen und
Reparieren. Am günstigsten ist also die Variante, in der diese Stunden am wenigsten kosten.

Für einen Gründer ohne Entwickler sind das meist die Stunden von jemand anderem. Für ein Team mit
einem gelangweilten Senior-Entwickler, der Server liebt, ist es kostenlos, und ich beneide Sie.

Wie ein Monat mit dem Managed Service tatsächlich aussieht, habe ich
[Woche für Woche](/de/blog/ki-softwareentwicklung-als-managed-service) aufgeschrieben. Die
technische Einrichtung hinter allen Zahlen hier steht in
[Running Claude Code unattended on GitHub issues](/blog/running-claude-code-unattended-on-github-issues)
(auf Englisch).
