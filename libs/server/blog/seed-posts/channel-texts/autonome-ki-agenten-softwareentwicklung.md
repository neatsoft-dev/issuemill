# Kanaltexte: Autonome KI-Agenten in der Softwareentwicklung

Hacker News wird auf Englisch gelesen, deshalb tritt in der deutschen Fassung das Heise-Forum an
seine Stelle: als Beitrag unter einem passenden Artikel von heise online über KI-Coding-Agenten.
Reddit bleibt, in deutschsprachigen Subreddits.

## X

1.366 von 1.461 unbeaufsichtigten Claude-Code-Läufen (93,5 %) endeten, ohne mich etwas zu fragen.
Was allein geliefert wurde, wie oft der Prüf-Agent Arbeit zurückschickte und was noch auf einen
Menschen wartete:

https://<site>/de/blog/autonome-ki-agenten-softwareentwicklung?utm_source=x

## LinkedIn

26 Tage lang haben KI-Coding-Agenten an meiner Software gearbeitet, ohne dass ich zugesehen habe.
93,5 % ihrer Läufe haben mich nichts gefragt.

Was sie allein geliefert haben: 859 übernommene Änderungen, bei 754 der 856 Aufgaben, die sie
angefasst haben.

Was mich noch gebraucht hat:

- Dinge, die nur ein Inhaber tun kann, etwa ein Konto bei einem anderen Dienst oder eine geheime
  Einstellung (85-mal);
- Entscheidungen, die sich nicht rückgängig machen lassen, etwa echte Kundendaten ändern (4-mal);
- die Entscheidung, was überhaupt gebaut wird. Agenten schreiben viele der Issues, aber welche
  Funktionen gebaut werden, wähle ich.

Der langsamste Teil des Systems war ich. 64 dieser Anfragen, die nur der Inhaber erledigen kann,
sind noch offen.

Alle Zahlen, auch die eine, die ich nicht messen kann:

https://<site>/de/blog/autonome-ki-agenten-softwareentwicklung?utm_source=linkedin

## Reddit

Subreddits: r/de_EDV, r/programmieren, r/selbststaendig

**Titel:** Ich habe Claude Code 26 Tage lang seine eigene Arbeit mergen lassen. 93,5 % der Läufe
haben mich nichts gefragt. Das hier hat trotzdem auf mich gewartet.

**Text:**

Aufbau: Jeder Lauf übernimmt ein GitHub-Issue und schreibt die Änderung, ein eigener Prüf-Agent muss
sie freigeben, und gemergt wird nur, wenn jeder Check und der Main-Branch grün sind. 6. November bis

1. Dezember 2026.

- 1.461 Läufe, 1.366 (93,5 %) endeten ohne Frage.
- 859 gemergte Pull Requests, bei 754 von 856 bearbeiteten Issues.
- Urteile des Prüf-Agenten: 56,8 % der gemergten PRs bestanden die erste Prüfung, 244 brauchten
  eine Runde mehr, 87 zwei, 40 drei oder mehr.
- Nach dem Merge: 1 Revert im ganzen Zeitraum über alle meine Repositories, und nicht bei einem
  Agenten-PR. Main wurde 38-mal nach einem Merge von grün zu rot.
- 54 Merges meiner Agenten ließen Main rot zurück, 21 davon am 13. November.
  Seit dem 18. November hält eine Regel jeden Merge an, solange Main rot ist.

Was noch bei einem Menschen landete: 85 Anfragen der Art „das kann nur der Inhaber“ (Konten,
Secrets, Zahlungen), 4 Entscheidungen, die sich nicht rückgängig machen lassen, und 1 vermutete
Prompt Injection, bei der der Agent anhielt, statt ihr zu folgen.

Was ich nicht messen kann: Bugs, die am Prüf-Agenten vorbeigekommen und noch nicht gefunden sind.
Ich zeichne nur Reverts und fehlschlagende Tests auf.

Ausführlich:
https://<site>/de/blog/autonome-ki-agenten-softwareentwicklung?utm_source=reddit

## Heise-Forum

**Titel:** Was KI-Coding-Agenten in 26 Tagen unbeaufsichtigt geliefert haben, und was noch einen
Menschen brauchte

**Text:** 93,5 % der Läufe ohne Rückfrage, 859 gemergte Pull Requests, 56,8 % davon beim ersten
Review freigegeben. Und die kurze Liste dessen, was trotzdem auf einen Menschen wartete.

https://<site>/de/blog/autonome-ki-agenten-softwareentwicklung?utm_source=heise

## Telegram

26 Tage KI-Coding-Agenten, die ohne Aufsicht gearbeitet haben: 93,5 % der Läufe haben mich nichts
gefragt.

Der Rest fragte nach Dingen, die nur ich erledigen kann (Konten, Geheimnisse, Zahlungen), nach 4
echten Entscheidungen, und einmal hielt ein Agent an, weil ihm ein Text Befehle geben wollte. Das
hat mir gefallen.

Der langsamste Teil des Systems bin, wie üblich, ich.

https://<site>/de/blog/autonome-ki-agenten-softwareentwicklung?utm_source=telegram
