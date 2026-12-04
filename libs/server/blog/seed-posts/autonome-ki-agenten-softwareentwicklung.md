---
slug: autonome-ki-agenten-softwareentwicklung
language: de
translationOf: what-ai-agents-ship-unattended
title: "Autonome KI-Agenten in der Softwareentwicklung: was sie allein liefern und wo noch ein Mensch nötig ist"
seoTitle: "Autonome KI-Agenten in der Softwareentwicklung: echte Zahlen"
description: "Autonome KI-Agenten in der Softwareentwicklung: In 26 Tagen endeten 93,5 % meiner Läufe ohne Frage an mich. Was sie allein lieferten, was auf mich wartete."
tldr:
  - Vom 6. November bis 1. Dezember 2026 endeten 1.366 von 1.461 unbeaufsichtigten Claude-Code-Läufen (93,5 %), ohne mich etwas zu fragen.
  - Der Prüf-Agent gab 56,8 % der übernommenen Änderungen beim ersten Versuch frei und schickte den Rest erst zur Korrektur zurück.
  - Ein Mensch ist weiterhin nötig für Zugänge, Geld, Entscheidungen, die sich nicht rückgängig machen lassen, und die Frage, was gebaut wird.
  - Die eine Zahl, die ich Ihnen nicht nennen kann, ist, wie viele Fehler am Prüf-Agenten vorbeigerutscht sind und sich noch verstecken.
topic: Für Gründer
intro: "Ich habe KI-Coding-Agenten 26 Tage lang an meiner Software arbeiten lassen, ohne ihnen zuzusehen. 93,5 % ihrer Läufe haben mich nichts gefragt. Hier steht, was sie allein geliefert haben, wie oft ein zweiter Agent Arbeit zurückgeschickt hat und die kurze Liste der Dinge, die noch auf mich warteten."
coverAlt: "Ein kleiner Roboter schiebt allein einen Wagen mit fertigen Paketen durch eine offene Tür nach draußen, während ein zweiter Roboter höflich neben einer verschlossenen Tür wartet und ein Mensch mit dem Schlüssel herüberkommt."
author: Anton Shubin
authorUrl: https://antonshubin.com/about
publishAt: 2026-12-01T21:00:00Z
newsletter: false
---

Autonome KI-Agenten können in der Softwareentwicklung den größten Teil der Routinearbeit ohne
Aufsicht erledigen: eine Aufgabe lesen, die Änderung schreiben, sie testen, von einem zweiten
Agenten prüfen lassen und übernehmen, sobald die automatischen Tests bestehen. In meiner Einrichtung
endeten vom 6. November bis zum 1. Dezember 2026 1.366 von 1.461 Läufen (93,5 %), ohne mich etwas zu
fragen. Was noch einen Menschen braucht, ist eine kurze Liste: Zugänge und Konten, die nur Sie
haben, Geld, Änderungen, die sich nicht einfach rückgängig machen lassen, und die Wahl, was als
Nächstes gebaut wird.

Die Agenten sind Claude Code, der Programmier-Agent von Anthropic. {product}, das Werkzeug, das ich
dafür gebaut habe, startet sie auf meinen GitHub-Issues. Ein GitHub-Issue ist eine schriftliche
Aufgabe: „Der Export-Button funktioniert bei langen Namen nicht, bitte beheben.“ Jeder Lauf
übernimmt ein Issue und endet entweder mit einer fertigen Änderung oder mit einer Frage an mich.

## Was haben die Agenten ohne mich geliefert?

In diesen 26 Tagen haben sie an 856 Issues gearbeitet, und 754 davon endeten mit Code, der ins
Produkt übernommen wurde. Insgesamt wurden 859 Pull Requests übernommen. Ein Pull Request ist eine
vorgeschlagene Änderung am Code, die geprüft wird, bevor sie hineinkommt.

Einen Teil der Arbeit können Sie selbst nachlesen. 139 dieser übernommenen Änderungen liegen in
[spy4x/seed](https://github.com/spy4x/seed), 99 in
[spy4x/preact-components](https://github.com/spy4x/preact-components) und 64 in
[spy4x/ts-libs](https://github.com/spy4x/ts-libs). Fast der ganze Rest liegt in privaten Projekten
von mir.

Am glattesten lief Arbeit, die klein und klar formuliert war. Korrekturen an meinen eigenen
Werkzeugen liefen fast von allein durch: 134 von 143 solchen Issues wurden ohne eine einzige Frage
übernommen. Issues, die für eine neue Version geplant waren, fragten öfter nach, und trotzdem wurden
193 von 224 ohne Frage übernommen. Größere Arbeit lässt mehr Raum für Unsicherheit, bei Agenten wie
bei Menschen.

## Wie oft hat ein zweiter Agent die Arbeit zurückgeschickt?

Etwa vier von zehn Malen.

Jede Änderung geht an einen eigenen Prüf-Agenten, bevor sie übernommen werden kann. Er liest die
Änderung und antwortet mit „bestanden“ oder „muss korrigiert werden“. Nach den Urteilen gezählt, die
auf dem Issue jeder Änderung stehen, haben von den 859 übernommenen Änderungen 488 (56,8 %) beim
ersten Versuch bestanden. 244 brauchten eine Runde mehr, 87 zwei und 40 drei oder mehr.

Für keine dieser Runden wurde ich gebraucht. Der Agent, der die Änderung geschrieben hatte, hat sie
korrigiert und eine neue Prüfung angefordert. Jede Runde kostet allerdings Zeit und Geld: Eine
Änderung mit zusätzlichen Runden kostete im Median etwa doppelt so viel. Das habe ich in
[What unattended Claude Code costs per merged PR](/blog/claude-code-cost-per-merged-pull-request)
(auf Englisch) gemessen.

## Was ist nach der Übernahme kaputtgegangen?

Weniger als befürchtet, und mehr als null.

Ein Revert heißt, eine übernommene Änderung wieder rückgängig zu machen, weil sie etwas kaputt
gemacht hat. Ein Repository ist der Code eines Projekts samt seiner Geschichte. In allen meinen
Repositories zusammen gab es im ganzen Zeitraum 1 Revert, und der betraf keine Änderung der
Agenten.

Häufiger ist ein anderes Problem: Tests, die auf der Hauptfassung des Codes fehlschlagen. Die
Hauptfassung („Main“) ist die Version, auf der alle aufbauen. Schlagen ihre Tests fehl, wird jede
nächste Änderung gegen eine kaputte Grundlage geprüft. Das ist 38-mal nach einer Übernahme passiert.
Mein schlimmster Fehler war, Änderungen weiter übernehmen zu lassen, während die Tests auf Main
fehlschlugen. Bei 54 übernommenen Änderungen meiner Agenten schlugen danach die Tests auf Main fehl,
bei 21 davon allein am 13. November. Seit dem 18. November hält eine Regel jede Übernahme an, bis
Main wieder grün ist.

Was ich Ihnen nicht sagen kann: wie viele Fehler am Prüf-Agenten vorbeigerutscht sind und noch
niemandem aufgefallen sind. Ich zeichne nur Reverts und fehlschlagende Tests auf. Ein Fehler, der
sich gut versteckt, versteckt sich auch vor meinen Zahlen.

## Was braucht noch einen Menschen?

95 der 1.461 Läufe (6,5 %) haben mich etwas gefragt. Die Agenten folgen schriftlichen Regeln, wann
sie anhalten und fragen:

- **Etwas, das nur der Inhaber tun kann.** Ein fehlendes Passwort oder eine fehlende Einstellung,
  ein Konto bei einem anderen Dienst, eine Zahlung. Davon habe ich 85 aufgezeichnet.
- **Eine Entscheidung, die sich nicht rückgängig machen lässt.** Zum Beispiel echte Kundendaten zu
  ändern, die die Aufgabe nicht genannt hat. Davon habe ich 4 aufgezeichnet. Alles Kleinere
  entscheidet der Agent selbst und schreibt auf, warum.
- **Text, der Befehle zu geben versucht.** Einmal fand ein Agent in seiner Eingabe Text, der sich
  wie Anweisungen an ihn las, und hielt an, um ihn mir zu zeigen, statt ihm zu folgen. Das hat mir
  gefallen.

Dann gibt es den Teil, nach dem kein Lauf fragt, weil er vor jedem Lauf passiert: die Entscheidung,
was gebaut wird. Agenten schreiben viele meiner Issues, aber nur unter meinem Konto, und welche
Funktionen gebaut werden, entscheide ich.

Der langsamste Teil des Systems bin ich. Von den Anfragen der Art „nur der Inhaber kann das“, die
ich beantwortet habe, wartete die Hälfte 9,6 Stunden oder länger. 64 davon sind noch offen.

## Lassen andere ihre Agenten auch allein übernehmen?

Manche Teams tun das, mit Leitplanken. Intercom schrieb, dass über 19 % ihrer Pull Requests
automatisch freigegeben werden, ohne dass ein Mensch prüft („are auto-approved with no human
reviewer in the loop“). Ihre Prüfschranke lehnt Änderungen ab, die zu groß, zu komplex oder zu
breit angelegt sind („too big, too complex, or too broad in scope“,
[Intercom](https://www.intercom.com/blog/ai-is-approving-our-pull-requests-heres-how-we-made-it-safe),
abgerufen am 1. Dezember 2026). GitHub ist vorsichtiger: Sein eigener KI-Prüfer gibt standardmäßig
keine Pull Requests frei („will not approve pull requests“,
[GitHub changelog](https://github.blog/changelog/2026-09-01-copilot-code-review-can-now-approve-pull-requests),
abgerufen am 1. Dezember 2026).

Meine Einrichtung geht weiter als beide: Die Agenten übernehmen selbst, wenn Prüf-Agent und Tests
sich einig sind. Das funktioniert für meine Projekte, weil ich entscheide, welche Arbeit erledigt
wird, und eine Änderung nur hineinkommt, wenn Prüf-Agent und Tests beide Ja sagen.

## Was sollten Sie zuerst abgeben?

Arbeit, die klein ist, klar formuliert und leicht rückgängig zu machen. Interne Werkzeuge,
Admin-Seiten, Tests, Aufräumarbeiten. Zahlungen, echte Kundendaten und alles mit Passwörtern heben
Sie sich für später auf, oder für einen Menschen.

Wenn Sie Hilfe bei der Auswahl dieser ersten Aufgaben für Ihr eigenes Produkt möchten,
[schreiben Sie mir](/de/contact). Oder fangen Sie mit zehn eigenen kleinen Issues an und zählen Sie
die Fragen. Steigen die Fragen, waren die Issues unklar, und das lässt sich fast immer auf Ihrer
Seite der Tastatur beheben.
