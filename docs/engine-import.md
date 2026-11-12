# Import Claude Code transcripts

The transcript import reads Claude Code's session transcripts into this instance's Postgres, so the
dashboard's spend, sessions and tool calls come from the new engine rather than from the old
engine's file. It replaces the old engine's `agent-import.ts`, row for row, and only reads the
transcripts.

**You need:** this instance's Postgres with its migrations applied, reached directly rather than
through PgBouncer, and read access to `~/.claude/projects`.

## What it does

One pass, every 10 minutes from a systemd timer ([homelab.md](homelab.md#the-transcript-import)):

1. Takes a session-level advisory lock, so two passes run one after the other.
2. Reads `import_since` from `engine_meta`, or stores the current time there when it is missing.
   The [mirror](engine-mirror.md) copies the old engine's value, so both engines start from the
   same moment.
3. Lists every transcript, in name order: `<project>/<session>.jsonl` is a main session, and
   `<project>/<session>/subagents/agent-<id>.jsonl` is subagent `<session>:<id>`, described by
   `agent-<id>.meta.json` next to it.
4. Skips a file last modified before `import_since`, and a file whose modification time equals the
   stored one. Reads the rest from the byte offset stored in `engine_transcript_files`, in chunks of
   8 MiB that end at a newline. A stored offset past the file's size starts the file over.
5. Writes each chunk in its own transaction, the file's new offset included. The modification time
   is stored only once the file is read to its end, so a pass stopped between two chunks leaves the
   rest for the next one. An unfinished last line waits for the next pass.
6. Links each subagent to the session whose tool call spawned it, else to its main session.
7. Announces on `engine_change` when it changed rows, as the mirror does
   ([engine-mirror.md](engine-mirror.md#change-notifications)).
8. Prints one JSON line: `{"msg":"engine-import","files":…,"lines":…,"changed":…}`.

A failed pass exits with 1. The chunks it wrote stay, and the next pass goes on from them. A pass
right after another one changes nothing.

## What it stores

| Table                     | One row per                    | When the key exists                                                                                      |
| ------------------------- | ------------------------------ | -------------------------------------------------------------------------------------------------------- |
| `engine_sessions`         | session or subagent            | Meta fields and title take the new value, place fields keep the first, the start and end widen          |
| `engine_messages`         | user or assistant line         | Kept as it is                                                                                            |
| `engine_api_calls`        | `message.id`                   | Tokens and cost take the latest line's                                                                   |
| `engine_tool_calls`       | `tool_use` block               | Kept; a `tool_result` sets its end, error, output (cut to 16 KiB) and `duration_ms`                       |
| `engine_session_prs`      | `pr-link` line                 | Kept as it is                                                                                            |
| `engine_transcript_files` | transcript file                | Offset and modification time take the new value                                                          |

A line copied into two transcripts, as a resumed session's, belongs to the file read first.

Values go through the mirror's column types ([engine-mirror.md](engine-mirror.md#type-mapping)),
and text is stored as SQLite would read it back: cut at its first NUL, with half a surrogate pair
replaced by U+FFFD. So an imported row equals the row the old engine stored. `cost_micros` comes
from the one price table, `libs/server/engine-runs/cost.ts`; a model it does not list leaves the
cost empty. `duration_ms` is computed with the migration's `engine_julianday` and `engine_round`,
which give SQLite's result to the millisecond.

## Untrusted input

A transcript line may be anything. The import skips what it cannot store and never fails on it:

- a line that is not a JSON object, or an entry whose `message` is not one;
- an entry without a time, or with a time that is not ISO 8601 UTC with at most milliseconds;
- an API call whose token counts are not whole numbers from 0 to 2⁵³ (the message stays);
- a PR number outside Postgres's `INT4` (the link stays, without a number);
- a meta file that is missing, larger than 64 KiB, not JSON, or has a field of the wrong type (the
  subagent stays, without meta).

The old engine crashed on the first case and stored the others. The costliest input is one long
line. A line longer than a chunk doubles the read until it is whole, so memory grows to about 11
times the line: measured, a 64 MiB line took 0.8 GB and 3.4 s, and a 200 MiB line 2.1 GB and 6.6 s.
A 300 MiB line crashed the process, and every later pass would crash on it again. The longest line
in the homelab's transcripts since 2026-11-06 is 3 MB. A last line with no newline is read whole
again on every pass until it ends.

## Run it once

From a checkout with migrations applied (`deno task db:migrate`):

```sh
DB_HOST=127.0.0.1 DB_PORT=5442 deno task engine:import
```

| Variable                        | What it does                                                           |
| ------------------------------- | ---------------------------------------------------------------------- |
| `CLAUDE_PROJECTS_DIR`           | The transcripts. `~/.claude/projects` when not set.                    |
| `DB_HOST`, `DB_PORT`            | Where Postgres listens. They win over the values in `infra/envs/.env`. |
| `DB_USER`, `DB_PASS`, `DB_NAME` | The database login, read from `infra/envs/.env` when not set.          |

## Parity

`tests/integration/engine-import.integration.test.ts` imports synthetic transcripts
(`libs/server/engine-import/testing/fixture.ts`) in two passes and compares the six tables with the
rows the old engine stored for the same files (`testing/old-rows.ts`). After a change to the
fixture, `testing/old-rows-gen.ts` writes those rows again; its header has the command. To compare against the old
engine on real transcripts, import the same copy on both sides with the same `import_since`, then:

```sh
DB_HOST=127.0.0.1 DB_PORT=5442 ENGINE_SQLITE_PATH=<the old engine's file> \
  deno task engine:compare --tables
```

It prints one line per table with the rows only one side has, and exits with 1 when any differ.

## Next

- [Ringmaster on the homelab](homelab.md#the-transcript-import): install and check the timer.
- [Mirror the old engine's data](engine-mirror.md): the tables the old engine still owns.
- [The operator's dashboard](engine-overview.md): what the imported data shows.
