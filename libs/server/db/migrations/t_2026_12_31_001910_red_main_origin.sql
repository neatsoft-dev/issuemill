-- A dispatcher streak stays open when the project leaves Live. Only Live remembers failed checks.
ALTER TABLE tick_red_mains ADD COLUMN live BOOLEAN NOT NULL DEFAULT FALSE;
UPDATE tick_red_mains SET live = TRUE
WHERE failed <> '[]' OR split_part(repo, '/', 2) IN (SELECT project FROM queue_projects WHERE NOT shadow);
