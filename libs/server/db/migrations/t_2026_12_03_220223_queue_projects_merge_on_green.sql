-- spy4x/ringmaster#645: a safe first night. Per project, whether merge on green merges its green,
-- gate-passed pull requests at all (libs/server/engine-queue/merge-green.ts, docs/engine-queue.md
-- "Merge on green"). A new project starts with it off, so its first PR waits for the person.
ALTER TABLE queue_projects
    ADD COLUMN merge_on_green BOOLEAN NOT NULL DEFAULT FALSE;

-- Every project that exists now keeps merging as before: its row, or a new one that stays in shadow
-- mode as no row is. A fresh database has no project yet, so its rows keep the careful default.
INSERT INTO queue_projects (project, updated_at, merge_on_green)
SELECT name, now(), TRUE
FROM (SELECT name FROM engine_projects UNION SELECT name FROM projects_added) p
ON CONFLICT (project) DO UPDATE SET merge_on_green = TRUE;

UPDATE queue_projects SET merge_on_green = TRUE
WHERE EXISTS (SELECT 1 FROM engine_projects) OR EXISTS (SELECT 1 FROM projects_added);
