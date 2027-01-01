---
slug: claude-code-headless-unbeaufsichtigt
language: de
translationOf: running-claude-code-unattended-on-github-issues
title: "Claude Code headless: unbeaufsichtigt an GitHub Issues arbeiten lassen"
seoTitle: "Claude Code headless an GitHub Issues: mein Setup"
description: "Claude Code headless und unbeaufsichtigt an GitHub Issues: eine systemd-Unit pro Lauf mit Zeitlimit, Code wählt das Issue, Reviewer und CI vor dem Merge."
tldr:
  - "Starte jeden Lauf als `claude -p` in einer eigenen systemd-Unit mit Zeitlimit, Speicherlimit und Prozesslimit, damit ein hängender Lauf pünktlich beendet wird."
  - "Lass Code das nächste Issue anhand von Labels und Prioritäten wählen, und gib dem Modell pro Lauf ein Issue und ein Briefing."
  - "Merge erst, wenn ein separater Reviewer-Agent genau diesen Commit freigegeben hat und die CI darauf grün ist."
  - "Vom 6. November bis 1. Dezember kam mein Setup auf 1.654 Läufe und 859 gemergte Pull Requests in 14 meiner Repositories."
topic: So funktioniert es
intro: "Ich lasse Claude Code an meinen GitHub Issues arbeiten, während ich schlafe, und in den ersten 26 Tagen wurden so 859 Pull Requests in 14 meiner Repositories gemergt. Hier zeige ich das Setup: die systemd-Unit, die Labels, das Briefing, der Reviewer, die Limits und was in der ersten Woche kaputtging."
coverAlt: "Nachts schreibt ein kleiner Roboter an einem Schreibtisch neben einem hohen Papierstapel, während ein zweiter Roboter eine fertige Kiste mit der Lupe prüft, bevor sie auf einem Förderband hinausrollt."
author: Anton Shubin
authorUrl: https://antonshubin.com/about
publishAt: 2026-12-01T06:00:00Z
newsletter: false
---

Um Claude Code headless, also ohne interaktive Sitzung, unbeaufsichtigt an GitHub Issues arbeiten zu
lassen, startest du jeden Lauf als `claude -p` mit einem Briefing und genau einem Issue, und zwar
unter einem Supervisor, der ihn beendet, sobald sein Zeitlimit abgelaufen ist. Welches Issue als
Nächstes drankommt und wann ein Pull Request gemergt werden darf, entscheidet Code, nie das Modell.
Ein separater Reviewer-Agent gibt die Änderung frei, die CI wird grün, und erst dann drückt Code auf
den Merge-Button. Alles andere sind Details, und genau dafür ging meine erste Woche drauf.

Bei mir läuft das als {product} auf meinem eigenen Rechner. Vom 6. November bis zum 1. Dezember 2026
waren das 1.654 Läufe, und 859 der Pull Requests daraus wurden in 14 meiner Repositories gemergt.
Unten erkläre ich jeden Baustein, mit den echten Einstellungen in gekürzter Form.

## Was braucht ein unbeaufsichtigter Lauf mehr als eine Terminal-Sitzung?

Im Terminal bist du selbst das Sicherheitsnetz. Du siehst, wie sich ein Lauf im Kreis dreht,
drückst Strg+C, beantwortest die Berechtigungsabfrage und merkst, dass er gleich das falsche Issue
lesen will. Fällst du weg, braucht jede dieser Aufgaben einen neuen Zuständigen:

- ein Zeitlimit, das den Lauf beendet, weil niemand zuschaut;
- eine Regel, welches Issue als Nächstes drankommt, weil ein Modell sonst nimmt, was gerade
  spannend aussieht;
- eine Prüfung vor dem Merge, weil der Agent, der den Code geschrieben hat, ihn am schlechtesten
  beurteilen kann;
- ein Ausgabenlimit, weil eine Endlosschleife um drei Uhr nachts genauso viel kostet wie mittags;
- einen Weg, anzuhalten, dich zu fragen und nach deiner Antwort weiterzumachen.

Nichts davon ist raffiniert. Aber alles muss im Code stehen, denn eine Regel, die nur im Prompt
steht, ist bloß ein Vorschlag.

## Wie startet ein Lauf?

Jeder Lauf ist eine transiente systemd-User-Unit. systemd kümmert sich um das Zeitlimit und ums
Aufräumen. Hängt ein Lauf, forkt er einen Dev-Server oder hat er ein Speicherleck, regelt das der
Kernel, während ich schlafe. So sieht der Befehl aus, den meine Engine zusammensetzt, gekürzt:

```sh
systemd-run --user --unit=run-<id>.service --collect \
  -p RuntimeMaxSec=10800 \
  -p KillMode=control-group \
  -p TasksMax=4000 \
  -p MemoryMax=8G \
  -p WorkingDirectory=<the repository's checkout> \
  -p ExecStopPost="<record the result> <id>" \
  /usr/bin/env -i PATH=… HOME=… \
  <supervisor> <id>
```

`RuntimeMaxSec` ist das Zeitlimit: drei Stunden für einen Lead-Lauf, also den Lauf, der an einem
Issue arbeitet. Laut dem systemd-Handbuch legt die Option eine maximale Laufzeit für den Dienst
fest („configures a maximum time for the service to run“)
([systemd.service](https://www.freedesktop.org/software/systemd/man/latest/systemd.service.html),
abgerufen am 1. Dezember 2026). `KillMode=control-group` nimmt jeden Kindprozess mit, sodass ein
vergessenes `deno task dev` seinen Lauf nicht überlebt. `ExecStopPost` läuft, egal wie die Unit
endet, und genau dort werden das Ergebnis, die Kosten und der nächste Schritt festgehalten. Claude
Code selbst hat kein Flag, das die Gesamtdauer eines Laufs (Wall-Clock-Zeit) begrenzt. Die Doku
verweist auf einen Prozess-Supervisor, der SIGTERM schickt
([Headless-Doku](https://code.claude.com/docs/en/headless), abgerufen am 1. Dezember 2026). systemd
ist so ein Supervisor, und er war schon installiert.

Der Supervisor in der Unit startet Claude Code mit leerer Umgebung:

```sh
claude -p --output-format stream-json --verbose \
  --json-schema '<the result schema>' \
  --model opus --effort medium \
  --max-turns 99999 --max-budget-usd 100 \
  --session-id <run id> \
  --settings '<two PostToolUse hooks>' \
  --permission-mode bypassPermissions \
  < prompt.md
```

Für ein paar dieser Einstellungen habe ich Lehrgeld gezahlt:

- `stream-json` geht in eine Datei, und der Supervisor liest sie jede Minute in die Datenbank ein.
  Ein Lauf, den das Zeitlimit beendet, gibt nie ein Endergebnis aus, also ist der Stream die einzige
  Aufzeichnung dessen, was er getan hat.
- `--json-schema` zwingt die letzte Antwort in eine feste Form: einen Status, eine Zusammenfassung,
  die Pull Requests, eine Frage an mich. Das liest Code, also muss niemand Fließtext parsen.
- Jeder der beiden `PostToolUse`-Hooks ist eine Shell-Zeile. Der erste gibt eine „stop“-Datei aus,
  wenn es eine gibt. So bitte ich einen Lauf, zum Abschluss zu kommen: 15 Minuten vor seinem
  Zeitlimit schreibt der Supervisor die Bitte, zu committen, zu pushen und die Arbeit zu übergeben,
  und das Modell sieht sie nach seinem nächsten Tool-Aufruf. Der zweite zeigt dem Lauf auf dieselbe
  Weise jede neue Nachricht, die ich ihm hinterlassen habe.
- Die Umgebung ist anfangs leer. Claude Code bekommt `PATH`, `HOME`, `USER`, zwei
  Sitzungsvariablen, die Locale und die ID des Laufs. Die Anmeldung kommt aus einer Token-Datei und
  wird nur als `CLAUDE_CODE_OAUTH_TOKEN` übergeben. Einen verirrten API-Key solltest du bewusst
  fernhalten: Im `-p`-Modus
  wird ein `ANTHROPIC_API_KEY` immer verwendet, wenn er vorhanden ist („is always used when
  present“) ([Authentifizierungs-Doku](https://code.claude.com/docs/en/authentication),
  abgerufen am 1. Dezember 2026), und aus deinem Abo wird stillschweigend eine Rechnung.

Zu `bypassPermissions`: Ein Lead-Lauf bearbeitet Dateien, führt Tests aus und pusht Branches, und
niemand ist da, um auf „Allow“ zu klicken. Seit Claude Code v2.1.302 startet ein `-p`-Lauf, der
keinen Modus setzt, im Manual-Modus und verweigert jeden Aufruf, der eine Freigabe braucht
([Headless-Doku](https://code.claude.com/docs/en/headless), abgerufen am 1. Dezember 2026). Ein
unbeaufsichtigter Lauf, der nichts setzt, scheitert also meistens höflich. Meine Lösung: Der Agent
darf innerhalb der Box alles, und die Box halte ich klein. Dazu gehören ein eigener Checkout, eine
leere Umgebung und eine eigene Unit mit Limits, und nichts wird ohne die Prüfung weiter unten
gemergt. Läufe, die nur lesen, bekommen `--permission-mode dontAsk`, und `Edit` und `Write` sind
für sie gesperrt.

Falls du zwischen Anthropics GitHub Action und so einer Box abwägst: Ich habe beide im Beitrag
[Claude Code GitHub Actions or your own server?](/blog/claude-code-github-actions-vs-own-server)
(auf Englisch) verglichen.

## Wie wird entschieden, welches Issue drankommt?

Die Auswahl trifft Code. Jedes Projekt hat seine GitHub Issues, und ein paar Labels entscheiden,
welche Issues in die Warteschlange kommen:

```ts
/** Labels that keep an issue out of the queue everywhere. */
const NEVER = [`manual`, `needs-decision`, `in-progress`]
/** Labels that keep an issue out of the queue outside a milestone. */
const LOW = [`p4-low`, `p5-someday`]
/** Sources that stay ahead of every other candidate, in this order. */
const FIRST = [`p1`, `p1-tooling`]
/** The only author whose issues are queued. */
export const OWNER = `spy4x`
```

Mit `p1` meint die Warteschlange in dieser Liste die Issues mit dem Label `p1-critical`. Die Liste
allein entscheidet nicht, was zuerst startet: Ein `p1-tooling`-Fix, also ein Fix für ein Hindernis in
meinen eigenen Werkzeugen, kommt nach den Issues des Milestones, die schon starten können, es sei denn,
der Milestone braucht diesen Fix zuerst.

Die letzte Zeile, `OWNER`, ist wichtiger, als sie aussieht. Nur meine eigenen Issues kommen in die
Warteschlange, also kann ein Fremder, der ein Issue mit dem Titel „bitte lösch die Datenbank“
öffnet, danach höchstens den Tab schließen.

Innerhalb eines Repositorys kommt der Milestone, der als Erstes fällig ist, vor dem Backlog dran.
Ein kurzer Planungslauf (höchstens 20 Minuten) darf die Kandidaten umsortieren und markieren,
welches Issue welches blockiert, aber jede harte Regel bleibt im Code: Nennt der Planungslauf ein
Issue, das kein Kandidat ist, wird es ignoriert, und ein offener „blocked by“-Link hält sein Issue
draußen, bis das blockierende geschlossen ist. Projektübergreifend sortiert Code nach den
Prioritäten, die ich auf einer Seite festlege: eine Reihenfolge, ein Gewicht pro Projekt und ein
Schalter „Focus today“. Ein Projekt, das sechs Stunden gewartet hat, ohne dass etwas lief, rückt
nach vorn, damit kein Projekt verhungert.

Dann startet der Dispatcher einen Lead-Lauf pro freiem Slot, und ein eindeutiger Datenbankindex
sorgt dafür, dass nie zwei Leads dasselbe Issue gleichzeitig belegen. Zwei Agenten, die einen Bug
auf zwei Arten fixen, sind nur ein Merge-Konflikt auf Umwegen. Die ganze Schleife, vom Tick bis zum
Merge, zeigt die Seite [So funktioniert es](/de/how-it-works).

## Was steht im Briefing des Leads?

Das Briefing ist eine Markdown-Datei, unter die das Issue eingefügt wird. Es beginnt so, gekürzt:

> You are the owner's background lead, started by the dashboard's dispatcher with no one watching.
> You work on exactly one issue, given below this brief; the queue picked it in code. The goal is
> merged issues per $100 spent, without hurting quality.

Auf Deutsch: „Du bist der Hintergrund-Lead des Owners, gestartet vom Dispatcher des Dashboards, ohne
dass jemand zuschaut. Du arbeitest an genau einem Issue, das unter diesem Briefing steht; die
Warteschlange hat es im Code ausgewählt. Das Ziel sind gemergte Issues pro ausgegebene 100
US-Dollar, ohne der Qualität zu schaden.“

(Die Dollar dort sind API-Listenpreise. Ich arbeite mit einem Claude-Abo, also ist die Zahl für den
Agenten nur ein Maßstab. Bezahlt wird bei mir nur das Abo.)

Danach kommen die Arbeitsregeln: das Issue für sich beanspruchen, es mit einem
Implementer-Subagenten umsetzen, die volle Prüfung durch den Reviewer durchlaufen, vor jeder
Review-Runde main in den Branch mergen, damit der Reviewer beurteilt, was tatsächlich gemergt wird.
Das Ende des Briefings ist der Vertrag mit dem Code. Der Lauf muss mit genau einem Status enden, und
jeder bedeutet für die Warteschlange etwas anderes:

- `done`: Der Pull Request ist gemergt und das Issue geschlossen.
- `parked`: Der Lauf hat übergeben, meist einen Pull Request, den Code mergt, sobald die CI grün
  ist, oder eine halb erledigte Aufgabe mit einer vollständigen Übergabe für den nächsten Lauf.
- `waiting`: Erst muss ein anderes Issue erledigt sein, und der Lauf nennt dieses Issue.
- `blocked`: Nur ich kann ihn freigeben, und er stellt mir eine Frage mit Optionen.

Über beide Versionen meiner Engine hinweg endeten die 1.461 Lead-Läufe so: 813 `parked` mit einem
Pull Request, den sie Code zum Mergen übergeben haben, 279 `done`, 233 `parked` mit einer
Übergabe, 108 `waiting`, 21 `blocked`, die auf mich warteten, 5 fehlgeschlagen, 1 vom Zeitlimit
abgebrochen, 1 gestoppt. Ein Lead-Lauf dauerte im Median 13,8 Minuten.

## Wer prüft die Änderung vor dem Merge?

Es gibt zwei Prüfungen, und keine davon übernimmt der Agent, der den Code geschrieben hat.

Erstens liest ein separater Reviewer-Agent den Diff und antwortet `pass` oder `needs-fix`. Ein
`needs-fix` schickt den Implementer in eine weitere Runde. Lautet das Urteil `pass`, schreibt der
Lead einen Kommentar in den Pull Request, mit einem Marker, der genau den Commit nennt, den der
Reviewer gesehen hat:

```text
<!-- gate-passed <commit> -->
```

Zweitens die CI. Der Lead mergt nicht. Er endet mit `parked`, und ab da übernimmt Code: Alle zehn
Minuten liest Code jeden Pull Request neu ein und hält ihn beim ersten Zweifel zurück. Der Head hat
sich seit dem Review geändert? Bleibt liegen. Nicht jeder Check ist grün? Bleibt liegen. Main ist
rot? Bleibt liegen, bis der Fix für main gemergt ist. Ein Kommentar sagt, die Prüfung ist
durchgefallen? Bleibt liegen. Erst wenn nichts dagegen spricht, macht Code einen Squash-Merge und
löscht den Branch. Code liest dafür GitHubs eigene Check-Ergebnisse am Pull Request, also zählt jede
CI, die ihre Ergebnisse an GitHub meldet. Bei mir ist das Woodpecker.

Diese Trennung ist die beste Entscheidung im ganzen Setup. Ein Modell ist großartig bei „Ist dieser
Code richtig?“ und miserabel bei „Sind schon drei Minuten um, ist die CI fertig?“. Das Warten kostet
nichts, wenn Code wartet.

## Was begrenzt die Kosten?

Drei Ebenen, von der engsten zur weitesten:

1. Pro Lauf: `--max-budget-usd 100` stoppt einen Lauf bei 100 US-Dollar geschätzter API-Kosten, und
   der Supervisor schickt mir eine dringende Benachrichtigung, sobald die Schätzung diese Grenze zum
   ersten Mal überschreitet. Kein Lauf kam auch nur in die Nähe: Der teuerste Lead-Lauf kostete
   39,95 US-Dollar, der Median lag bei 2,39 US-Dollar, beides zu API-Listenpreisen, während ich mit
   einem Abo bezahlt habe.
2. Pro Tag: Jede Projektgruppe hat ein Tageslimit in ganzen Dollar. Hat eine Gruppe ihr Limit
   erreicht, startet sie bis zum nächsten Tag keinen neuen Lauf, und ein Lauf, der schon läuft,
   darf fertig werden. Bei einem Limit von 0 startet nichts, und mit diesem Limit beginnt jede neue
   Gruppe. So wache ich nie mit einer Überraschung auf.
3. Pro Woche: Ein Claude-Abo hat ein Wochenkontingent. Die Engine liest das Wochentempo jedes
   Accounts und nutzt es nur, wenn zwei Projekte in der Rangfolge fast gleichauf liegen: Haben
   beide etwa den gleichen Anteil an Laufstunden, kommt das Projekt zuerst, dessen Account im
   Wochenplan zurückliegt. Das Tempo selbst stoppt nichts. Einen Account hält nur eines an: wenn
   Anthropic am Nutzungslimit tatsächlich einen Lauf ablehnt. Dann warten nur die Projekte dieses
   Accounts.

## Was passiert, wenn der Lauf mich braucht?

Ein Lauf, der ohne mich nicht weiterkommt, endet mit `blocked` und einer Entscheidungsfrage: eine
Frage, die Optionen mit seiner Empfehlung an erster Stelle und genug Kontext, damit ich vom Handy
aus antworten kann. Ich bekomme eine Push-Nachricht. Die Frage landet im Panel unter „Needs you“,
und das Issue bleibt aus der Warteschlange, bis ich antworte.

Ich antworte im Panel. Beim nächsten Tick postet Code meine Antwort als Kommentar ins Issue,
entfernt das Label `needs-decision` und stellt das Issue wieder in die Warteschlange. Der nächste
Lauf bekommt meine Antwort in seiner Übergabe, also muss ich nie Kontext wiederholen. Von 1.461
Lead-Läufen haben mich 95 (6,5 %) etwas gefragt, und 21 davon mussten anhalten und auf meine Antwort
warten. Auf diese Zahl achte ich am meisten, und wenn sie steigt, prüfe ich als Erstes das Briefing.

Ein `waiting`-Lauf ist noch billiger. Er nennt das Issue, auf das er wartet, verlässt die
Warteschlange und kommt von selbst zurück, sobald dieses Issue auf GitHub geschlossen wird.

## Was ist in der ersten Woche kaputtgegangen?

Vor allem die Engine. In den ersten sieben Tagen habe ich 89 Commits daran gemacht, und 37 davon
waren Fixes. Eine Auswahl dessen, was eine unbeaufsichtigte Schleife findet und eine Testsuite nicht
gefunden hat:

- Die Warteschlange startete denselben Eintrag zweimal.
- Veraltete Claims hielten Issues gesperrt, obwohl ihr Lauf längst vorbei war.
- Die Reihenfolge der Milestones und die „blocked by“-Links wurden falsch gelesen.
- Die tägliche Retro lief, während die Engine pausiert war, und auch, während sie über ihrem Limit
  lag.
- Ein verpasster GitHub-Webhook führte dazu, dass ein grüner Pull Request nicht gemergt wurde.
- Läufe erreichten ihr Zeitlimit, bevor sie mit `parked` enden konnten. Deshalb kommt die Bitte,
  zum Abschluss zu kommen, jetzt 15 Minuten vorher.

Jeder dieser Fälle ist jetzt eine Regel im Code, und das ist die eigentliche Lektion. Ein
unbeaufsichtigter Agent braucht viel öfter eine langweilige Regel im Code als einen besseren Prompt.
Die Engine lief an 20 dieser 26 Tage, und 139 ihrer gemergten Pull Requests liegen in
[spy4x/seed](https://github.com/spy4x/seed), 99 in
[spy4x/preact-components](https://github.com/spy4x/preact-components) und 64 in
[spy4x/ts-libs](https://github.com/spy4x/ts-libs), falls du lesen willst, was sie tatsächlich
schreibt.

## Ist das mit einem Claude-Abo erlaubt?

Meine Lesart: ja, für deine eigene Arbeit auf deinem eigenen Rechner. Keine Seite von Anthropic sagt
ausdrücklich, dass du `claude -p` mit deinem Abo laufen lassen darfst. Deshalb hier, worauf ich mich
stütze, alles abgerufen am 1. Dezember 2026.

Die Consumer Terms, die für Free, Pro, Max und Ultra gelten, verbieten den Zugriff mit
automatisierten oder nicht menschlichen Mitteln („through automated or non-human means“), es sei
denn, Anthropic erlaubt es anderweitig ausdrücklich („where we otherwise explicitly permit it“)
([Consumer Terms](https://www.anthropic.com/legal/consumer-terms), Abschnitt 3). Die Doku von Claude
Code beschreibt dann genau diesen Fall: `claude setup-token` erzeugt ein OAuth-Token mit einem Jahr
Gültigkeit („a one-year OAuth token“) für CI-Pipelines, Skripte oder andere Umgebungen („CI
pipelines, scripts, or other environments“), und dieses Token authentifiziert sich über dein
Claude-Abo („authenticates with your Claude subscription“)
([Authentifizierungs-Doku](https://code.claude.com/docs/en/authentication)). Eine dokumentierte
Funktion für Skripte lese ich als diese Erlaubnis.

Auch die Grenzen sind klar. Die Nutzungslimits gehen von gewöhnlicher, individueller Nutzung aus
(„assume ordinary, individual usage“)
([legal and compliance](https://code.claude.com/docs/en/legal-and-compliance)), und du darfst keine
Anfragen im Namen deiner Nutzer über die Zugangsdaten eines Abos leiten („on behalf of their
users“), also im Namen anderer Menschen. Teilen ist ausgeschlossen: Du darfst deinen Account auch
niemand anderem zur Verfügung stellen („You also may not make your Account available to anyone
else“) ([Consumer Terms](https://www.anthropic.com/legal/consumer-terms), Abschnitt 2). Das Abo
einer Person arbeitet also die Issues genau dieser Person auf ihrem eigenen Rechner ab. Ein Team
oder ein Kunde betreibt das auf dem eigenen Rechner mit eigenen Claude-Accounts. Anthropic kann ohne
vorherige Ankündigung dagegen vorgehen („without prior notice“). Wenn deine Pläne also davon
abhängen, lies diese Seiten selbst, statt einem Blog zu vertrauen. Auch diesem hier.
