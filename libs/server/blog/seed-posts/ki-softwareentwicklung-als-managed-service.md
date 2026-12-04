---
slug: ki-softwareentwicklung-als-managed-service
language: de
translationOf: managed-ai-development-week-by-week
title: "KI-Softwareentwicklung als Managed Service: so läuft es Woche für Woche"
seoTitle: "KI-Softwareentwicklung als Managed Service, Woche für Woche"
description: "Bei KI-Softwareentwicklung als Managed Service arbeiten KI-Agenten Ihre Aufgaben auf Ihrer Maschine ab. Ein Mensch betreut sie und berichtet wöchentlich."
tldr:
  - "Als Managed Service arbeiten KI-Agenten jeden Tag Ihre Aufgabenliste auf Ihrer eigenen Maschine ab, und ein Mensch hält sie für Sie am Laufen."
  - "Jede Woche beantwortet dieser Mensch, was die Agenten fragen, liest alles, was übernommen wurde, und sagt Ihnen in einfachen Worten, was sich geändert hat."
  - "Sie schreiben weiterhin die Aufgaben, legen die Reihenfolge fest und treffen die Entscheidungen, die nur Sie treffen können: vier in meinem eigenen ersten Monat."
  - "Meine ersten vier Wochen führten vom Reparieren der Engine zu einem ruhigen Takt, mit einem Stillstand und einem Schreck auf dem Weg."
topic: Für Gründer
intro: "Bei KI-Softwareentwicklung als Managed Service arbeiten KI-Agenten Ihre Aufgabenliste auf Ihrer Maschine ab, und ein Mensch betreibt sie für Sie, beantwortet ihre Fragen und berichtet jede Woche. So sehen diese Wochen aus, mit meinem eigenen ersten Monat als Beispiel."
coverAlt: "In einem Gewächshaus pflegen kleine Roboter vier Hochbeete, deren Pflanzen von links nach rechts immer höher wachsen, ein Roboter macht ein Nickerchen in einer Hängematte über dem dritten Beet, und ein Mensch mit Klemmbrett geht die Reihen entlang."
author: Anton Shubin
authorUrl: https://antonshubin.com/about
publishAt: 2026-12-01T14:00:00Z
newsletter: false
---

KI-Softwareentwicklung als Managed Service funktioniert so: KI-Agenten arbeiten jeden Tag Ihre
Aufgabenliste auf Ihrer eigenen Maschine ab, und ein Mensch betreibt sie für Sie. Dieser Mensch hält
die Maschine am Laufen, beantwortet, was die Agenten fragen, liest jede Woche alles, was übernommen
wurde, und sagt Ihnen in einfachen Worten, was sich geändert hat. In meinem Angebot bin dieser
Mensch ich, ab $2.000 im Monat, monatlich kündbar. Unten steht, wie die Wochen aussehen, erzählt
anhand meines eigenen ersten Monats mit genau dieser Einrichtung.

## Was läuft, während niemand zuschaut?

Das Werkzeug heißt {product}. Es nimmt die nächste Aufgabe von Ihrer Liste, gibt sie an Claude Code
(den Programmier-Agenten von Anthropic) und lässt einen zweiten Agenten, den Prüf-Agenten, die
Arbeit kontrollieren. Die Änderung wird erst übernommen, also in die Hauptfassung Ihres Codes
aufgenommen, wenn der Prüf-Agent sie freigegeben hat und die automatischen Tests grün sind. Dann
nimmt es die nächste Aufgabe.

Ihre Aufgaben liegen als GitHub-Issues vor: eine kurze Notiz pro Wunsch, an dem Ort, an dem Ihr
Code ohnehin liegt. Labels, also Schlagwörter auf den Issues, legen die Reihenfolge fest. Eine
Aufgabe, die die Agenten ohne Sie nicht abschließen können, kommt zuerst zu mir. Zu Ihnen kommt sie
nur, wenn es eine Entscheidung ist, die nur Sie treffen können.

Alles läuft auf Ihrer Maschine, mit Ihrem eigenen Claude-Abo. In Anthropics Bedingungen steht: „You
also may not make your Account available to anyone else“, auf Deutsch: Sie dürfen Ihr Konto auch
niemand anderem zur Verfügung stellen
([Consumer Terms](https://www.anthropic.com/legal/consumer-terms), Abschnitt 2, abgerufen am 1.
Dezember 2026). Deshalb lasse ich Ihre Arbeit nie über mein Abo laufen. Die übrigen Regeln stehen in
[KI-Agenten selbst betreiben oder beauftragen?](/de/blog/ki-agenten-selbst-betreiben-oder-beauftragen).

## Woche eins: Passt es zu Ihrer Umgebung?

Meine erste Woche hatte nur drei Tage, weil ich an einem Freitag, dem 6. November, angefangen habe.
In diesen Tagen haben 204 Hauptläufe der Agenten 79 Änderungen übernommen. Meine eigene Arbeit floss
größtenteils in die Engine, also das Programm, das den Agenten Aufgaben zuteilt und ihre Arbeit
prüft. Bis zum 12. November hatte ich sie 89-mal geändert, und 37 dieser Änderungen waren
Fehlerbehebungen. Die Warteschlange startete dieselbe Aufgabe zweimal. Eine grüne Änderung wartete
auf eine Nachricht von GitHub, die nie kam.

Ihre erste Woche verläuft anders als meine, weil die Engine diese Korrekturen jetzt hat. Sie bringt
eigene Überraschungen: einen Test, der ein Passwort braucht, das niemand aufgeschrieben hat, ein
Repository (der Code eines Projekts samt seiner Geschichte) mit eigenwilligen Regeln, eine Aufgabe,
geschrieben für einen Menschen, der den Zusammenhang kennt. Im Managed Service installiere ich
{product} auf Ihrer Maschine, verbringe diese Woche damit, solche Dinge zu finden und zu beheben,
und wir lesen gemeinsam, was übernommen wurde.

## Woche zwei: Tempo und der erste Schreck

Meine zweite Woche war die vollste: 520 Hauptläufe und 344 übernommene Änderungen. Zu
API-Listenpreisen hätte die Arbeit dieser Woche $2.811 gekostet. Ich habe ein Claude-Abo bezahlt.
Die Zahl sagt also, was dieselbe Arbeit bei Abrechnung pro Wort kosten würde, und meine echte
Rechnung war das Abo.

In dieser Woche habe ich auch gelernt, was „Main ist rot“ bei hohem Tempo heißt. Jedes Repository
hat eine Hauptfassung seines Codes, „Main“ genannt, und nach jeder Änderung laufen Tests darauf.
„Rot“ heißt, sie schlagen fehl. Meine Agenten haben nur Änderungen übernommen, deren eigene Tests
bestanden waren. Aber nichts hielt sie davon ab, weiter zu übernehmen, während Main rot war. Allein
am 13. November ließen 21 Merges (übernommene Änderungen) meiner Agenten Main rot zurück. Seit dem
18. November wartet jeder Merge, solange Main rot ist. Das greift, sobald die Tests auf Main
fehlschlagen.

Genau das bedeutet „liest jede Woche, was übernommen wurde“ in der Praxis. Es ist weniger „das
Ergebnis bewundern“ und mehr „das Muster erkennen, bevor es Sie ein Wochenende kostet“.

## Woche drei: die Pause beim Kontingent

Die dritte Woche brachte 304 übernommene Änderungen, und dann wurde die Engine still. Ein
Claude-Abo hat ein Wochenkontingent, also ein Nutzungsvolumen, das einmal pro Woche zurückgesetzt
wird. Am 20. November erreichte meine Engine 90 % davon und pausierte für etwa 4,7 Tage,
so wie ich es eingebaut hatte. Danach ließ ein Tageslimit von null Dollar sie bis zum 27. November
stillstehen.

Kaputt war nichts, und genau deshalb hat es niemand bemerkt. Ein Managed Service besteht
größtenteils daraus: jemand, dessen Job es ist, die Stille zu bemerken.

## Woche vier: ruhig

Die vierte Woche brachte 99 übernommene Änderungen, wobei die Engine erst ab dem 27. November lief.
Am 28. November habe ich den Halt bei einem Prozentsatz durch ein Tageslimit in Dollar pro
Projektgruppe ersetzt. Die Engine hält jetzt bei einem Betrag an, den ich festgelegt habe. Nach den
ersten drei Wochen war Langeweile das Ziel, und die vierte Woche war langweilig: Aufgaben rein,
geprüfte Änderungen raus.

## Was steht im Wochenbericht?

So hätte der Bericht für meine Woche ab dem 16. November ausgesehen, geschrieben für einen Gründer
statt für einen Entwickler. Ich habe ihn nie verschickt, weil ich sein einziger Leser war, aber
diese Form bekommen Sie:

> Diese Woche haben die Agenten 304 Änderungen übernommen. Die meisten betrafen die Registrierung
> und die Einstellungsseiten, um die Sie gebeten hatten. Zwei Aufgaben warten auf Sie: ein
> Testschlüssel eines Zahlungsanbieters und die Wahl zwischen zwei Layouts für die Preisseite (ich
> empfehle das erste, die Gründe stehen in der Notiz). Ab Freitag standen die Agenten still, weil
> sich die Engine kurz vor dem Wochenkontingent des Abos selbst angehalten hat. Nach dem
> Zurücksetzen laufen sie wieder. Nächste Woche möchte ich die Aufgabe zum Reporting aufteilen, die
> dreimal zur Korrektur zurückging.

Registrierung, Preisseite, Zahlungsschlüssel und Reporting-Aufgabe sind Beispiele, um die Form zu
zeigen. Meine eigene Woche verteilte sich auf meine eigenen Projekte. Die Zahl und der stille
Freitag sind echt. Und das hier auch: In meinem ganzen ersten Monat wurde in all meinen Repositories
genau eine Änderung rückgängig gemacht, und sie stammte nicht von den Agenten.

Wenn Sie solche Wochen wollen, ohne selbst derjenige zu sein, der sie betreibt,
[erzählen Sie mir, was Sie bauen](/de/contact). Wenn es so klein ist, dass Sie es besser selbst
betreiben, sage ich Ihnen auch das.

## Was machen Sie selbst noch?

Drei Dinge, und für keines davon brauchen Sie einen Entwickler.

Sie schreiben Aufgaben als GitHub-Issues, in einfachen Worten: was Sie wollen und woran Sie
erkennen, dass es funktioniert. Eine klare Aufgabe ist günstiger. In meinem Monat kostete eine
Änderung, die der Prüf-Agent auch nur einmal zurückschickte, im Median etwa doppelt so viel ($8,00
gegenüber $4,19).

Sie legen die Reihenfolge fest. Ein Label oder ein Meilenstein (eine Gruppe von Aufgaben mit
Datum) sagt, was zuerst kommt, und die Engine hält sich im Code daran.

Sie treffen die Entscheidungen, die nur ein Inhaber treffen kann. In meinem ersten Monat gab es in
1.461 Hauptläufen der Agenten vier echte Entscheidungen. Drei davon habe ich innerhalb von sechs
Stunden beantwortet, eine ist noch offen. Das sagt etwas über mich aus, nicht über das System.

## Wird es jede Woche besser?

Bei mir meistens. Ich messe jede Woche, wie viele Aufgaben pro $100 Agentenarbeit zu Listenpreisen
übernommen wurden. Der Wert stieg von 10,1 in meinen ersten drei Tagen auf 12,7 in meiner dritten
Woche und sank in der vierten leicht auf 12,6. Eine tägliche Rückschau, ein weiterer Agentenlauf,
liest die Läufe des Tages. Sie schreibt auf, was Zeit verschwendet hat (Warten auf Tests,
abgelehnte Prüfungen, unklare Aufgaben), und legt für das Schlimmste davon eine Korrektur an. Wie
viel vom Anstieg auf sie zurückgeht, kann ich nicht belegen, da sie vom ersten Tag an lief. Ohne sie
würde ich die Agenten trotzdem nicht laufen lassen.

Bei Ihnen kann es schneller oder langsamer gehen. Ihr Code, Ihre Aufgaben und Ihre Tests sind nicht
meine. Ich verspreche deshalb die Arbeit und die Berichte, nie eine Zahl. Die Kostenseite von alldem
steht in
[Was kostet Softwareentwicklung mit KI-Agenten?](/de/blog/was-kostet-softwareentwicklung-mit-ki-agenten),
die technische Einrichtung dahinter in
[Running Claude Code unattended on GitHub issues](/blog/running-claude-code-unattended-on-github-issues)
(auf Englisch).
