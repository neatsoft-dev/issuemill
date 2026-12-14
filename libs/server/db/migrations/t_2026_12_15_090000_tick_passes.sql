-- spy4x/issuemill#1072: one summary row per tick pass (docs/engine-queue.md, "One pass"), and
-- `tick_decisions` keeps only what something reads. A live project's `skipped` row, about 99% of
-- the table and read by nothing, is no longer written; a planning refusal (`issue` NULL, reason
-- `planning ...`) and every shadow project's row stay. The tick deletes both tables' rows older
-- than 30 days on each pass.
CREATE TABLE IF NOT EXISTS tick_passes (
    tick_id UUID PRIMARY KEY,
    -- The pass's start, before its GitHub reads.
    started_at TIMESTAMPTZ(3) NOT NULL,
    -- From the start to the summary's write, just before the pass commits.
    duration_ms INTEGER NOT NULL,
    -- The pass's decisions counted by kind, `tick_decisions.kind` as the key: {"2": 760, ...}.
    -- The skipped ones count too, though a live project's are no row.
    counts JSONB NOT NULL,
    -- Why the pass stopped or held, NULL when it ran to the end.
    stop TEXT
);

-- The skipped rows the tick no longer writes: a live project's, or one of no project, except a
-- planning refusal (`planRefusal`'s two reasons).
DELETE FROM tick_decisions
 WHERE kind = 2
   AND (project IS NULL OR project IN (SELECT project FROM queue_projects WHERE NOT shadow))
   AND NOT (issue IS NULL AND (reason LIKE 'planning %: its repository % is no owner/name'
     OR reason LIKE 'planning %: its candidate % is no issue of %'));

DELETE FROM tick_decisions WHERE at < now() - INTERVAL '30 days';
