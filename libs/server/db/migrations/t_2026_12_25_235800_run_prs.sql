-- One row per new-engine run and pull request it names, in `result.prs` (strings) or
-- `result.merge` (objects with `pr`), whatever the run's status, so Limits counts the merged PRs
-- of parked runs too (spy4x/issuemill#2382). Only `https://github.com/owner/repo/pull/n` and
-- `owner/repo#n` count. The text is a run's, so it is untrusted: at most 250 characters, so a
-- repository fits an index key, and a number of at most 9 digits, so it fits INT4.
CREATE VIEW v_run_prs AS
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
CROSS JOIN LATERAL regexp_match(trim(pr), '^(?:https://github\.com/([^/#[:space:]]+/[^/#[:space:]]+)/pull/|([^/#[:space:]]+/[^/#[:space:]]+)#)([0-9]{1,9})$') AS found(part)
WHERE length(pr) <= 250 AND part IS NOT NULL;
