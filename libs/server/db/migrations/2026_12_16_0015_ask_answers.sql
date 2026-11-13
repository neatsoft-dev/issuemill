-- spy4x/ringmaster#200: answers to what Now's "Needs you" lists (docs/engine-asks.md). The rows
-- themselves are the mirrored `engine_asks` and `engine_queue`, which the mirror deletes and
-- rewrites, and the old engine must never see an answer before the handover, so the answers live
-- in a table of this instance with no foreign key to either.

CREATE TABLE ask_answers (
    -- UUID version 7, made by the application.
    id UUID PRIMARY KEY,
    -- The row it answers: an ask's `engine_asks.id`, or a blocked queue item's issue and the
    -- `engine_queue.updated_at` it was blocked at, so a later block of the same item is a new row.
    ask_id UUID,
    issue TEXT,
    blocked_since TIMESTAMPTZ(3),
    -- `answer` for a decision's answer, `done` for Mark done.
    kind TEXT NOT NULL,
    -- The decision's chosen option, its index and its label at the time; NULL for a note alone.
    option_index INT4,
    option_label TEXT,
    -- The owner's note, NULL when none: at most 2000 characters, the old engine's cap.
    note TEXT,
    -- The id of the account that answered. No foreign key, like every engine table; the audit
    -- row keeps who and when too.
    answered_by INT4 NOT NULL,
    answered_at TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
    -- When Undo took it back; NULL while it stands.
    undone_at TIMESTAMPTZ(3),
    CONSTRAINT ask_answers_row_check CHECK (
        (ask_id IS NOT NULL AND issue IS NULL AND blocked_since IS NULL)
        OR (ask_id IS NULL AND issue IS NOT NULL AND blocked_since IS NOT NULL)
    ),
    CONSTRAINT ask_answers_kind_check CHECK (kind IN ('answer', 'done')),
    CONSTRAINT ask_answers_option_check CHECK (
        (option_index IS NULL) = (option_label IS NULL) AND (kind = 'answer' OR option_index IS NULL)
    ),
    CONSTRAINT ask_answers_note_check CHECK (char_length(note) BETWEEN 1 AND 2000)
);

-- At most one answer per row that is not undone: a second answer, or two at once, conflicts.
CREATE UNIQUE INDEX ask_answers_live_ask ON ask_answers (ask_id)
    WHERE undone_at IS NULL AND ask_id IS NOT NULL;
CREATE UNIQUE INDEX ask_answers_live_blocked ON ask_answers (issue, blocked_since)
    WHERE undone_at IS NULL AND issue IS NOT NULL;
