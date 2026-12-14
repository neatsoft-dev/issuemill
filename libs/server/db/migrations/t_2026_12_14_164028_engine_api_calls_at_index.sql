-- spy4x/issuemill#899: the overview's daily spend (libs/server/engine-overview/daily.ts) reads the
-- API calls of its 30 days by `at`. Without this index Postgres 18 reaches them by a skip scan of
-- engine_api_calls_by_session_at, one index search per session; this one reads the range once,
-- however many sessions there are.
CREATE INDEX IF NOT EXISTS engine_api_calls_at ON engine_api_calls (at);
