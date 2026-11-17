-- spy4x/ringmaster#360: the old engine's `pr_stats` gained a PR's title, its merge commit and the
-- CI state of that commit on the default branch (spy4x/ringmaster#213), the view `v_red_main`,
-- and a `v_goal` that counts reverts from merged PR titles and adds `red_main` as its last column.
-- Ported as 0005 ports the other views (its comment says how the dialects differ). The import does
-- not fill the new columns yet (spy4x/ringmaster#367); the mirror's views read them as they are.

ALTER TABLE engine_pr_stats ADD COLUMN title TEXT;
ALTER TABLE engine_pr_stats ADD COLUMN merge_commit TEXT;
ALTER TABLE engine_pr_stats ADD COLUMN main_ci TEXT;

-- Merges whose commit broke the default branch, per day and repository, with their PRs in merge
-- order. COLLATE "C" sorts the URLs byte by byte, as SQLite does.
CREATE VIEW v_red_main AS
SELECT engine_local_day(merged_at) AS day, repo, COUNT(*) AS red_merges,
  string_agg(url, ',' ORDER BY merged_at, url COLLATE "C") AS prs
FROM engine_pr_stats
WHERE state = 'MERGED' AND main_ci IN ('failure', 'error') AND merged_at IS NOT NULL
GROUP BY 1, 2
ORDER BY day DESC, repo;

DROP VIEW v_goal;

CREATE VIEW v_goal AS
WITH
done AS (
  SELECT engine_local_day(updated_at) AS day, COUNT(*) AS merged_issues
  FROM engine_queue WHERE status = 'done' GROUP BY 1),
spend AS (
  SELECT engine_local_day(started_at) AS day, SUM(cost_micros)::FLOAT8 / 1e6 AS cost_usd
  FROM engine_runs GROUP BY 1),
rounds AS (
  SELECT engine_local_day(started_at) AS day, SUM(review_rounds) AS rounds, SUM(prs) AS prs
  FROM v_sessions WHERE kind = 'headless' GROUP BY 1),
reverts AS (
  SELECT engine_local_day(merged_at) AS day, COUNT(*) AS reverts
  FROM engine_pr_stats WHERE state = 'MERGED' AND title ILIKE 'revert%' GROUP BY 1),
red AS (SELECT day, SUM(red_merges) AS red_main FROM v_red_main GROUP BY 1),
days AS (
  SELECT day FROM done UNION SELECT day FROM spend UNION SELECT day FROM rounds
  UNION SELECT day FROM reverts UNION SELECT day FROM red
  UNION SELECT day FROM v_output WHERE kind = 'headless')
SELECT days.day, COALESCE(done.merged_issues, 0) AS merged_issues,
  COALESCE(spend.cost_usd, 0) AS cost_usd,
  CASE WHEN spend.cost_usd > 0
    THEN engine_round(COALESCE(done.merged_issues, 0) / spend.cost_usd, 4)
    END AS issues_per_dollar,
  COALESCE(reverts.reverts, 0) AS reverts,
  CASE WHEN rounds.prs > 0 THEN engine_round(rounds.rounds::FLOAT8 / rounds.prs::FLOAT8, 2)
    END AS reviewer_rounds_per_pr,
  COALESCE(o.merged_prs, 0) AS merged_prs, COALESCE(o.changed_lines, 0) AS changed_lines,
  CASE WHEN o.merged_prs > 0 THEN engine_round(COALESCE(spend.cost_usd, 0) / o.merged_prs, 2)
    END AS cost_per_pr,
  COALESCE(o.features_done, 0) AS features_done, COALESCE(o.start_cost_usd, 0) AS start_cost_usd,
  COALESCE(red.red_main, 0) AS red_main
FROM days
LEFT JOIN done ON done.day = days.day
LEFT JOIN spend ON spend.day = days.day
LEFT JOIN rounds ON rounds.day = days.day
LEFT JOIN reverts ON reverts.day = days.day
LEFT JOIN red ON red.day = days.day
LEFT JOIN v_output o ON o.day = days.day AND o.kind = 'headless'
WHERE days.day IS NOT NULL
ORDER BY days.day DESC;
