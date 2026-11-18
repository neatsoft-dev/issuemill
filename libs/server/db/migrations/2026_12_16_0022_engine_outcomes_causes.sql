-- spy4x/ringmaster#448: the old engine's runs gained a `cause`, its issue links a `title`, its
-- projects a weight and a focus date in `project_priorities`, and its `v_goal` counts how each day's
-- lead runs ended. Ported as 0005 ports the other views (its comment says how the dialects differ).

ALTER TABLE engine_runs ADD COLUMN cause TEXT;
ALTER TABLE engine_issue_links ADD COLUMN title TEXT;

-- `focus_until` stays TEXT: the mirror keeps the old engine's text exactly.
CREATE TABLE engine_project_priorities (
    project TEXT PRIMARY KEY,
    weight INT4 NOT NULL CHECK (weight BETWEEN 0 AND 10),
    focus_until TEXT,
    updated_at TIMESTAMPTZ(3) NOT NULL
);

DROP VIEW v_goal;

-- A lead run is `handed` when it parked with a non-empty `merge` array; any other run's outcome is
-- its status. `jsonb_array_length` raises on a non-array and SQL does not promise the order of
-- `AND`, so the CASE guards it.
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
lead_runs AS (
  SELECT engine_local_day(started_at) AS day,
    CASE WHEN status = 'parked' AND CASE WHEN jsonb_typeof(result->'merge') = 'array'
        THEN jsonb_array_length(result->'merge') ELSE 0 END > 0
      THEN 'handed' ELSE status END AS outcome
  FROM engine_runs WHERE parent IS NULL AND mode = 3),
outcomes AS (
  SELECT day, COUNT(*) FILTER (WHERE outcome = 'done') AS runs_done,
    COUNT(*) FILTER (WHERE outcome = 'handed') AS runs_handed,
    COUNT(*) FILTER (WHERE outcome = 'parked') AS runs_parked,
    COUNT(*) FILTER (WHERE outcome = 'waiting') AS runs_waiting,
    COUNT(*) FILTER (WHERE outcome = 'blocked') AS runs_blocked
  FROM lead_runs GROUP BY 1),
days AS (
  SELECT day FROM done UNION SELECT day FROM spend UNION SELECT day FROM rounds
  UNION SELECT day FROM reverts UNION SELECT day FROM red
  UNION SELECT day FROM outcomes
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
  COALESCE(red.red_main, 0) AS red_main,
  COALESCE(outcomes.runs_done, 0) AS runs_done, COALESCE(outcomes.runs_handed, 0) AS runs_handed,
  COALESCE(outcomes.runs_parked, 0) AS runs_parked,
  COALESCE(outcomes.runs_waiting, 0) AS runs_waiting,
  COALESCE(outcomes.runs_blocked, 0) AS runs_blocked
FROM days
LEFT JOIN done ON done.day = days.day
LEFT JOIN spend ON spend.day = days.day
LEFT JOIN rounds ON rounds.day = days.day
LEFT JOIN reverts ON reverts.day = days.day
LEFT JOIN red ON red.day = days.day
LEFT JOIN outcomes ON outcomes.day = days.day
LEFT JOIN v_output o ON o.day = days.day AND o.kind = 'headless'
WHERE days.day IS NOT NULL
ORDER BY days.day DESC;
