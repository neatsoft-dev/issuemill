-- A dispatcher restart resumes the same pinned batch and its review, one per repository.
CREATE TABLE IF NOT EXISTS queue_batches (
    repo TEXT PRIMARY KEY,
    state JSONB NOT NULL
);
