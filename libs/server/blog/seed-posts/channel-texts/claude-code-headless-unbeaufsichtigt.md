# Texte für die Kanäle: Claude Code headless: unbeaufsichtigt an GitHub Issues arbeiten lassen

Hacker News und Reddit mit seinen englischen Subreddits lesen deutsche Entwickler auf Englisch, und
dort läuft schon die englische Version. Für die deutsche Version stattdessen r/de_EDV, das größte
deutschsprachige IT-Subreddit, und Mastodon, wo ein großer Teil der deutschen Entwickler-Szene
unterwegs ist. Die Heise-Foren passen nicht: Dort kommentiert man Heise-Artikel und stellt keine
eigenen Beiträge vor.

## X

Claude Code arbeitet unbeaufsichtigt an meinen GitHub Issues. Von 1.461 Lead-Läufen haben mich 95
etwas gefragt. Das Setup: eine systemd-Unit mit Zeitlimit, Code wählt das Issue, Reviewer-Agent und grüne
CI vor dem Merge.

https://<site>/de/blog/claude-code-headless-unbeaufsichtigt?utm_source=x

## LinkedIn

In der ersten Woche, in der Claude Code unbeaufsichtigt an meinen GitHub Issues gearbeitet hat,
habe ich 89 Commits an der Engine drumherum gemacht. 37 davon waren Fixes.

Ein paar Beispiele: Die Warteschlange startete denselben Eintrag zweimal. Veraltete Claims hielten
Issues gesperrt. Wegen eines verpassten Webhooks wurde ein grüner Pull Request nicht gemergt. Läufe
erreichten ihr Zeitlimit, bevor sie übergeben hatten.

Jeder dieser Fälle wurde zu einer Regel im Code. Das ist die ganze Lektion: Ein unbeaufsichtigter
Agent braucht viel öfter langweilige Regeln im Code als einen besseren Prompt.

In 26 Tagen kamen 1.654 Läufe zusammen, und 859 der Pull Requests daraus wurden gemergt. Ich habe
das ganze Setup aufgeschrieben: die systemd-Unit, die Labels, die entscheiden, was als Nächstes
kommt, das Briefing, die Prüfung durch den Reviewer, das Tageslimit und die Frage, ob das mit einem
Claude-Abo erlaubt ist.

https://<site>/de/blog/claude-code-headless-unbeaufsichtigt?utm_source=linkedin

## r/de_EDV

**Format:** ein Textbeitrag mit der ganzen Zusammenfassung und dem Link erst am Ende, weil das Sub
reine Link-Beiträge auf den eigenen Blog schnell als Werbung liest.

**Titel:** Claude Code headless an meinen GitHub Issues: Zeitlimits per systemd, Code wählt das
Issue, ein Reviewer-Agent prüft vor dem Merge

**Text:**

Seit 26 Tagen arbeitet `claude -p` auf einem Rechner meine eigenen GitHub Issues ab. 1.654 Läufe,
859 gemergte Pull Requests. Worauf es dabei ankam, kurz gefasst:

- Jeder Lauf ist eine transiente `systemd-run --user`-Unit mit `RuntimeMaxSec=10800`,
  `KillMode=control-group`, `MemoryMax=8G` und `TasksMax=4000`. Claude Code selbst kann die
  Gesamtdauer eines Laufs nicht begrenzen. Die Doku verweist auf einen Prozess-Supervisor, und
  systemd ist einer.
- Claude Code startet mit leerer Umgebung. Im `-p`-Modus hat ein vorhandener `ANTHROPIC_API_KEY`
  Vorrang vor deinem Abo, also verhindert die leere Umgebung, dass dir ein verirrter Key eine
  Rechnung beschert.
- Code wählt das nächste Issue anhand von Labels (`p1-critical` zuerst, `manual` /
  `needs-decision` / `in-progress` nie, `p4-low` nur innerhalb eines Milestones) und nimmt nur
  Issues, die ich selbst geöffnet habe.
- Der Lauf endet mit einer Antwort nach JSON-Schema: `done`, `parked`, `waiting` oder `blocked`.
  Die liest Code.
- Ein separater Reviewer-Agent gibt einen bestimmten Commit frei. Der Lauf selbst mergt nicht: Code
  liest den PR später neu ein und mergt nur, wenn der Head noch dieser Commit ist und jeder Check
  grün ist.
- Ein `PostToolUse`-Hook gibt eine Stop-Datei aus. So wird der Lauf 15 Minuten vor seinem Zeitlimit
  gebeten, zum Abschluss zu kommen.

Die 1.461 Lead-Läufe dauerten im Median 13,8 Minuten, und 95 davon (6,5 %) haben mir eine Frage
gestellt. Die erste Woche ging vor allem dafür drauf, die Schleife um den Agenten zu reparieren: 37
von 89 Commits waren Fixes.

Der ganze Beitrag mit der echten Konfiguration und den zitierten Bedingungen von Anthropic:
https://<site>/de/blog/claude-code-headless-unbeaufsichtigt?utm_source=reddit

## Mastodon

Seit 26 Tagen arbeitet Claude Code headless und unbeaufsichtigt an meinen GitHub Issues: 1.654
Läufe, 859 gemergte Pull Requests.

Jeder Lauf ist eine systemd-Unit mit Zeitlimit, Code wählt das nächste Issue, und gemergt wird erst,
wenn ein Reviewer-Agent zugestimmt hat und die CI grün ist. In der ersten Woche waren 37 von 89
Commits an der Engine Fixes.

Das ganze Setup und was Anthropics Bedingungen zum Betrieb mit einem Abo sagen:

https://<site>/de/blog/claude-code-headless-unbeaufsichtigt?utm_source=mastodon

#ClaudeCode #systemd #DevOps #SelfHosted

## Telegram

Seit 26 Tagen arbeitet Claude Code nachts meine GitHub Issues ab: 859 gemergte Pull Requests.

Das Lustige daran: In der ersten Woche habe ich 89 Commits an der Engine drumherum gemacht, und 37
davon waren Fixes. Eine Warteschlange, die denselben Eintrag zweimal startete, veraltete Claims,
Läufe, die ihr Zeitlimit erreichten, bevor sie übergeben hatten.

Ich habe das ganze Setup aufgeschrieben: die systemd-Unit, die Labels, die Prüfung durch den
Reviewer und was Anthropics Bedingungen zum Betrieb mit einem Abo sagen:

https://<site>/de/blog/claude-code-headless-unbeaufsichtigt?utm_source=telegram
