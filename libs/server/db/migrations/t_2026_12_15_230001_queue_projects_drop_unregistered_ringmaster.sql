-- spy4x/issuemill#873: t_2026_12_03_161224_queue_projects_required_checks.sql gave the owner's
-- `ringmaster` project a row with its two Woodpecker checks on every database, so a fresh one
-- lists checks for a project nobody registered there. Drop that row unless a registry names the
-- project; an installation that registered `ringmaster` keeps its row and checks.
DELETE FROM queue_projects
WHERE project = 'ringmaster'
    AND NOT EXISTS (SELECT 1 FROM engine_projects WHERE name = 'ringmaster')
    AND NOT EXISTS (SELECT 1 FROM projects_added WHERE name = 'ringmaster');
