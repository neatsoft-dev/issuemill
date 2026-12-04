# Kanaltexte: KI-Agenten auf eigenen Servern einrichten, Tag für Tag

Hacker News wird auf Englisch gelesen, deshalb tritt in der deutschen Fassung das Heise-Forum an
seine Stelle: als Beitrag unter einem passenden Artikel von heise online über KI-Coding-Agenten.
Reddit bleibt, in deutschsprachigen Subreddits.

## X

In 1.461 unbeaufsichtigten Claude-Code-Läufen an Issues musste meine 3-Stunden-Frist genau
einen stoppen. Die ganze Einrichtung auf eigenem Server, Tag für Tag: Maschine, eigener
Claude-Login, Labels, Limits ab $0, Prüf-Agent.

https://<site>/de/blog/ki-agenten-auf-eigenem-server-einrichten?utm_source=x

## LinkedIn

Meine eigene erste Woche mit unbeaufsichtigten KI-Coding-Agenten bestand vor allem darin, die
Einrichtung rund um sie zu reparieren: 89 Änderungen in sieben Tagen, 37 davon Fehlerbehebungen.

Deshalb plane ich jede Einrichtung heute als fünf Tage, ein Schritt pro Tag:

1. Die Maschine, mit Ihrem eigenen Claude-Login, den Sie selbst eingeben. Anthropics Bedingungen
   verbieten es, ein Konto zu teilen, also wird er nie auf dem Server von jemand anderem benutzt.
2. Welche Repositories, und welche GitHub-Issues die Agenten übernehmen dürfen.
3. Ausgabenlimits, beginnend bei $0.
4. Ein Prüf-Agent und die Regel, wann eine Änderung übernommen werden darf.
5. Die ersten echten Issues.

Danach eine Woche, in der wir jede übernommene Änderung gemeinsam lesen, denn in dieser Woche
taucht auf, was niemand aufgeschrieben hat.

Ich habe es für Gründer und Betriebsverantwortliche aufgeschrieben, mit jeder Zahl von meiner
eigenen Maschine:

https://<site>/de/blog/ki-agenten-auf-eigenem-server-einrichten?utm_source=linkedin

## Reddit

Subreddits: r/de_EDV, r/selbststaendig, r/programmieren

**Titel:** Wie die Einrichtung von KI-Coding-Agenten auf dem eigenen Server aussieht, Schritt für
Schritt, mit Zahlen aus 26 Tagen eigener Läufe

**Text:**

Ich lasse Claude Code seit 26 Tagen unbeaufsichtigt auf meinen eigenen GitHub-Issues laufen, auf
einer einzigen Linux-Maschine: 1.654 Läufe, 859 gemergte Pull Requests. Die Einrichtung, in der
Reihenfolge, in der ich sie wieder machen würde:

- **Die Maschine.** Ein Lauf kann die vollen 8 GB Arbeitsspeicher nutzen, die ich ihm erlaube, und
  245 der 1.661 Agentenprozesse in meinem Systemprotokoll taten das. Ein Cloud-Server mit 8 GB
  reicht also für jeweils einen Lauf und kaum mehr.
- **Der Claude-Login bleibt auf dieser Maschine, angemeldet von ihrem Besitzer.** Anthropics
  Consumer Terms: „You also may not make your Account available to anyone else.“ (Man darf sein
  Konto niemand anderem zur Verfügung stellen.)
- **Ein Zaun pro Lauf.** Jeder Lauf ist eine systemd-Unit mit 3 Stunden Frist, 8 GB
  Speichergrenze und höchstens 4.000 Prozessen. Die Frist stoppte 1 von 1.461 Läufen an Issues:
  ein Agent, beschäftigt mit 745 Tool-Aufrufen an einem Issue. Kein Lauf wurde wegen des Speichers
  beendet, und keiner erreichte die Prozessgrenze.
- **Labels entscheiden, was die Agenten übernehmen**, und derzeit werden nur Issues übernommen, die
  ich selbst eröffnet habe.
- **Ausgabenlimits beginnen bei $0**, pro Projektgruppe und Tag. Eine frühe Regel von mir hielt
  alles bei 90 % des Wochenkontingents an und ließ die Maschine etwa 4,7 Tage stillstehen.
- **Ein Prüf-Agent plus grüne Checks plus ein grüner Main-Branch**, bevor irgendetwas gemergt wird.
  54 Merges meiner Agenten ließen Main rot zurück, 21 davon an einem Tag. Seit
  dem 18. November hält die Regel „Main muss grün sein“ jeden Merge an, solange Main rot ist.
- **Die erste Woche genau lesen.** Meine bestand aus 89 Commits an der Einrichtung, 37 davon
  Fehlerbehebungen.

Ausführlich:
https://<site>/de/blog/ki-agenten-auf-eigenem-server-einrichten?utm_source=reddit

## Heise-Forum

**Titel:** KI-Coding-Agenten auf dem eigenen Server: die Einrichtung Tag für Tag

**Text:** Eine Linux-Maschine, ein eigener Claude-Login, der die Maschine nie verlässt,
systemd-Zäune pro Lauf (3 Stunden, 8 GB, 4.000 Prozesse), Ausgabenlimits ab $0 und ein Prüf-Agent
vor jedem Merge. Mit den Zahlen aus 1.654 eigenen Läufen.

https://<site>/de/blog/ki-agenten-auf-eigenem-server-einrichten?utm_source=heise

## Telegram

Wie man KI-Coding-Agenten auf dem eigenen Server einrichtet, Tag für Tag.

Meine Lieblingszahl darin: In 1.461 Läufen an Issues stoppte die 3-Stunden-Frist genau einen.
Dieser Lauf hing nicht. Er war beschäftigt: 745 einzelne Schritte an einem Issue, und er entschied
nie, dass er fertig ist.

Der Rest: Ihr eigener Claude-Login auf Ihrer eigenen Maschine, Labels, Limits ab $0, ein Prüf-Agent
und eine erste Woche, die genau gelesen wird.

https://<site>/de/blog/ki-agenten-auf-eigenem-server-einrichten?utm_source=telegram
