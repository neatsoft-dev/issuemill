-- spy4x/ringmaster#840: whether the engine's pushes are on, as the dispatcher on the host saw it on
-- its last poll, and the "send a test push" requests the API records for it (docs/engine-pushes.md,
-- "Push state and test pushes"). Only the host's engine can tell: the API's container has no
-- account tokens file.

-- One row at most, rewritten on each poll. On: the ntfy server's host (never the URL, which can
-- carry `user:pass@`, and never the token) and the topic. Off: the guard's reason.
CREATE TABLE engine_push_state (
    id BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (id),
    enabled BOOLEAN NOT NULL,
    host TEXT,
    topic TEXT,
    live BOOLEAN NOT NULL,
    reason TEXT,
    recorded_at TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT engine_push_state_shape CHECK (
        (enabled AND host IS NOT NULL AND topic IS NOT NULL AND reason IS NULL)
        OR (NOT enabled AND host IS NULL AND topic IS NULL AND reason IS NOT NULL AND NOT live)
    )
);

-- One row per test push asked for. `done_at` is set when a dispatcher claims it, so a second pass
-- or dispatcher never sends it again; `sent` and `detail` are what came of it, NULL until recorded.
CREATE TABLE engine_push_tests (
    id UUID PRIMARY KEY,
    requested_at TIMESTAMPTZ(3) NOT NULL,
    requested_by INT4,
    done_at TIMESTAMPTZ(3),
    sent BOOLEAN,
    detail TEXT,
    CONSTRAINT engine_push_tests_detail_check CHECK (char_length(detail) <= 500)
);

-- At most one request waits: a second ask while one waits gets that one back.
CREATE UNIQUE INDEX engine_push_tests_one_pending ON engine_push_tests ((TRUE)) WHERE done_at IS NULL;
CREATE INDEX engine_push_tests_by_time ON engine_push_tests (requested_at);

-- A test push is recorded in `pushes` as kind 5, which the good-news cap does not count.
ALTER TABLE pushes DROP CONSTRAINT pushes_kind_check;
ALTER TABLE pushes ADD CONSTRAINT pushes_kind_check CHECK (kind BETWEEN 1 AND 5);
