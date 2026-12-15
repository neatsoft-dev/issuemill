-- spy4x/issuemill#1258: the overview's time-lost and slowest-steps cards
-- (libs/server/engine-overview/time-lost.ts and slow-steps.ts) read the tool calls of their span
-- by `started_at`. Without these indexes Postgres reads every tool call, about a second each on
-- live data. The first holds only the Bash calls whose raw input text names a CI wait; its
-- predicate filters the text, never `input::json`, because it runs on every insert and a cast that
-- throws would break the importer. The second holds the timed calls with what the slowest steps
-- need to bound their candidates.
CREATE INDEX IF NOT EXISTS engine_tool_calls_ci_waits ON engine_tool_calls (started_at)
  WHERE name = 'Bash' AND input ILIKE ANY (ARRAY['%gh pr checks%', '%gh run watch%', '%--watch%', '%woodpecker%']);
CREATE INDEX IF NOT EXISTS engine_tool_calls_timed ON engine_tool_calls (started_at)
  INCLUDE (duration_ms, session_id) WHERE duration_ms IS NOT NULL;
