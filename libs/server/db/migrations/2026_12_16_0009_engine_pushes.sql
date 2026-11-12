-- spy4x/ringmaster#56: the new engine's pushes (docs/engine-pushes.md). One row per push ntfy took;
-- a push that was refused, held or failed leaves none.
--
-- `kind` holds the numbers of `PushKind` in libs/server/engine-pushes/push.ts.

CREATE TABLE pushes (
    id UUID PRIMARY KEY,
    at TIMESTAMPTZ(3) NOT NULL,
    -- 1 urgent, 2 good, 3 ask.
    kind INT2 NOT NULL,
    -- The title sent: `Push held back` when the secret scan held the text back.
    title TEXT NOT NULL,
    -- The run the push is about; NULL for one sent from outside a run.
    run_id UUID REFERENCES runs (id) ON DELETE SET NULL,
    -- Sent to the live topic after the handover; FALSE while it is the test topic.
    live BOOLEAN NOT NULL,
    CONSTRAINT pushes_kind_check CHECK (kind BETWEEN 1 AND 3)
);

-- The good-news count of one day.
CREATE INDEX pushes_by_kind ON pushes (kind, at);

-- A run event of kind 7: the run passed the cost alert, and its one urgent push went out.
ALTER TABLE run_events DROP CONSTRAINT run_events_kind_check;
ALTER TABLE run_events ADD CONSTRAINT run_events_kind_check CHECK (kind BETWEEN 1 AND 7);
