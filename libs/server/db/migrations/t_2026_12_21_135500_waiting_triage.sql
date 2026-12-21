-- Host-only dispositions of exact inbox requests (docs/engine-asks.md). Never owner answers.
CREATE TABLE IF NOT EXISTS waiting_triage (
    project TEXT NOT NULL,
    row_key TEXT NOT NULL,
    request JSONB NOT NULL,
    disposition TEXT NOT NULL CHECK (disposition IN ('agent', 'repeated', 'deferred')),
    while_stopped BOOLEAN NOT NULL DEFAULT FALSE CHECK (NOT while_stopped OR disposition = 'deferred'),
    PRIMARY KEY (project, row_key)
);
