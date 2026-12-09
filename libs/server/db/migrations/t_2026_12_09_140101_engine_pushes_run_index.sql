-- spy4x/issuemill#55: the Now page reads a row's first `ask` push by `run_id` on every change hint
-- (libs/server/engine-overview/waiting.ts); without this index each read scans the whole push log.
CREATE INDEX IF NOT EXISTS engine_pushes_run_id_at ON engine_pushes (run_id, at);
