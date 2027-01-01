-- A completed run's reporting facts, without its name, activity, result or transcript.
CREATE TABLE retained_runs (
    id UUID PRIMARY KEY,
    issue TEXT,
    cwd TEXT NOT NULL,
    account TEXT NOT NULL,
    mode INT2 NOT NULL,
    status INT2 NOT NULL,
    provider INT2 NOT NULL,
    started_at TIMESTAMPTZ(3) NOT NULL,
    ended_at TIMESTAMPTZ(3) NOT NULL,
    cost_micros INT8,
    estimate_micros INT8 NOT NULL,
    cause TEXT,
    is_chat BOOLEAN NOT NULL,
    has_merge BOOLEAN NOT NULL
);

CREATE TABLE retained_run_prs (
    run_id UUID NOT NULL REFERENCES retained_runs (id) ON DELETE CASCADE,
    repo TEXT NOT NULL,
    number INT4 NOT NULL,
    PRIMARY KEY (run_id, repo, number)
);

-- Live data wins during the handover. A parked run with any nonempty merge array was handed
-- off even when the array names no valid PR.
CREATE VIEW v_run_reports AS
SELECT id, issue, cwd, account, mode, status, provider, started_at, ended_at, cost_micros,
  estimate_micros, cause, name = 'chat' AS is_chat,
  CASE WHEN jsonb_typeof(result->'merge') = 'array'
    THEN jsonb_array_length(result->'merge') > 0 ELSE false END AS has_merge
FROM runs
UNION ALL
SELECT h.* FROM retained_runs h WHERE NOT EXISTS (SELECT 1 FROM runs r WHERE r.id = h.id);

-- A session is a headless run of either engine: the mirror's `engine_runs` or the new engine's
-- `runs`, which has no parent column.
CREATE OR REPLACE VIEW v_session_kind AS
SELECT s.id, COALESCE(s.parent_id, r.parent::TEXT) AS parent_id, COALESCE(o.id, r.id) AS run_id,
  CASE WHEN s.is_subagent THEN 'subagent' WHEN COALESCE(o.id, r.id) IS NOT NULL THEN 'headless'
    ELSE 'interactive' END AS kind
FROM engine_sessions s LEFT JOIN engine_runs r ON r.id::TEXT = s.id
LEFT JOIN v_run_reports o ON o.id::TEXT = s.id;

-- One row per new-engine run and pull request it names, in `result.prs` (strings) or
-- `result.merge` (objects with `pr`), whatever the run's status, so Limits counts the merged PRs
-- of parked runs too (spy4x/issuemill#2382). Only `https://github.com/owner/repo/pull/n` and
-- `owner/repo#n` count. The text is a run's, so it is untrusted: at most 250 characters, so a
-- repository fits an index key, and a number of at most 9 digits, so it fits INT4.
CREATE OR REPLACE VIEW v_run_prs AS
SELECT run_id, account, ended_at, COALESCE(part[1], part[2]) AS repo, part[3]::INT4 AS number
FROM (
  SELECT o.id AS run_id, o.account, o.ended_at, e #>> '{}' AS pr FROM runs o
  CROSS JOIN jsonb_array_elements(CASE WHEN jsonb_typeof(o.result->'prs') = 'array'
    THEN o.result->'prs' ELSE '[]' END) e
  WHERE jsonb_typeof(e) = 'string'
  UNION ALL
  SELECT o.id, o.account, o.ended_at, m->>'pr' FROM runs o
  CROSS JOIN jsonb_array_elements(CASE WHEN jsonb_typeof(o.result->'merge') = 'array'
    THEN o.result->'merge' ELSE '[]' END) m) named
CROSS JOIN LATERAL regexp_match(trim(pr), '^(?:https://github\.com/([^/#[:space:]]+/[^/#[:space:]]+)/pull/|([^/#[:space:]]+/[^/#[:space:]]+)#)([0-9]{1,9})$', 'i') AS found(part)
WHERE length(pr) <= 250 AND part IS NOT NULL
UNION ALL
SELECT p.run_id, h.account, h.ended_at, p.repo, p.number
FROM retained_run_prs p JOIN retained_runs h ON h.id = p.run_id
WHERE NOT EXISTS (SELECT 1 FROM runs r WHERE r.id = h.id);

-- The caller locks the completed run and deletes it in the same transaction. No expiry job
-- runs here. Repeating the copy, even after the run is gone, adds nothing.
CREATE FUNCTION retain_run_report(target UUID) RETURNS void LANGUAGE SQL AS $$
  INSERT INTO retained_runs
  SELECT * FROM v_run_reports WHERE id = target AND ended_at IS NOT NULL
  ON CONFLICT DO NOTHING;

  INSERT INTO retained_run_prs
  SELECT DISTINCT ON (lower(repo), number) run_id, repo, number FROM v_run_prs
  WHERE run_id = target AND ended_at IS NOT NULL
    AND repo COLLATE "C" ~ '^\w[\w.-]*/[\w.-]+$' AND number > 0
  ORDER BY lower(repo), number, repo COLLATE "C"
  ON CONFLICT DO NOTHING;
$$;

CREATE OR REPLACE VIEW v_own_prs AS
SELECT lower(r.issue) AS issue, 'https://github.com/' || lower(p.repo) || '/pull/' || p.number AS url
FROM v_run_prs p JOIN v_run_reports r ON r.id = p.run_id
UNION
SELECT lower(q.issue), lower(regexp_replace(trim(m->>'pr'), '^([^/#[:space:]]+/[^/#[:space:]]+)#([0-9]+)$',
  'https://github.com/\1/pull/\2'))
FROM queue_items q
CROSS JOIN jsonb_array_elements(CASE WHEN jsonb_typeof(q.merges) = 'array'
  THEN q.merges ELSE '[]' END) m
WHERE m->>'pr' IS NOT NULL;

CREATE OR REPLACE VIEW v_output AS
WITH
either_runs AS (SELECT id::TEXT AS id FROM engine_runs UNION SELECT id::TEXT FROM v_run_reports),
run_costs AS (
  SELECT id::TEXT AS id, engine_local_day(started_at) AS day,
    COALESCE(cost_micros, estimate_micros) AS cost_micros
  FROM v_run_reports WHERE provider IN (2, 3)),
calls AS (
  SELECT engine_local_day(a.at) AS day,
    CASE WHEN r.id IS NULL THEN 'interactive' ELSE 'headless' END AS kind,
    a.session_id, a.at, a.message_id, a.cost_micros
  FROM engine_api_calls a
  LEFT JOIN either_runs r ON r.id = split_part(a.session_id, ':', 1)
  WHERE NOT EXISTS (SELECT 1 FROM run_costs c WHERE c.id = r.id)),
spend AS (
  SELECT day, kind, SUM(cost_micros)::FLOAT8 / 1e6 AS cost_usd FROM (
    SELECT day, kind, cost_micros FROM calls
    UNION ALL
    SELECT day, 'headless', cost_micros FROM run_costs) costs
  GROUP BY 1, 2),
starts AS (
  SELECT day, kind, SUM(cost_micros)::FLOAT8 / 1e6 AS start_cost_usd FROM (
    SELECT day, kind, cost_micros,
      ROW_NUMBER() OVER (PARTITION BY session_id ORDER BY at, message_id COLLATE "C") AS n
    FROM calls WHERE strpos(session_id, ':') = 0) first_calls
  WHERE n = 1 GROUP BY 1, 2),
creator AS (
  SELECT url, split_part(session_id, ':', 1) AS root,
    ROW_NUMBER() OVER (PARTITION BY url ORDER BY at, session_id COLLATE "C") AS n
  FROM engine_session_prs),
prs AS (
  SELECT min(p.merged_at) AS merged_at, max(p.additions + p.deletions) AS changed_lines,
    bool_or(r.id IS NOT NULL OR x.url IS NOT NULL) AS headless
  FROM engine_pr_stats p LEFT JOIN creator c ON c.url = p.url AND c.n = 1
  LEFT JOIN either_runs r ON r.id = c.root
  LEFT JOIN (SELECT DISTINCT url FROM v_own_prs) x ON x.url = lower(p.url)
  WHERE p.state = 'MERGED' AND (c.url IS NOT NULL OR x.url IS NOT NULL)
  GROUP BY COALESCE(p.merge_commit, lower(p.repo)), p.number),
merged AS (
  SELECT engine_local_day(merged_at) AS day,
    CASE WHEN headless THEN 'headless' ELSE 'interactive' END AS kind,
    COUNT(*) AS merged_prs, SUM(changed_lines) AS changed_lines
  FROM prs GROUP BY 1, 2),
held AS MATERIALIZED (
  SELECT lower(l.to_issue) AS issue
  FROM engine_issue_links l JOIN engine_queue d ON lower(d.issue) = lower(l.from_issue)
  WHERE l.kind = 'blocked_by' AND d.status <> 'dropped'
  UNION
  SELECT lower(l.to_issue)
  FROM issue_links l JOIN queue_items d ON lower(d.issue) = lower(l.from_issue)
  WHERE l.kind = 'blocked_by' AND d.status <> 3),
steps AS MATERIALIZED (
  SELECT lower(from_issue) AS issue FROM engine_issue_links WHERE kind = 'step_of'
  UNION SELECT lower(to_issue) FROM engine_issue_links WHERE kind = 'step_of'),
done AS (
  SELECT m.day, h.issue IS NOT NULL AS held, s.issue IS NOT NULL AS step
  FROM v_goal_merged_issues m
  LEFT JOIN held h ON h.issue = lower(m.issue)
  LEFT JOIN steps s ON s.issue = lower(m.issue)),
parts AS (
  SELECT day, 'headless' AS kind, COUNT(*) FILTER (WHERE NOT held) AS features_done,
    SUM(step::INT4) AS steps_done, SUM((held AND NOT step)::INT4) AS dependencies_done
  FROM done GROUP BY 1),
keys AS (
  SELECT day, kind FROM spend UNION SELECT day, kind FROM merged
  UNION SELECT day, kind FROM parts)
SELECT k.day, k.kind, COALESCE(s.cost_usd, 0) AS cost_usd,
  COALESCE(m.merged_prs, 0) AS merged_prs, COALESCE(m.changed_lines, 0) AS changed_lines,
  CASE WHEN m.merged_prs > 0 THEN engine_round(COALESCE(s.cost_usd, 0) / m.merged_prs, 2)
    END AS cost_per_pr,
  CASE WHEN k.kind = 'headless' THEN COALESCE(p.features_done, 0) END AS features_done,
  COALESCE(st.start_cost_usd, 0) AS start_cost_usd,
  CASE WHEN k.kind = 'headless' THEN COALESCE(p.steps_done, 0) END AS steps_done,
  CASE WHEN k.kind = 'headless' THEN COALESCE(p.dependencies_done, 0) END AS dependencies_done
FROM keys k
LEFT JOIN spend s ON s.day = k.day AND s.kind = k.kind
LEFT JOIN merged m ON m.day = k.day AND m.kind = k.kind
LEFT JOIN starts st ON st.day = k.day AND st.kind = k.kind
LEFT JOIN parts p ON p.day = k.day AND p.kind = k.kind
WHERE k.day IS NOT NULL
ORDER BY k.day DESC, k.kind;

CREATE OR REPLACE VIEW v_goal AS
WITH
done AS (SELECT day, merged_issues FROM v_goal_merged),
own_runs AS (
  SELECT o.* FROM v_run_reports o WHERE NOT EXISTS (SELECT 1 FROM engine_runs r WHERE r.id = o.id)),
spend AS (
  SELECT engine_local_day(started_at) AS day, SUM(cost_micros)::FLOAT8 / 1e6 AS cost_usd FROM (
    SELECT started_at, cost_micros FROM engine_runs
    UNION ALL
    SELECT started_at, COALESCE(cost_micros, estimate_micros) FROM own_runs) u
  GROUP BY 1),
rounds AS (
  SELECT engine_local_day(started_at) AS day, SUM(review_rounds) AS rounds, SUM(prs) AS prs
  FROM v_sessions WHERE kind = 'headless' GROUP BY 1),
reverts AS (
  SELECT engine_local_day(merged_at) AS day, COUNT(*) AS reverts
  FROM engine_pr_stats WHERE state = 'MERGED' AND title ILIKE 'revert%' GROUP BY 1),
red AS (
  SELECT engine_local_day(merged_at) AS day, COUNT(*)::NUMERIC AS red_main FROM (
    SELECT merged_at, main_ci,
      LAG(main_ci) OVER (PARTITION BY repo ORDER BY merged_at, url COLLATE "C") AS before
    FROM v_pr_stats
    WHERE state = 'MERGED' AND merged_at IS NOT NULL
      AND main_ci IN ('success', 'failure', 'error')) settled
  WHERE main_ci IN ('failure', 'error') AND (before IS NULL OR before = 'success')
  GROUP BY 1),
lead_runs AS (
  SELECT engine_local_day(started_at) AS day,
    CASE WHEN status = 'parked' AND has_merge
      THEN 'handed' ELSE status END AS outcome
  FROM (
    SELECT started_at, status, CASE WHEN jsonb_typeof(result->'merge') = 'array'
      THEN jsonb_array_length(result->'merge') > 0 ELSE false END AS has_merge
    FROM engine_runs WHERE parent IS NULL AND mode = 3
    UNION ALL
    -- `runs.status` by its code, as `STATUS_NAMES` in libs/server/engine-runs/run.ts names it.
    SELECT started_at, (ARRAY['running', 'done', 'parked', 'blocked', 'waiting', 'failed',
      'timeout', 'budget', 'turns', 'stopped'])[status], has_merge
    FROM own_runs WHERE mode = 3) u),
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
