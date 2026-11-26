-- spy4x/ringmaster-next#269: the dispatcher's trouble pushes (docs/engine-queue.md, "Trouble
-- pushes") remember what they sent, so a push goes out once a day or once per condition. A key is
-- written only once its push was sent. `engine_meta` stays the mirror of the old engine's keys.

CREATE TABLE tick_push_marks (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
