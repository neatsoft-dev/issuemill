-- spy4x/ringmaster-next#275: each daily digest `engine:report --ntfy` makes, shadow mode included
-- (docs/engine-report.md, "What is stored"), as the old engine's `digests` table. The history pages
-- list them newest first.
CREATE TABLE digests (
    id UUID PRIMARY KEY,
    at TIMESTAMPTZ(3) NOT NULL,
    since TIMESTAMPTZ(3) NOT NULL,
    text TEXT NOT NULL,
    facts JSONB NOT NULL
);

CREATE INDEX digests_by_at ON digests (at DESC);
