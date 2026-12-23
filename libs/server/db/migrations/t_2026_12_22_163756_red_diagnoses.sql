-- spy4x/issuemill#1806: merge on green's "awaits diagnosis" answers, so a restart of the dispatcher
-- does not judge every red head again (docs/engine-queue.md).
CREATE TABLE red_diagnoses (
    pr TEXT PRIMARY KEY,
    -- The head and its sorted failed check addresses.
    key TEXT NOT NULL,
    at TIMESTAMPTZ(3) NOT NULL
);
