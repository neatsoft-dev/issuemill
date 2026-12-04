---
slug: ki-agenten-selbst-betreiben-oder-beauftragen
language: de
translationOf: run-ai-coding-agents-yourself-or-hire-someone
title: "KI-Agenten für die Softwareentwicklung: selbst betreiben oder beauftragen?"
seoTitle: "KI-Agenten selbst betreiben oder beauftragen?"
description: "Betreiben Sie KI-Agenten selbst, wenn bei Ihnen jemand gern eine Maschine betreut, sonst beauftragen Sie jemanden. Ihr Claude-Konto bleibt Ihres."
tldr:
  - Betreiben Sie KI-Coding-Agenten selbst, wenn jemand bei Ihnen gern eine Maschine am Laufen hält und einen holprigen ersten Monat verkraftet.
  - Beauftragen Sie jemanden, wenn das niemand tut oder wenn die Stunden dieser Person mehr kosten als die Gebühr.
  - "So oder so laufen die Agenten auf Ihrer Maschine mit Ihrem eigenen Claude-Abo: Anthropics Bedingungen binden ein Konto an die Person, der es gehört."
  - "Mein erster Monat: 37 Korrekturen an der Engine in Woche eins, 4,7 Tage Stillstand am Wochenkontingent und eine neue Regel, nachdem 21 übernommene Änderungen an einem Tag die Tests scheitern ließen."
topic: Für Gründer
intro: "Betreiben Sie KI-Coding-Agenten selbst, wenn bei Ihnen jemand gern eine Maschine betreut und einen holprigen Monat in Kauf nimmt. Beauftragen Sie jemanden, wenn das niemand tut. Hier ist ein fairer Vergleich, was mich mein eigener erster Monat gekostet hat und warum Ihr Claude-Abo in jedem Fall Ihres bleibt."
coverAlt: "Zwei gleiche Werkstätten mit je einem kleinen Roboter an der Werkbank: Links liegt ein Mensch unter der Bank und repariert mit einem Schraubenschlüssel ein tropfendes Rohr, rechts liest ein Mensch im Sessel, während ein Helfer-Roboter mit Werkzeugkasten dasselbe Leck repariert."
author: Anton Shubin
authorUrl: https://antonshubin.com/about
publishAt: 2026-12-01T13:00:00Z
newsletter: false
---

Betreiben Sie KI-Coding-Agenten selbst, wenn bei Ihnen jemand (Sie selbst oder ein Entwickler) gern
eine Maschine am Laufen hält und einen holprigen ersten Monat verkraftet. Beauftragen Sie jemanden,
wenn das niemand tut oder wenn die Stunden dieser Person mehr kosten als die Gebühr. Die Software
ist in beiden Fällen dieselbe: {product} ist kostenlos, und die Agenten laufen auf Ihrer Maschine
mit Ihrem eigenen Claude-Abo, weil Anthropics Bedingungen ein Abo an die Person binden, der es
gehört.

Ich baue {product} und verkaufe Hilfe dazu. Lesen Sie das hier also mit diesem Wissen im Hinterkopf.
Ich fange mit den Argumenten fürs Selbermachen an, denn es sind gute Argumente.

## Warum sollten Sie die Agenten selbst betreiben?

Es kostet nichts außer Ihrer Zeit. {product} ist kostenlos unter der Lizenz AGPL-3.0, mit jeder
Funktion. Nichts ist für einen Bezahltarif zurückgehalten, und Sie können es selbst betreiben,
sobald der Quellcode offen ist. Ihre Rechnung besteht aus Ihrem Claude-Abo und einer Maschine. Was
das zusammen kostet, steht in
[Was kostet Softwareentwicklung mit KI-Agenten?](/de/blog/was-kostet-softwareentwicklung-mit-ki-agenten).

Niemand steht zwischen Ihnen und Ihrem Code. Die Agenten arbeiten auf Ihrer Maschine, in Ihrem
GitHub, mit Ihrem Konto. Sie sehen jede Aufgabe, die sie übernehmen, und jede Änderung, die sie
machen, in dem Moment, in dem sie sie machen.

Sie lernen das Handwerk. KI-Agenten gehören ab jetzt dazu, wenn Software gebaut wird, und ein Team,
das sie einen Monat lang betrieben hat, weiß, was es von ihnen verlangen kann. Das können Sie bei
mir nicht in einem Wochenbericht kaufen.

Wenn Sie einen Entwickler haben, der diese Liste liest und dabei leuchtende Augen bekommt, hören Sie
hier auf und lassen Sie ihn machen.

## Was hat es gekostet, das selbst zu betreiben?

Ich habe die Engine selbst geschrieben, also das Programm, das meinen Agenten Aufgaben zuteilt und
ihre Arbeit prüft. Ich hatte damit jeden Vorteil. Der erste Monat war trotzdem holprig.

### Eine Woche voller Korrekturen

In der ersten Woche habe ich die Engine rund um die Agenten 89-mal geändert, und 37 dieser
Änderungen waren Fehlerbehebungen. Die Warteschlange startete dieselbe Aufgabe zweimal. Eine
erledigte Aufgabe blieb gesperrt, als hielte ein Agent sie noch fest. Eine Änderung, die jede
Prüfung bestanden hatte, wurde nicht übernommen, weil eine Nachricht von GitHub nie ankam. Nichts
davon hatte damit zu tun, ob die KI klug oder dumm ist. Das ist Klempnerarbeit, und Klempnerarbeit
braucht jemanden, der Klempnerarbeit mag.

### Viereinhalb Tage Stillstand

Ein Claude-Abo hat ein Wochenkontingent, also ein Nutzungsvolumen, das einmal pro Woche
zurückgesetzt wird. Meine Engine war so eingestellt, dass sie bei 90 % davon anhält. Am 20. November
tat sie das, und die Agenten standen etwa 4,7 Tage still, bis das Kontingent zurückgesetzt war.
Danach ließ ein tägliches Ausgabenlimit von null Dollar sie bis zum 27. November stillstehen.
Kaputt war nichts.
Die Engine wartete nur, sehr höflich, darauf, dass ich es bemerke.

### 54 Änderungen, nach denen die Tests fehlschlugen

Jedes meiner Repositories (der Code eines Projekts samt seiner Geschichte) hat eine Hauptfassung des
Codes, „Main“ genannt. Nach jeder Änderung laufen automatische Tests darauf. Wenn diese Tests
fehlschlagen, sagen Entwickler, Main sei „rot“. Meine Agenten haben eine Änderung erst übernommen
(Entwickler sagen „gemergt“), wenn deren eigene Tests bestanden waren. Aber nichts hielt den
nächsten Merge auf, während Main rot war. 54 Änderungen meiner Agenten wurden übernommen und
ließen Main rot zurück, 21 davon allein am 13. November. Seit dem 18. November
hält eine Regel jeden Merge an, solange Main rot ist. Auf eine schlechte Änderung stapeln sich also
keine zwanzig weiteren mehr. Ein paar rutschen trotzdem durch: Die Regel sieht erst, dass Main rot
ist, wenn dessen Tests fertig sind, und ein Merge kann landen, während sie noch laufen.

Das ist das ehrliche Bild vom Selbermachen: Das Werkzeug funktioniert, und der erste Monat zeigt
Ihnen, wo sich Ihre Umgebung von meiner unterscheidet.

## Was ändert sich, wenn Sie jemanden beauftragen?

Es ändert sich, wer diesen Monat durchsteht, sonst nichts. Ihre Maschine, Ihr Code, Ihr GitHub und
Ihr Claude-Abo bleiben Ihre. Wenn Sie aufhören, mich zu bezahlen, bleibt die Installation auf Ihrer
Maschine, und {product} bleibt kostenlos.

Ich biete zwei Stufen an:

- Einrichtung auf Ihren Servern, $1.500 einmalig. Ich installiere es auf Ihrer Maschine mit Ihrem
  Claude-Abo und binde bis zu fünf Repositories an. Ich stimme die Regeln auf Ihre Arbeit ab, gehe
  die Ergebnisse der ersten Woche mit Ihnen durch und beantworte 30 Tage lang Ihre E-Mails. Die
  ersten fünf Kunden zahlen $900: Sie nehmen Ecken und Kanten in Kauf und sagen mir, was kaputtging.
  Nach fünf Kunden endet dieser Preis.
- Managed Service, ab $2.000 im Monat. Ich betreibe es für Sie: Ich halte es am Laufen, beantworte,
  was die Agenten fragen, lese jede Woche, was übernommen wurde, und berichte Ihnen in einfachen
  Worten. Monatlich kündbar.

Außerdem gibt es ein Angebot für Teams ab $6.000, für Firmen mit eigenen Entwicklern, die Regeln,
Prüfung und Schulung für ihren KI-Workflow wollen. Es beginnt mit einem kostenlosen Gespräch.

Wenn Sie eher zum Beauftragen neigen, [erzählen Sie mir, was Sie bauen](/de/contact). Lieber rate
ich Ihnen zum Selbermachen, als Ihnen einen Monat zu verkaufen, den Sie nicht brauchen.

## Warum bleibt Ihr Claude-Abo Ihres?

Weil die Bedingungen es so sagen, und weil es für Sie sicherer ist.

Anthropics Consumer Terms gelten für die Tarife Pro, Max und Ultra. Dort steht: „You also may not
make your Account available to anyone else“, auf Deutsch: Sie dürfen Ihr Konto auch niemand anderem
zur Verfügung stellen ([Consumer Terms](https://www.anthropic.com/legal/consumer-terms), Abschnitt
2, abgerufen am 1. Dezember 2026). Die Rechtsseite von Claude Code ergänzt zwei Punkte. Produkte,
die darauf aufbauen, dürfen Anfragen nicht im Namen ihrer Nutzer über ein Abo leiten („on behalf of
their users“). Und Kunden dürfen die Nutzung von Claude weder bezahlen noch weiterverkaufen oder
vermitteln („Customers may not pay for, resell, or intermediate Claude usage“,
[legal and compliance](https://code.claude.com/docs/en/legal-and-compliance), abgerufen am 1.
Dezember 2026).

So lese ich das: Ihr Abo ist auf Ihrer Maschine angemeldet, für Ihre Arbeit. Ich lasse Ihre
Aufgaben nie über mein Abo laufen, und ich melde Ihres nie auf einem meiner Server an. Eine
Cloud-Version von {product}, für die Sie sich anmelden könnten, gibt es auch nicht. Ich bin nicht
Ihr Anwalt, und Anthropic kann ohne Vorankündigung durchgreifen („without prior notice“, dieselbe
Seite). Lesen Sie die beiden Seiten also selbst, bevor Sie ein Geschäft darauf planen.

## Im direkten Vergleich

|                                      | Selbst | Einrichtung                                          | Managed Service                                             |
| ------------------------------------ | ------ | ---------------------------------------------------- | ----------------------------------------------------------- |
| Was Sie mir zahlen                   | Nichts | $1.500 einmalig, oder $900 als einer der ersten fünf | Ab $2.000 im Monat                                          |
| Wer repariert, wenn etwas kaputtgeht | Sie    | 30 Tage lang ich, dann Sie                           | Ich                                                         |
| Wer den Agenten antwortet            | Sie    | Sie                                                  | Ich, und Sie bei Entscheidungen, die nur Sie treffen können |
| Wer liest, was übernommen wurde      | Sie    | In Woche eins wir beide, dann Sie                    | Ich, mit einem verständlichen Bericht an Sie                |
| Ihr Claude-Abo und Ihre Maschine     | Ihre   | Ihre                                                 | Ihre                                                        |

## Wann ist Selbermachen die bessere Wahl?

Wenn Sie einen Entwickler haben, dem die Klempnerarbeit oben Spaß machen würde. Wenn Ihre Arbeit so
klein ist, dass ein Stillstand wegen des Wochenkontingents Sie nichts kostet. Wenn es Ihnen auch
darum geht zu lernen, wie Agenten arbeiten. In allen drei Fällen: Sparen Sie das Geld.

Beauftragen Sie jemanden, wenn die Person, die es betreiben würde, Sie selbst sind: ein Gründer,
dessen Stunde bei Kunden mehr wert ist als beim Nachlesen, warum ein Merge angehalten wurde. Oder
wenn Sie es ein Wochenende lang probiert haben und die Agenten jetzt sehr fleißig an etwas
arbeiten, worum Sie nie gebeten haben.

Wie ein Monat mit dem Managed Service Woche für Woche abläuft, steht in
[KI-Softwareentwicklung als Managed Service](/de/blog/ki-softwareentwicklung-als-managed-service).
Wenn Sie den anderen Weg gehen und die technische Einrichtung wollen, fangen Sie mit
[Running Claude Code unattended on GitHub issues](/blog/running-claude-code-unattended-on-github-issues)
an (auf Englisch).
