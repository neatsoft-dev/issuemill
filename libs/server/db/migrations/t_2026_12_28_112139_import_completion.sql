-- Keep the previous estimate until the first completed pass, if there is one.
CREATE TABLE engine_import_completion (
    id BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (id),
    completed_at TIMESTAMPTZ(3) NOT NULL
);

INSERT INTO engine_import_completion (completed_at)
SELECT MAX(COALESCE(ended_at, started_at)) FROM engine_sessions
HAVING MAX(COALESCE(ended_at, started_at)) IS NOT NULL;
