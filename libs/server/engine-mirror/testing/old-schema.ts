/**
 * The old engine's DDL for the mirrored tables and the dashboard's views, as `sqlite3 .schema`
 * printed it from the live file on 2026-11-12, so tests build a SQLite database of the same shape.
 * `pr_stats`'s last three columns and `v_red_main` are the old engine's text since
 * spy4x/ringmaster#213 (its commit d791ad3). `runs.cause`, `issue_links.title`,
 * `project_priorities` and `v_goal` are as the live file printed them on 2026-11-18, `v_goal` with
 * the outcome counts of the old engine's commit 5d26551.
 *
 * @module
 */

/** Every mirrored table and every view, created on an empty SQLite database. */
export const OLD_ENGINE_DDL = `
CREATE TABLE runs (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  mode INTEGER NOT NULL,
  model TEXT NOT NULL,
  effort TEXT NOT NULL,
  cwd TEXT NOT NULL,
  parent TEXT,
  issue TEXT,
  deadline_sec INTEGER NOT NULL,
  budget_usd REAL NOT NULL,
  max_turns INTEGER NOT NULL,
  allow TEXT NOT NULL,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  status TEXT NOT NULL,
  activity TEXT,
  cost_micros INTEGER,
  turns INTEGER,
  result TEXT,
  events_offset INTEGER NOT NULL DEFAULT 0
, project TEXT, cause TEXT) STRICT;
CREATE TABLE events (
  run_id TEXT NOT NULL REFERENCES runs(id),
  at TEXT NOT NULL,
  kind TEXT NOT NULL,
  detail TEXT NOT NULL
) STRICT;
CREATE INDEX events_by_run ON events(run_id, at);
CREATE TABLE queue (
  issue TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  source TEXT NOT NULL,
  rank INTEGER NOT NULL,
  status TEXT NOT NULL,
  reason TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  lease_until TEXT,
  run_id TEXT,
  planned_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
, handoff TEXT, waits_on TEXT, exclusive INTEGER NOT NULL DEFAULT 0, merges TEXT, watches TEXT, merge_after INTEGER NOT NULL DEFAULT 0, merge_stopped INTEGER NOT NULL DEFAULT 0) STRICT;
CREATE TABLE projects (
  name TEXT PRIMARY KEY,
  repo TEXT NOT NULL,
  added_at TEXT NOT NULL,
  position INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS "project_limits" (
  project TEXT PRIMARY KEY,
  max_leads INTEGER NOT NULL CHECK (max_leads >= 0),
  updated_at TEXT NOT NULL
) STRICT;
CREATE TABLE project_priorities (
  project TEXT PRIMARY KEY,
  weight INTEGER NOT NULL CHECK (weight BETWEEN 0 AND 10),
  focus_until TEXT,
  updated_at TEXT NOT NULL
) STRICT;
CREATE TABLE limit_changes (
  id TEXT PRIMARY KEY,
  project TEXT NOT NULL,
  old INTEGER NOT NULL,
  new INTEGER NOT NULL,
  at TEXT NOT NULL
) STRICT;
CREATE TABLE budget_changes (
  id TEXT PRIMARY KEY,
  old INTEGER NOT NULL,
  new INTEGER NOT NULL,
  at TEXT NOT NULL
) STRICT;
CREATE TABLE load_holds (
  at TEXT NOT NULL,
  signal TEXT NOT NULL,
  value REAL NOT NULL,
  lim REAL,
  let_through TEXT
) STRICT;
CREATE TABLE waiting (
  project TEXT NOT NULL,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  url TEXT NOT NULL,
  reason TEXT NOT NULL,
  author TEXT NOT NULL,
  since TEXT NOT NULL,
  PRIMARY KEY (project, url)
) STRICT;
CREATE TABLE waiting_checks (
  repo TEXT PRIMARY KEY,
  checked_at TEXT NOT NULL,
  error TEXT
) STRICT;
CREATE TABLE asks (
  id TEXT PRIMARY KEY,
  project TEXT NOT NULL,
  issue TEXT,
  run_id TEXT,
  source TEXT NOT NULL,
  kind TEXT NOT NULL,
  question TEXT NOT NULL,
  options TEXT NOT NULL DEFAULT '[]',
  context TEXT NOT NULL DEFAULT '',
  url TEXT,
  created_at TEXT NOT NULL,
  answer TEXT,
  answered_at TEXT,
  closed_at TEXT,
  commented_at TEXT,
  UNIQUE (source, kind, question)
) STRICT;
CREATE INDEX asks_open ON asks(closed_at, created_at);
CREATE TABLE issue_links (
  from_issue TEXT NOT NULL,
  to_issue TEXT NOT NULL,
  kind TEXT NOT NULL,
  open INTEGER,
  seen_at TEXT NOT NULL, title TEXT,
  PRIMARY KEY (from_issue, to_issue, kind)
) STRICT;
CREATE TABLE lessons (
  id TEXT PRIMARY KEY,
  run_id TEXT,
  at TEXT NOT NULL,
  kind TEXT NOT NULL,
  minutes REAL,
  tokens INTEGER,
  detail TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  closed_reason TEXT
) STRICT;
CREATE TABLE pushes (
  id TEXT PRIMARY KEY,
  at TEXT NOT NULL,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  run_id TEXT
) STRICT;
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
CREATE TABLE red_mains (
  repo TEXT PRIMARY KEY,
  pipeline INTEGER NOT NULL,
  issue TEXT,
  alerted INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE TABLE releases (
  id INTEGER PRIMARY KEY,
  source TEXT NOT NULL UNIQUE,
  repo TEXT NOT NULL,
  issue TEXT NOT NULL,
  level TEXT NOT NULL,
  recipe TEXT NOT NULL,
  version TEXT,
  stage TEXT NOT NULL,
  pr TEXT,
  head TEXT,
  bump TEXT,
  merge_commit TEXT,
  tag TEXT,
  pipeline TEXT,
  since TEXT,
  after TEXT,
  error TEXT,
  joined_to INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;
CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  transcript_session TEXT NOT NULL,
  parent_id TEXT,
  is_subagent INTEGER NOT NULL,
  agent_type TEXT,
  description TEXT,
  spawn_tool_use_id TEXT,
  project TEXT NOT NULL,
  cwd TEXT,
  git_branch TEXT,
  entrypoint TEXT,
  title TEXT,
  started_at TEXT,
  ended_at TEXT
) STRICT;
CREATE INDEX sessions_by_parent ON sessions(parent_id);
CREATE TABLE messages (
  uuid TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  at TEXT NOT NULL,
  role TEXT NOT NULL,
  message_id TEXT,
  model TEXT,
  text TEXT
) STRICT;
CREATE INDEX messages_by_session ON messages(session_id, at);
CREATE TABLE api_calls (
  message_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  at TEXT NOT NULL,
  model TEXT NOT NULL,
  input_tokens INTEGER NOT NULL,
  output_tokens INTEGER NOT NULL,
  cache_read_tokens INTEGER NOT NULL,
  cache_write_5m_tokens INTEGER NOT NULL,
  cache_write_1h_tokens INTEGER NOT NULL,
  cost_micros INTEGER
) STRICT;
CREATE INDEX api_calls_by_session ON api_calls(session_id);
CREATE INDEX api_calls_by_session_at ON api_calls(session_id, at);
CREATE TABLE tool_calls (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  name TEXT NOT NULL,
  input TEXT NOT NULL,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  duration_ms INTEGER,
  is_error INTEGER,
  output TEXT,
  resumed_agent_id TEXT
) STRICT;
CREATE INDEX tool_calls_by_session ON tool_calls(session_id);
CREATE TABLE transcript_files (
  path TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  offset INTEGER NOT NULL,
  mtime_ms REAL NOT NULL
) STRICT;
CREATE TABLE pr_stats (
  url TEXT PRIMARY KEY,
  repo TEXT NOT NULL,
  number INTEGER NOT NULL,
  state TEXT,
  merged_at TEXT,
  additions INTEGER,
  deletions INTEGER,
  checked_at TEXT NOT NULL,
  title TEXT,
  merge_commit TEXT,
  main_ci TEXT
) STRICT;
CREATE TABLE session_prs (
  session_id TEXT NOT NULL,
  url TEXT NOT NULL,
  repo TEXT,
  number INTEGER,
  at TEXT NOT NULL,
  PRIMARY KEY (session_id, url)
) STRICT;
CREATE VIEW v_session_kind AS
SELECT s.id, COALESCE(s.parent_id, r.parent) AS parent_id, r.id AS run_id,
  CASE WHEN s.is_subagent THEN 'subagent' WHEN r.id IS NOT NULL THEN 'headless'
    ELSE 'interactive' END AS kind
FROM sessions s LEFT JOIN runs r ON r.id = s.id;
CREATE VIEW v_sessions AS
WITH
calls AS (
  SELECT session_id, SUM(input_tokens) AS input_tokens, SUM(output_tokens) AS output_tokens,
    SUM(cache_read_tokens) AS cache_read_tokens,
    SUM(cache_write_5m_tokens + cache_write_1h_tokens) AS cache_write_tokens,
    SUM(cost_micros) AS cost_micros, SUM(cost_micros IS NULL) AS unpriced_calls,
    group_concat(DISTINCT model) AS models
  FROM api_calls GROUP BY session_id),
top_model AS (
  SELECT session_id, model,
    ROW_NUMBER() OVER (PARTITION BY session_id ORDER BY COUNT(*) DESC, model) AS n
  FROM api_calls GROUP BY session_id, model),
tools AS (
  SELECT session_id, COUNT(*) AS tool_calls, SUM(COALESCE(is_error, 0)) AS tool_errors,
    ROUND(SUM(CASE WHEN name = 'Bash' AND (json_extract(input, '$.command') LIKE '%gh pr checks%' OR json_extract(input, '$.command') LIKE '%gh run watch%' OR json_extract(input, '$.command') LIKE '%--watch%' OR json_extract(input, '$.command') LIKE '%woodpecker%') THEN COALESCE(duration_ms, 0) ELSE 0 END)
      / 1000.0, 1) AS ci_wait_sec,
    SUM((name = 'Agent' AND ltrim(COALESCE(output, ''), char(32, 9, 10, 13))
  LIKE 'Agent terminated early due to an API error%') AND json_extract(input, '$.subagent_type') = 'implementer-xhigh') AS xhigh_restarts,
    SUM((name = 'Agent' AND ltrim(COALESCE(output, ''), char(32, 9, 10, 13))
  LIKE 'Agent terminated early due to an API error%') AND json_extract(input, '$.subagent_type') LIKE 'implementer%'
      AND json_extract(input, '$.subagent_type') != 'implementer-xhigh') AS implementer_restarts
  FROM tool_calls GROUP BY session_id),
resumed AS (
  SELECT t.session_id,
    SUM(a.agent_type IN ('reviewer', 'design-reviewer')) AS reviewer_resumes,
    SUM(a.agent_type LIKE 'implementer%') AS implementer_resumes
  FROM tool_calls t
  JOIN sessions s ON s.id = t.session_id
  JOIN sessions a ON a.id = s.transcript_session || ':' || t.resumed_agent_id
  WHERE t.name = 'SendMessage' AND t.resumed_agent_id IS NOT NULL
  GROUP BY t.session_id),
spawned AS (
  SELECT parent_id AS session_id,
    SUM(agent_type IN ('reviewer', 'design-reviewer')) AS reviewer_spawns,
    SUM(agent_type = 'implementer-xhigh') AS xhigh_spawns,
    SUM(agent_type LIKE 'implementer%' AND agent_type != 'implementer-xhigh') AS implementer_spawns
  FROM sessions WHERE is_subagent = 1 GROUP BY parent_id),
prs AS (SELECT session_id, COUNT(DISTINCT url) AS prs FROM session_prs GROUP BY session_id)
SELECT s.id, k.parent_id, k.run_id, k.kind, s.agent_type, s.project, s.cwd, s.started_at,
  s.ended_at, ROUND((julianday(s.ended_at) - julianday(s.started_at)) * 86400) AS wall_sec,
  m.model, COALESCE(c.input_tokens, 0) AS input_tokens,
  COALESCE(c.output_tokens, 0) AS output_tokens,
  COALESCE(c.cache_read_tokens, 0) AS cache_read_tokens,
  COALESCE(c.cache_write_tokens, 0) AS cache_write_tokens,
  CASE WHEN c.session_id IS NULL THEN 0 ELSE c.cost_micros / 1e6 END AS cost_usd,
  COALESCE(t.tool_calls, 0) AS tool_calls, COALESCE(t.tool_errors, 0) AS tool_errors,
  COALESCE(sp.reviewer_spawns, 0) + COALESCE(r.reviewer_resumes, 0) AS review_rounds,
  COALESCE(t.ci_wait_sec, 0) AS ci_wait_sec,
  CASE WHEN k.kind = 'headless'
    THEN MAX(COALESCE(sp.xhigh_spawns, 0) - COALESCE(t.xhigh_restarts, 0), 0)
      + MAX(COALESCE(sp.implementer_spawns, 0) - 1 - COALESCE(t.implementer_restarts, 0), 0)
    ELSE COALESCE(sp.xhigh_spawns, 0) END + COALESCE(r.implementer_resumes, 0) AS rework,
  COALESCE(t.xhigh_restarts, 0) + COALESCE(t.implementer_restarts, 0) AS restarts,
  COALESCE(p.prs, 0) AS prs,
  s.title, s.description, s.git_branch, s.entrypoint, c.models,
  COALESCE(c.unpriced_calls, 0) AS unpriced_calls
FROM sessions s
JOIN v_session_kind k ON k.id = s.id
LEFT JOIN calls c ON c.session_id = s.id
LEFT JOIN top_model m ON m.session_id = s.id AND m.n = 1
LEFT JOIN tools t ON t.session_id = s.id
LEFT JOIN resumed r ON r.session_id = s.id
LEFT JOIN spawned sp ON sp.session_id = s.id
LEFT JOIN prs p ON p.session_id = s.id;
CREATE VIEW v_session_rollup AS
WITH RECURSIVE
own AS MATERIALIZED (SELECT id, cost_usd, wall_sec FROM v_sessions),
up(id, ancestor) AS (
  SELECT id, id FROM sessions
  UNION
  SELECT up.id, k.parent_id FROM up JOIN v_session_kind k ON k.id = up.ancestor
  WHERE k.parent_id IS NOT NULL),
tree AS (
  SELECT up.ancestor AS id, SUM(o.cost_usd) AS tree_cost_usd, SUM(o.wall_sec) AS tree_wall_sec,
    COUNT(*) - 1 AS descendants
  FROM up JOIN own o ON o.id = up.id GROUP BY up.ancestor)
SELECT o.id, o.cost_usd, o.wall_sec, t.tree_cost_usd, t.tree_wall_sec, t.descendants
FROM own o JOIN tree t ON t.id = o.id;
CREATE VIEW v_daily_spend AS
SELECT date(a.at, 'localtime') AS day, k.kind, COUNT(DISTINCT a.session_id) AS sessions,
  SUM(a.cost_micros) / 1e6 AS cost_usd
FROM api_calls a JOIN v_session_kind k ON k.id = a.session_id
GROUP BY 1, 2 ORDER BY 1 DESC, 2;
CREATE VIEW v_tool_stats AS
SELECT name AS tool, COUNT(*) AS calls, SUM(COALESCE(is_error, 0)) AS errors,
  ROUND(SUM(duration_ms) / 1000.0, 1) AS total_sec, ROUND(AVG(duration_ms) / 1000.0, 1) AS avg_sec,
  ROUND(MAX(duration_ms) / 1000.0, 1) AS max_sec
FROM tool_calls GROUP BY name ORDER BY total_sec DESC;
CREATE VIEW v_slow_steps AS
SELECT t.session_id, t.started_at AS at, t.name AS tool, s.project, r.id AS run_id,
  r.issue AS run_issue,
  substr(COALESCE(json_extract(input, '$.description'), json_extract(input, '$.command'),
    json_extract(input, '$.file_path'), json_extract(input, '$.pattern'),
    json_extract(input, '$.query'), json_extract(input, '$.url')), 1, 120) AS summary,
  ROUND(t.duration_ms / 1000.0, 1) AS sec, COALESCE(t.is_error, 0) AS is_error
FROM tool_calls t JOIN sessions s ON s.id = t.session_id
LEFT JOIN runs r ON r.id = s.transcript_session
WHERE t.duration_ms IS NOT NULL ORDER BY t.duration_ms DESC;
CREATE VIEW v_stalls AS
SELECT g.session_id, g.from_at, g.to_at, g.gap_sec, k.kind FROM (
  SELECT session_id, LAG(at) OVER w AS from_at, at AS to_at,
    ROUND((julianday(at) - julianday(LAG(at) OVER w)) * 86400) AS gap_sec
  FROM messages WINDOW w AS (PARTITION BY session_id ORDER BY at)) g
JOIN v_session_kind k ON k.id = g.session_id
WHERE g.gap_sec >= 600 ORDER BY g.gap_sec DESC;
CREATE VIEW v_ci_waits AS
WITH waits AS (
  SELECT t.session_id, k.kind, t.started_at AS at,
    COALESCE(t.duration_ms, (julianday(s.ended_at) - julianday(t.started_at)) * 86400000) AS ms,
    (SELECT a.message_id FROM api_calls a WHERE a.session_id = t.session_id AND a.at >= t.ended_at
      ORDER BY a.at LIMIT 1) AS next_call
  FROM tool_calls t JOIN sessions s ON s.id = t.session_id
  JOIN v_session_kind k ON k.id = t.session_id
  WHERE t.name = 'Bash' AND (json_extract(input, '$.command') LIKE '%gh pr checks%' OR json_extract(input, '$.command') LIKE '%gh run watch%' OR json_extract(input, '$.command') LIKE '%--watch%' OR json_extract(input, '$.command') LIKE '%woodpecker%'))
SELECT w.session_id, w.kind, w.at, ROUND(w.ms / 1000.0, 1) AS sec,
  CASE WHEN w.next_call IS NULL THEN 0 ELSE a.cost_micros / 1e6 END AS cost_usd
FROM waits w LEFT JOIN api_calls a ON a.message_id = w.next_call
WHERE w.ms > 0 ORDER BY w.ms DESC;
CREATE VIEW v_waste AS
WITH repeats AS (
  SELECT session_id, COUNT(*) - COUNT(DISTINCT name || char(0) || input) AS repeated_calls
  FROM tool_calls GROUP BY session_id)
SELECT s.id AS session_id, s.cost_usd, COALESCE(x.repeated_calls, 0) AS repeated_calls,
  s.tool_errors AS failed_calls, s.review_rounds, s.rework, s.restarts, s.ci_wait_sec,
  CASE WHEN s.prs > 0 THEN ROUND(s.cost_usd / s.prs, 2) END AS cost_per_pr,
  s.kind, s.started_at
FROM v_sessions s LEFT JOIN repeats x ON x.session_id = s.id
ORDER BY s.cost_usd DESC;
CREATE VIEW v_output AS
WITH
calls AS (
  SELECT date(a.at, 'localtime') AS day,
    CASE WHEN r.id IS NULL THEN 'interactive' ELSE 'headless' END AS kind,
    a.session_id, a.at, a.message_id, a.cost_micros
  FROM api_calls a LEFT JOIN runs r ON r.id = CASE WHEN instr(a.session_id, ':') > 0 THEN substr(a.session_id, 1, instr(a.session_id, ':') - 1)
    ELSE a.session_id END),
spend AS (SELECT day, kind, SUM(cost_micros) / 1e6 AS cost_usd FROM calls GROUP BY 1, 2),
starts AS (
  SELECT day, kind, SUM(cost_micros) / 1e6 AS start_cost_usd FROM (
    SELECT day, kind, cost_micros,
      ROW_NUMBER() OVER (PARTITION BY session_id ORDER BY at, message_id) AS n
    FROM calls WHERE instr(session_id, ':') = 0)
  WHERE n = 1 GROUP BY 1, 2),
creator AS (
  SELECT url, CASE WHEN instr(session_id, ':') > 0 THEN substr(session_id, 1, instr(session_id, ':') - 1)
    ELSE session_id END AS root,
    ROW_NUMBER() OVER (PARTITION BY url ORDER BY at, session_id) AS n
  FROM session_prs),
merged AS (
  SELECT date(p.merged_at, 'localtime') AS day,
    CASE WHEN r.id IS NULL THEN 'interactive' ELSE 'headless' END AS kind,
    COUNT(*) AS merged_prs, SUM(p.additions + p.deletions) AS changed_lines
  FROM pr_stats p JOIN creator c ON c.url = p.url AND c.n = 1
  LEFT JOIN runs r ON r.id = c.root
  WHERE p.state = 'MERGED' GROUP BY 1, 2),
features AS (
  SELECT date(q.updated_at, 'localtime') AS day, 'headless' AS kind, COUNT(*) AS features_done
  FROM queue q
  WHERE q.status = 'done'
    AND NOT EXISTS (
      SELECT 1 FROM issue_links l JOIN queue d ON d.issue = l.from_issue
      WHERE l.to_issue = q.issue AND l.kind = 'blocked_by' AND d.status != 'dropped')
  GROUP BY 1),
parts AS (
  SELECT day, 'headless' AS kind, SUM(step) AS steps_done,
    SUM(held AND NOT step) AS dependencies_done
  FROM (
    SELECT date(q.updated_at, 'localtime') AS day,
      EXISTS (SELECT 1 FROM issue_links l
        WHERE l.kind = 'step_of' AND q.issue IN (l.from_issue, l.to_issue)) AS step,
      EXISTS (SELECT 1 FROM issue_links l JOIN queue d ON d.issue = l.from_issue
        WHERE l.to_issue = q.issue AND l.kind = 'blocked_by' AND d.status != 'dropped') AS held
    FROM queue q WHERE q.status = 'done')
  GROUP BY 1),
keys AS (
  SELECT day, kind FROM spend UNION SELECT day, kind FROM merged
  UNION SELECT day, kind FROM features UNION SELECT day, kind FROM parts)
SELECT k.day, k.kind, COALESCE(s.cost_usd, 0) AS cost_usd,
  COALESCE(m.merged_prs, 0) AS merged_prs, COALESCE(m.changed_lines, 0) AS changed_lines,
  CASE WHEN m.merged_prs > 0 THEN ROUND(COALESCE(s.cost_usd, 0) / m.merged_prs, 2)
    END AS cost_per_pr,
  CASE WHEN k.kind = 'headless' THEN COALESCE(f.features_done, 0) END AS features_done,
  COALESCE(st.start_cost_usd, 0) AS start_cost_usd,
  CASE WHEN k.kind = 'headless' THEN COALESCE(p.steps_done, 0) END AS steps_done,
  CASE WHEN k.kind = 'headless' THEN COALESCE(p.dependencies_done, 0) END AS dependencies_done
FROM keys k
LEFT JOIN spend s ON s.day = k.day AND s.kind = k.kind
LEFT JOIN merged m ON m.day = k.day AND m.kind = k.kind
LEFT JOIN features f ON f.day = k.day AND f.kind = k.kind
LEFT JOIN starts st ON st.day = k.day AND st.kind = k.kind
LEFT JOIN parts p ON p.day = k.day AND p.kind = k.kind
WHERE k.day IS NOT NULL
ORDER BY k.day DESC, k.kind;
CREATE VIEW v_red_main AS
SELECT date(merged_at, 'localtime') AS day, repo, COUNT(*) AS red_merges,
  group_concat(url, ',') AS prs
FROM (SELECT * FROM pr_stats
  WHERE state = 'MERGED' AND main_ci IN ('failure', 'error') ORDER BY merged_at, url)
WHERE merged_at IS NOT NULL
GROUP BY 1, 2
ORDER BY day DESC, repo;

CREATE VIEW v_goal AS
WITH
done AS (
  SELECT date(updated_at, 'localtime') AS day, COUNT(*) AS merged_issues
  FROM queue WHERE status = 'done' GROUP BY 1),
spend AS (
  SELECT date(started_at, 'localtime') AS day, SUM(cost_micros) / 1e6 AS cost_usd
  FROM runs GROUP BY 1),
rounds AS (
  SELECT date(started_at, 'localtime') AS day, SUM(review_rounds) AS rounds, SUM(prs) AS prs
  FROM v_sessions WHERE kind = 'headless' GROUP BY 1),
reverts AS (
  SELECT date(merged_at, 'localtime') AS day, COUNT(*) AS reverts
  FROM pr_stats WHERE state = 'MERGED' AND title LIKE 'revert%' GROUP BY 1),
red AS (SELECT day, SUM(red_merges) AS red_main FROM v_red_main GROUP BY 1),
outcomes AS (
  SELECT date(started_at, 'localtime') AS day, SUM((CASE WHEN (status = 'parked' AND COALESCE(CASE WHEN json_valid(result)
    THEN json_array_length(result, '$.merge') END, 0) > 0) THEN 'handed' ELSE status END) = 'done') AS runs_done, SUM((CASE WHEN (status = 'parked' AND COALESCE(CASE WHEN json_valid(result)
    THEN json_array_length(result, '$.merge') END, 0) > 0) THEN 'handed' ELSE status END) = 'handed') AS runs_handed, SUM((CASE WHEN (status = 'parked' AND COALESCE(CASE WHEN json_valid(result)
    THEN json_array_length(result, '$.merge') END, 0) > 0) THEN 'handed' ELSE status END) = 'parked') AS runs_parked, SUM((CASE WHEN (status = 'parked' AND COALESCE(CASE WHEN json_valid(result)
    THEN json_array_length(result, '$.merge') END, 0) > 0) THEN 'handed' ELSE status END) = 'waiting') AS runs_waiting, SUM((CASE WHEN (status = 'parked' AND COALESCE(CASE WHEN json_valid(result)
    THEN json_array_length(result, '$.merge') END, 0) > 0) THEN 'handed' ELSE status END) = 'blocked') AS runs_blocked
  FROM runs WHERE (parent IS NULL AND mode = 3) GROUP BY 1),
days AS (
  SELECT day FROM done UNION SELECT day FROM spend UNION SELECT day FROM rounds
  UNION SELECT day FROM reverts UNION SELECT day FROM red
  UNION SELECT day FROM outcomes
  UNION SELECT day FROM v_output WHERE kind = 'headless')
SELECT days.day, COALESCE(done.merged_issues, 0) AS merged_issues,
  COALESCE(spend.cost_usd, 0) AS cost_usd,
  CASE WHEN spend.cost_usd > 0 THEN ROUND(COALESCE(done.merged_issues, 0) / spend.cost_usd, 4)
    END AS issues_per_dollar,
  COALESCE(reverts.reverts, 0) AS reverts,
  CASE WHEN rounds.prs > 0 THEN ROUND(rounds.rounds * 1.0 / rounds.prs, 2)
    END AS reviewer_rounds_per_pr,
  COALESCE(o.merged_prs, 0) AS merged_prs, COALESCE(o.changed_lines, 0) AS changed_lines,
  CASE WHEN o.merged_prs > 0 THEN ROUND(COALESCE(spend.cost_usd, 0) / o.merged_prs, 2)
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
`
