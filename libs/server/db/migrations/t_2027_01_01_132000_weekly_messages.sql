-- Weekly messages: what shipped during the previous engine week, and up to ten low-priority ideas
-- for the owner to approve or skip (spy4x/issuemill#3442). Distinct from Seed's `weekly_digests`
-- email digest table.
CREATE TABLE weekly_messages (
    id UUID PRIMARY KEY,
    week_start DATE NOT NULL UNIQUE,
    week_end DATE NOT NULL,
    since TIMESTAMPTZ(3) NOT NULL,
    until TIMESTAMPTZ(3) NOT NULL,
    shipped JSONB NOT NULL,
    created_at TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
    pushed_at TIMESTAMPTZ(3)
);

CREATE INDEX weekly_messages_by_week ON weekly_messages (week_start DESC, id DESC);

CREATE TABLE weekly_message_ideas (
    id UUID PRIMARY KEY,
    message_id UUID NOT NULL REFERENCES weekly_messages (id) ON DELETE CASCADE,
    position INT2 NOT NULL CHECK (position >= 0),
    issue TEXT NOT NULL CHECK (issue ~ '^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+#[0-9]+$'),
    project TEXT NOT NULL,
    title TEXT NOT NULL,
    excerpt TEXT NOT NULL,
    url TEXT NOT NULL,
    priority TEXT NOT NULL CHECK (priority IN ('p4-low', 'p5-someday')),
    decision TEXT CHECK (decision IS NULL OR decision IN ('approve', 'skip')),
    decided_at TIMESTAMPTZ(3),
    decided_by INT4 REFERENCES users (id) ON DELETE SET NULL,
    skip_until TIMESTAMPTZ(3),
    sync_status TEXT CHECK (sync_status IS NULL OR sync_status IN ('pending', 'applied', 'failed')),
    sync_action TEXT CHECK (sync_action IS NULL OR sync_action IN ('approve', 'undo_approve')),
    sync_error TEXT,
    synced_at TIMESTAMPTZ(3),
    UNIQUE (message_id, issue),
    UNIQUE (message_id, position)
);

CREATE INDEX weekly_message_ideas_by_issue ON weekly_message_ideas (lower(issue), id DESC);
CREATE INDEX weekly_message_ideas_pending_sync
    ON weekly_message_ideas (id)
    WHERE sync_status = 'pending';
