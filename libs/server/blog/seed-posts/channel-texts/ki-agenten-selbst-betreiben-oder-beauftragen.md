# Kanaltexte: KI-Agenten selbst betreiben oder beauftragen?

Hacker News wird auf Englisch gelesen, deshalb tritt in der deutschen Fassung das Heise-Forum an
seine Stelle: als Beitrag unter einem passenden Artikel von heise online über KI-Coding-Agenten.
Reddit bleibt, in deutschsprachigen Subreddits.

## X

Ich habe die Engine für meine KI-Agenten selbst geschrieben, und Woche eins brauchte trotzdem 37
Korrekturen. Dann 4,7 Tage Stillstand am Wochenkontingent. Dann 21 Merges an einem Tag mit roten
Tests danach. Selbst betreiben oder beauftragen?

https://<site>/de/blog/ki-agenten-selbst-betreiben-oder-beauftragen?utm_source=x

## LinkedIn

Ich habe die Engine gebaut, die meine KI-Coding-Agenten steuert, und mein erster Monat damit lief
trotzdem so: 37 Korrekturen in Woche eins, 4,7 Tage Stillstand, als meine Engine kurz vor dem
wöchentlichen Claude-Kontingent anhielt, und 54 übernommene Änderungen meiner Agenten, nach denen
die Tests im Hauptcode fehlschlugen, 21 davon an einem Tag. Seit dem 18. November hält eine Regel
jede Übernahme an, solange die Tests rot sind.

Sollten Gründer KI-Coding-Agenten also selbst betreiben oder jemanden damit beauftragen?

Wenn ein Entwickler bei Ihnen diese Art Klempnerarbeit mag, betreiben Sie es selbst und sparen Sie
das Geld. Wenn niemand sie mag, geben Sie sie ab. So oder so bleibt das Claude-Abo Ihres, auf Ihrer
Maschine: Anthropics Bedingungen sagen, dass ein Konto niemand anderem zur Verfügung gestellt
werden darf.

Der faire Vergleich, mit den Argumenten fürs Selbermachen zuerst:

https://<site>/de/blog/ki-agenten-selbst-betreiben-oder-beauftragen?utm_source=linkedin

## Reddit

Subreddits: r/de_EDV, r/selbststaendig, r/programmieren

**Titel:** Was das Selbsthosten von KI-Coding-Agenten im ersten Monat gekostet hat, vom Autor der
Engine selbst

**Text:**

Ich lasse Claude Code unbeaufsichtigt auf meinen eigenen GitHub-Issues laufen, auf meiner eigenen
Maschine. Obwohl ich die Engine selbst geschrieben habe, gab es im ersten Monat drei Arten von
Ärger, die man vor dem Selbsthosten kennen sollte:

- Klempnerarbeit. Woche eins: 89 Commits an der Engine, 37 davon Fehlerbehebungen. Doppelt
  gestartete Aufgaben, hängende Sperren, ein verpasster Webhook, der einen grünen PR ungemergt
  liegen ließ.
- Kontingent. Ein Abo hat ein Wochenkontingent. Meine Engine hielt bei 90 % an und stand etwa 4,7
  Tage still.
- Kaputter Main. Die Engine hat nur PRs mit grünen Checks gemergt, aber nichts hielt den nächsten
  Merge auf, während Main rot war. 54 Agenten-Merges ließen Main rot zurück, 21 davon am 13.
  November. Seit dem 18. November verhindert eine Regel „warten, solange Main rot ist“, dass sich
  Merges auf einem roten Main stapeln. Ein paar rutschen noch durch, während die Tests von Main
  laufen.

Zu den Bedingungen: Anthropics Consumer Terms sagen „You also may not make your Account available
to anyone else“ (man darf sein Konto niemand anderem zur Verfügung stellen), und die Rechtsseite
von Claude Code sagt, dass Kunden die Nutzung von Claude weder bezahlen noch weiterverkaufen oder
vermitteln dürfen. Egal wer es betreibt: Das Abo sollte dem Nutzer gehören, auf seiner eigenen
Maschine.

Ausführlich, mit Quellen:
https://<site>/de/blog/ki-agenten-selbst-betreiben-oder-beauftragen?utm_source=reddit

## Heise-Forum

**Titel:** KI-Coding-Agenten selbst hosten: was der erste Monat gekostet hat

**Text:** 37 Korrekturen an der eigenen Engine in Woche eins, 4,7 Tage Stillstand am
Wochenkontingent von Claude und 54 Merges, nach denen Main rot war. Dazu, was Anthropics
Bedingungen über geteilte Konten sagen.

https://<site>/de/blog/ki-agenten-selbst-betreiben-oder-beauftragen?utm_source=heise

## Telegram

KI-Coding-Agenten selbst betreiben oder jemanden beauftragen? Ich habe die Engine selbst
geschrieben und hatte trotzdem 37 Korrekturen in Woche eins, 4,7 Tage Stillstand am
Wochenkontingent und 54 übernommene Änderungen, nach denen die Tests im Hauptcode fehlschlugen.

Meine Sicht: Wenn ein Entwickler bei Ihnen diese Art Klempnerarbeit mag, machen Sie es selbst. Wenn
nicht, geben Sie es ab. Und so oder so bleibt Ihr Claude-Abo auf Ihrer Maschine, nach Anthropics
Bedingungen.

https://<site>/de/blog/ki-agenten-selbst-betreiben-oder-beauftragen?utm_source=telegram
