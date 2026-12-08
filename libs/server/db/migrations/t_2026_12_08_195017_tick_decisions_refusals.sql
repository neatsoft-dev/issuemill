-- spy4x/issuemill#559: the tick looks up whether a planning refusal's project and reason already
-- have a `skipped` row (`unrecordedRefusals`, store.ts), and tick_decisions is never pruned, so
-- that lookup read the whole table. Only the rows it can match are indexed. `reason` comes first:
-- the lookup's `project IS NOT DISTINCT FROM` is no index condition, and a refusal's reason names
-- its repository, so the reason alone finds the row and the project is read from the index.
CREATE INDEX IF NOT EXISTS tick_decisions_refusals ON tick_decisions (reason, project)
    WHERE kind = 2 AND issue IS NULL;
