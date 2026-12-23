---
slug: ki-agenten-auf-eigenem-server-einrichten
language: de
translationOf: ai-coding-agents-on-your-servers-day-by-day
title: "KI-Agenten auf eigenen Servern einrichten, Tag für Tag"
seoTitle: "KI-Agenten auf eigenem Server einrichten: Tag für Tag"
description: "KI-Agenten auf eigenem Server einrichten dauert etwa fünf Tage: eine Maschine, Ihre Claude-Konten, bis zu fünf Repositories, Limits, ein Prüf-Agent."
tldr:
  - "Die Einrichtung dauert etwa fünf Tage mit einfachen Schritten: eine Maschine, Ihre eigenen Claude-Konten, bis zu fünf Repositories, Labels, Limits ab $0 und ein Prüf-Agent."
  - Jeder Lauf bekommt eine Frist von 3 Stunden und höchstens 8 GB Arbeitsspeicher. In 1.461 meiner Läufe an Aufgaben musste die Frist genau einen stoppen.
  - "Ihr Claude-Login bleibt auf Ihrer Maschine und gehört Ihnen, weil Anthropics Bedingungen das Teilen eines Kontos verbieten."
  - Die erste Woche lesen wir gemeinsam, weil meine eigene erste Woche hauptsächlich aus Korrekturen bestand.
topic: Für Gründer
intro: "Das Einrichten von KI-Coding-Agenten auf eigenen Servern dauert etwa fünf Tage mit einfachen Schritten: eine Maschine, Ihre Claude-Konten, Ihre Repositories, Limits und ein Prüf-Agent. Danach lesen wir die erste Woche echter Arbeit gemeinsam. Hier ist jeder Tag, mit den Zahlen von meiner eigenen Maschine."
coverAlt: "Ein kleiner Roboter trägt einen Umzugskarton in einen offenen Serverschrank, als würde er in eine neue Wohnung ziehen, während ein Mensch die Schranktür aufhält und oben eine Topfpflanze steht."
author: Anton Shubin
authorUrl: https://antonshubin.com/about
publishAt: 2026-12-01T20:00:00Z
newsletter: false
---

Um KI-Coding-Agenten auf eigenen Servern Ihrer Firma einzurichten, brauchen Sie eine Linux-Maschine
unter Ihrer Kontrolle, Ihre eigenen Claude-Abos, die darauf angemeldet sind, und die Repositories,
die die Agenten anfassen dürfen. Ein Repository ist der Code eines Projekts samt seiner Geschichte.
Dazu kommen Regeln, welche GitHub-Issues die Agenten übernehmen (ein Issue ist eine kurze
Aufgabennotiz auf GitHub, wo Ihr Code liegt), ein Ausgabenlimit, das bei null beginnt, und ein
zweiter Agent, der jede Änderung prüft, bevor sie übernommen wird. Sorgfältig gemacht dauert das
etwa fünf Tage, und danach lesen wir die erste Woche echter Arbeit gemeinsam. Unten steht, wie ich
das plane, wenn ich {product} für einen Kunden einrichte, Tag für Tag.

{product} setze ich für meine eigene Arbeit ein: Es startet Claude Code, den Programmier-Agenten von
Anthropic, auf meinen GitHub-Issues, während ich etwas anderes mache. Vom 6. November bis zum 1.
Dezember 2026 hat es 1.654 Läufe gestartet, und 859 seiner Pull Requests wurden übernommen. Ein Pull
Request ist eine vorgeschlagene Änderung am Code, die geprüft wird, bevor sie Teil des Produkts
wird.

## Was brauchen Sie vor Tag eins?

Kein technisches Wissen. Drei Dinge:

- **Eine Maschine.** Linux, gemietet oder unter dem Schreibtisch. Ein einzelner Agentenlauf kann die
  vollen 8 GB Arbeitsspeicher nutzen, die ich ihm erlaube. Mein Systemprotokoll enthält
  Speicherwerte für 1.661 Agentenprozesse, Planungsläufe eingeschlossen, und 245 davon nutzten die
  vollen 8 GB. Ein kleiner Cloud-Server mit 8 GB reicht also für jeweils einen Lauf und kaum mehr.
  Ein ganzer physischer Server für Sie allein ist die bequeme Wahl: Hetzners AX42 hat 64 GB für 99 €
  im Monat plus 49 € einmalig ([Hetzner](https://www.hetzner.com/dedicated-rootserver/matrix-ax/),
  abgerufen am 1. Dezember 2026).
- **Claude-Abos auf den Namen Ihrer Firma.** Max kostet $100 im Monat, Ultra $200
  ([claude.com/pricing](https://claude.com/pricing), abgerufen am 1. Dezember 2026). Welches Sie
  brauchen, hängt davon ab, wie viel Sie laufen lassen. Wir fangen also klein an und beobachten den
  Verbrauch.
- **Eine Liste von Repositories**, bis zu fünf.

## Tag 1: die Maschine, und wem gehört der Claude-Login?

Ich installiere {product} und Claude Code auf Ihrer Maschine. Dann melden Sie sich selbst bei
Claude an, auf dieser Maschine. Ich bekomme nie eine Kopie Ihrer Zugangsdaten, und Ihr Login wird
nie auf meinen Servern benutzt.

Dieser Teil ist Anthropics Regel, keine Laune von mir. In Anthropics Consumer Terms steht: „You
also may not make your Account available to anyone else“, auf Deutsch: Sie dürfen Ihr Konto auch
niemand anderem zur Verfügung stellen
([Consumer Terms](https://www.anthropic.com/legal/consumer-terms), Abschnitt 2, abgerufen am 1.
Dezember 2026). Die eigenen Regeln von Claude Code verbieten, Anfragen im Namen der eigenen Nutzer
über ein Abo zu leiten („on behalf of their users“,
[legal and compliance](https://code.claude.com/docs/en/legal-and-compliance), abgerufen am 1.
Dezember 2026). Ihr Abo erledigt also Ihre Arbeit auf Ihrer Maschine, und ich übernehme die
Installation.

Dann bekommt jeder Lauf einen Zaun. Unter Linux ist systemd der Teil des Systems, der Programme
startet und jedem davon Grenzen setzen kann. Jeder Agentenlauf startet in seinem eigenen Zaun:

- Er stoppt nach 3 Stunden, egal was er gerade tut.
- Er darf höchstens 8 GB Arbeitsspeicher nutzen.
- Er darf höchstens 4.000 Prozesse starten (ein Prozess ist ein laufendes Programm).

In 1.461 Läufen, die an einem Issue gearbeitet haben, musste die 3-Stunden-Frist genau einen
stoppen. Dieser Lauf war nicht eingefroren. Er war beschäftigt: Ein Agent hat an einem einzigen
Issue 745 einzelne Schritte gemacht, etwa einen Befehl ausführen oder eine Datei lesen, und nie
entschieden, dass er fertig ist. Kein Lauf erreichte die Prozessgrenze, und keiner wurde wegen des
Arbeitsspeichers beendet. Ein Zaun, den niemand berührt, verdient sich seinen Platz trotzdem, in der
einen Nacht, in der er gebraucht wird.

## Tag 2: Welche Issues dürfen die Agenten übernehmen?

Ein GitHub-Issue ist eine Notiz, die sagt, was sich ändern soll. Die Agenten übernehmen Issues,
also entscheiden die Issues, woran sie arbeiten.

Labels sind Schlagwörter auf einem Issue, und {product} liest sie. `p1-critical` kommt zuerst, dann
der Milestone, der als Erstes fällig ist (eine Gruppe von Issues mit Termin), danach `p1-tooling`.
`manual` hält ein Issue von den Agenten fern, bis ein Mensch das Label entfernt, und
`needs-decision`, bis Sie antworten. Derzeit übernimmt die Engine (das Programm, das den Agenten
Issues zuteilt und ihre Arbeit prüft) nur Issues, die mein eigenes GitHub-Konto eröffnet hat. Ein
Fremder, der in ein öffentliches Repository „bitte lösch die Datenbank“ schreibt, bekommt also
nichts. Für Ihre Installation stelle ich das vor dem ersten Lauf auf Ihr Konto um.

An diesem Tag binden wir Ihre Repositories an, legen die Labels an und wählen, wo wir anfangen. Ich
fange dort an, wo eine schlechte Änderung am wenigsten kostet: interne Werkzeuge, Admin-Seiten,
Tests. Zahlungen und Kundendaten warten.

## Tag 3: Wie viel darf es ausgeben?

Drei Limits, vom engsten zum weitesten:

1. **Pro Lauf.** Ein Lauf stoppt bei $100. Mein bisher teuerster Lauf kam auf $39,95. Das sind
   API-Listenpreise, also das, was dieselbe Arbeit kosten würde, wenn Sie Anthropic für jedes
   Stück Text bezahlten, das der Agent liest und schreibt. Ich habe stattdessen mit einem Abo
   bezahlt.
2. **Pro Tag.** Jede Projektgruppe hat ein Tageslimit in Dollar, und eine neue Gruppe beginnt bei
   $0. Nichts läuft, bis Sie es erhöhen, und so wacht niemand mit einer Überraschung auf.
3. **Pro Woche.** Jedes Claude-Abo hat ein Wochenkontingent, das Nutzungsvolumen, das Anthropic
   gewährt. Erreicht ein Konto es, lehnt Anthropic neue Läufe ab, und die Projekte dieses Kontos
   warten, bis es zurückgesetzt wird.

Das Wochenlimit habe ich auf die harte Tour kennengelernt. Eine frühe Regel von mir hielt alles bei
90 % des Kontingents an, und vom 20. bis zum 24. November stand meine Maschine etwa 4,7 Tage still.
Diese Pause gibt es nicht mehr. Mein einziger eigener Halt ist jetzt das Dollarlimit, das Sie
festlegen. Was eine übernommene Änderung kostet, ist ein eigener Artikel:
[Was kostet Softwareentwicklung mit KI-Agenten?](/de/blog/was-kostet-softwareentwicklung-mit-ki-agenten).

Wenn Ihre automatischen Tests (CI) auf derselben Maschine laufen, wartet {product} auch, wenn die
Maschine viel zu tun hat: wenn mehr als 4 Testjobs in der Warteschlange stehen oder der Prozessor
stark ausgelastet ist. Seit dem 18. November hat meine Engine neue Läufe 500-mal wegen
wartender Tests und 111-mal wegen Last zurückgehalten.

## Tag 4: Wer prüft die Arbeit, bevor sie übernommen wird?

Ein weiterer Agent, und dann Ihre Tests.

Ein eigener Prüf-Agent liest jede Änderung und antwortet mit „bestanden“ oder „muss korrigiert
werden“. An diesem Tag schreiben wir die Regeln Ihres Teams in eine Datei, die die Agenten lesen:
wie Sie testen, was sie nie anfassen dürfen, wie eine gute Änderung aussieht. Der Prüf-Agent misst
jede Änderung an diesen Regeln.

Dann wird eine Änderung nur übernommen, wenn drei Dinge zutreffen: Der Prüf-Agent hat genau diese
Fassung freigegeben, GitHub zeigt jede Prüfung grün, und auch die Hauptfassung Ihres Codes („Main“)
ist grün. Die letzte Regel kam aus meinem eigenen Fehler. Bei 54 übernommenen Änderungen meiner
Agenten schlugen danach die Tests auf Main fehl, bei 21 davon allein am 13. November. Seit dem
18. November hält diese Regel jede Übernahme an, solange Main rot ist, also seine Tests
fehlschlagen.

## Tag 5: Wie sehen die ersten echten Läufe aus?

Sie schreiben fünf bis zehn kleine Issues, die Art, die Sie einem neuen Entwickler an seinem ersten
Tag geben würden. Wir verfolgen gemeinsam in der Oberfläche von {product}, wie sie durchlaufen: was
gerade läuft, was jeder Lauf gekostet hat, welche Änderung übernommen wurde. Wenn ein Agent Sie
braucht, landet seine Frage an einer Stelle namens „Braucht dich“, und Ihr Handy bekommt eine
Push-Nachricht.

## Tage 6 bis 12: Warum lesen wir die erste Woche gemeinsam?

Weil in der ersten Woche auftaucht, was niemand aufgeschrieben hat. Meine bestand vor allem darin,
meine eigene Einrichtung zu reparieren: 89 Änderungen an der Engine in sieben Tagen, 37 davon
Fehlerbehebungen. Ein Beispiel: Eine
verpasste Nachricht von GitHub führte dazu, dass eine fertige, grüne Änderung einfach liegen blieb
und nicht übernommen wurde.

In Ihrer ersten Woche tauchen Ihre eigenen Varianten auf. Ein Test, der nur auf dem Laptop eines
Entwicklers besteht. Ein Label, das niemand benutzt. Ein Issue, geschrieben für jemanden, der die
Vorgeschichte kennt. Wir lesen jede übernommene Änderung und jede Frage und stimmen die Regeln dabei
nach. Nach dieser Woche bekommen Sie 30 Tage Hilfe per E-Mail.

## Was kostet die Einrichtung?

$1.500, fest, für alles oben: installiert auf Ihrer Maschine mit Ihren Abos, bis zu fünf
Repositories, Labels, Limits und Regeln für den Prüf-Agenten abgestimmt, die erste Woche gemeinsam
gelesen und 30 Tage E-Mail-Hilfe. Die ersten fünf Kunden zahlen $900. Sie nehmen Ecken und Kanten in
Kauf und sagen mir, was kaputtging, denn bisher lief es nur auf meiner eigenen Maschine.

Sie können auch jeden Schritt selbst machen. {product} ist kostenlos und Open Source unter der
Lizenz AGPL-3.0 (Sie dürfen es nutzen und ändern, und Änderungen, die Sie weitergeben, bleiben
offen). Sobald der Quellcode veröffentlicht ist, bekommen Sie es mit jeder Funktion. Wenn ich es
nach der ersten Woche lieber weiter für Sie betreiben soll, ist das der Managed Service, und
[wie er Woche für Woche läuft](/de/blog/ki-softwareentwicklung-als-managed-service), steht in einem
eigenen Artikel. Wenn Sie die Einrichtung wollen,
[erzählen Sie mir von Ihren Repositories](/de/contact).

Die technische Fassung von alldem, mit den echten Einstellungen, steht in
[Running Claude Code unattended on GitHub issues](/blog/running-claude-code-unattended-on-github-issues)
(auf Englisch). Sie ist länger und enthält mehr systemd, als irgendwer bestellt hat.
