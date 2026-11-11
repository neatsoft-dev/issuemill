-- spy4x/ringmaster#50: the old engine's transcript tables, mirrored one way from its SQLite file
-- like the engine tables (docs/engine-mirror.md), and the dashboard's views rewritten for Postgres.
-- Ids stay TEXT: a subagent's session is `<transcript session>:<agent id>`, and messages and tool
-- calls carry the API's own ids. `tool_calls.input` stays TEXT holding JSON, byte for byte, because
-- `v_waste` counts repeated calls by their exact input. No foreign keys, as in 0004.

CREATE TABLE engine_sessions (
    id TEXT PRIMARY KEY,
    transcript_session TEXT NOT NULL,
    parent_id TEXT,
    is_subagent BOOLEAN NOT NULL,
    agent_type TEXT,
    description TEXT,
    spawn_tool_use_id TEXT,
    project TEXT NOT NULL,
    cwd TEXT,
    git_branch TEXT,
    entrypoint TEXT,
    title TEXT,
    started_at TIMESTAMPTZ(3),
    ended_at TIMESTAMPTZ(3)
);

CREATE INDEX engine_sessions_by_parent ON engine_sessions (parent_id);

CREATE TABLE engine_messages (
    uuid TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    at TIMESTAMPTZ(3) NOT NULL,
    role TEXT NOT NULL,
    message_id TEXT,
    model TEXT,
    text TEXT
);

CREATE INDEX engine_messages_by_session ON engine_messages (session_id, at);

CREATE TABLE engine_api_calls (
    message_id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    at TIMESTAMPTZ(3) NOT NULL,
    model TEXT NOT NULL,
    input_tokens INT8 NOT NULL,
    output_tokens INT8 NOT NULL,
    cache_read_tokens INT8 NOT NULL,
    cache_write_5m_tokens INT8 NOT NULL,
    cache_write_1h_tokens INT8 NOT NULL,
    cost_micros INT8
);

-- The old file also has `api_calls_by_session (session_id)`, which this one already covers.
CREATE INDEX engine_api_calls_by_session_at ON engine_api_calls (session_id, at);

CREATE TABLE engine_tool_calls (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    name TEXT NOT NULL,
    input TEXT NOT NULL,
    started_at TIMESTAMPTZ(3) NOT NULL,
    ended_at TIMESTAMPTZ(3),
    duration_ms INT8,
    is_error BOOLEAN,
    output TEXT,
    resumed_agent_id TEXT
);

CREATE INDEX engine_tool_calls_by_session ON engine_tool_calls (session_id);

CREATE TABLE engine_transcript_files (
    path TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    "offset" INT8 NOT NULL,
    mtime_ms FLOAT8 NOT NULL
);

CREATE TABLE engine_pr_stats (
    url TEXT PRIMARY KEY,
    repo TEXT NOT NULL,
    number INT4 NOT NULL,
    state TEXT,
    merged_at TIMESTAMPTZ(3),
    additions INT4,
    deletions INT4,
    checked_at TIMESTAMPTZ(3) NOT NULL
);

CREATE TABLE engine_session_prs (
    session_id TEXT NOT NULL,
    url TEXT NOT NULL,
    repo TEXT,
    number INT4,
    at TIMESTAMPTZ(3) NOT NULL,
    PRIMARY KEY (session_id, url)
);

-- The dashboard's views, with the old names and columns, giving the same values as SQLite does on
-- the same rows (`deno task engine:compare` checks it). Where the two engines differ:
--   - SQLite's date(x, 'localtime') uses the machine's zone. The homelab's is Asia/Ho_Chi_Minh
--     (UTC+7, no daylight saving); `engine_local_day` names it, so every session gives one day.
--   - SQLite's LIKE ignores ASCII case, so these views use ILIKE.
--   - SQLite sorts NULL first, so a descending order here says NULLS LAST.
--   - julianday() and round() are reproduced bit for bit by `engine_julianday` and `engine_round`.

-- SQLite's julianday(): whole milliseconds since the Julian epoch, divided in double precision.
CREATE FUNCTION engine_julianday(at TIMESTAMPTZ) RETURNS FLOAT8
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
RETURN ((extract(epoch FROM at) * 1000)::INT8 + 210866760000000)::FLOAT8 / 86400000;

-- SQLite's round(): half away from zero, decided on the exact binary value of x, so round(1.65, 1)
-- is 1.6 because 1.65 is stored as 1.649999.... Postgres's own round(numeric) would see 1.65.
CREATE FUNCTION engine_round(x FLOAT8, digits INT4 DEFAULT 0) RETURNS FLOAT8
LANGUAGE plpgsql IMMUTABLE STRICT PARALLEL SAFE AS $$
DECLARE
  bits INT8 := ('x' || encode(float8send(abs(x)), 'hex'))::BIT(64)::INT8;
  biased INT4 := (bits >> 52)::INT4;
  mantissa NUMERIC := (bits & 4503599627370495)
    + CASE WHEN biased > 0 THEN 4503599627370496 ELSE 0 END;
  shift INT4 := 1075 - greatest(biased, 1);
BEGIN
  -- Already whole, or not finite: SQLite returns it as it is.
  IF abs(x) > 4503599627370496 OR biased = 2047 THEN RETURN x; END IF;
  IF digits <= 0 THEN RETURN sign(x) * trunc(abs(x) + 0.5::FLOAT8); END IF;
  IF shift <= 0 THEN RETURN x; END IF;
  -- abs(x) is mantissa / 2^shift exactly: round abs(x) * 10^digits half up, in whole numbers.
  RETURN sign(x) * (div(mantissa * 10::NUMERIC ^ digits * 2 + 2::NUMERIC ^ shift,
    2::NUMERIC ^ (shift + 1)) / 10::NUMERIC ^ digits)::FLOAT8;
END $$;

-- SQLite's date(at, 'localtime') on the homelab.
CREATE FUNCTION engine_local_day(at TIMESTAMPTZ) RETURNS TEXT
LANGUAGE sql STABLE STRICT PARALLEL SAFE
RETURN to_char(at AT TIME ZONE 'Asia/Ho_Chi_Minh', 'YYYY-MM-DD');

CREATE VIEW v_session_kind AS
SELECT s.id, COALESCE(s.parent_id, r.parent::TEXT) AS parent_id, r.id AS run_id,
  CASE WHEN s.is_subagent THEN 'subagent' WHEN r.id IS NOT NULL THEN 'headless'
    ELSE 'interactive' END AS kind
FROM engine_sessions s LEFT JOIN engine_runs r ON r.id::TEXT = s.id;

CREATE VIEW v_sessions AS
WITH
calls AS (
  SELECT session_id, SUM(input_tokens) AS input_tokens, SUM(output_tokens) AS output_tokens,
    SUM(cache_read_tokens) AS cache_read_tokens,
    SUM(cache_write_5m_tokens + cache_write_1h_tokens) AS cache_write_tokens,
    SUM(cost_micros) AS cost_micros, SUM((cost_micros IS NULL)::INT4) AS unpriced_calls,
    string_agg(DISTINCT model, ',' ORDER BY model) AS models
  FROM engine_api_calls GROUP BY session_id),
top_model AS (
  SELECT session_id, model,
    ROW_NUMBER() OVER (PARTITION BY session_id ORDER BY COUNT(*) DESC, model COLLATE "C") AS n
  FROM engine_api_calls GROUP BY session_id, model),
tools AS (
  SELECT session_id, COUNT(*) AS tool_calls, SUM(COALESCE(is_error::INT4, 0)) AS tool_errors,
    engine_round(SUM(CASE WHEN name = 'Bash' AND (input::json ->> 'command') ILIKE ANY (ARRAY[
      '%gh pr checks%', '%gh run watch%', '%--watch%', '%woodpecker%'])
      THEN COALESCE(duration_ms, 0) ELSE 0 END)::FLOAT8 / 1000, 1) AS ci_wait_sec,
    SUM((name = 'Agent' AND ltrim(COALESCE(output, ''), E' \t\n\r')
      ILIKE 'Agent terminated early due to an API error%'
      AND (input::json ->> 'subagent_type') = 'implementer-xhigh')::INT4) AS xhigh_restarts,
    SUM((name = 'Agent' AND ltrim(COALESCE(output, ''), E' \t\n\r')
      ILIKE 'Agent terminated early due to an API error%'
      AND (input::json ->> 'subagent_type') ILIKE 'implementer%'
      AND (input::json ->> 'subagent_type') != 'implementer-xhigh')::INT4) AS implementer_restarts
  FROM engine_tool_calls GROUP BY session_id),
resumed AS (
  SELECT t.session_id,
    SUM((a.agent_type IN ('reviewer', 'design-reviewer'))::INT4) AS reviewer_resumes,
    SUM((a.agent_type ILIKE 'implementer%')::INT4) AS implementer_resumes
  FROM engine_tool_calls t
  JOIN engine_sessions s ON s.id = t.session_id
  JOIN engine_sessions a ON a.id = s.transcript_session || ':' || t.resumed_agent_id
  WHERE t.name = 'SendMessage' AND t.resumed_agent_id IS NOT NULL
  GROUP BY t.session_id),
spawned AS (
  SELECT parent_id AS session_id,
    SUM((agent_type IN ('reviewer', 'design-reviewer'))::INT4) AS reviewer_spawns,
    SUM((agent_type = 'implementer-xhigh')::INT4) AS xhigh_spawns,
    SUM((agent_type ILIKE 'implementer%' AND agent_type != 'implementer-xhigh')::INT4)
      AS implementer_spawns
  FROM engine_sessions WHERE is_subagent GROUP BY parent_id),
prs AS (SELECT session_id, COUNT(DISTINCT url) AS prs FROM engine_session_prs GROUP BY session_id)
SELECT s.id, k.parent_id, k.run_id, k.kind, s.agent_type, s.project, s.cwd, s.started_at,
  s.ended_at,
  engine_round((engine_julianday(s.ended_at) - engine_julianday(s.started_at)) * 86400)
    AS wall_sec,
  m.model, COALESCE(c.input_tokens, 0) AS input_tokens,
  COALESCE(c.output_tokens, 0) AS output_tokens,
  COALESCE(c.cache_read_tokens, 0) AS cache_read_tokens,
  COALESCE(c.cache_write_tokens, 0) AS cache_write_tokens,
  CASE WHEN c.session_id IS NULL THEN 0 ELSE c.cost_micros::FLOAT8 / 1e6 END AS cost_usd,
  COALESCE(t.tool_calls, 0) AS tool_calls, COALESCE(t.tool_errors, 0) AS tool_errors,
  COALESCE(sp.reviewer_spawns, 0) + COALESCE(r.reviewer_resumes, 0) AS review_rounds,
  COALESCE(t.ci_wait_sec, 0) AS ci_wait_sec,
  CASE WHEN k.kind = 'headless'
    THEN GREATEST(COALESCE(sp.xhigh_spawns, 0) - COALESCE(t.xhigh_restarts, 0), 0)
      + GREATEST(COALESCE(sp.implementer_spawns, 0) - 1 - COALESCE(t.implementer_restarts, 0), 0)
    ELSE COALESCE(sp.xhigh_spawns, 0) END + COALESCE(r.implementer_resumes, 0) AS rework,
  COALESCE(t.xhigh_restarts, 0) + COALESCE(t.implementer_restarts, 0) AS restarts,
  COALESCE(p.prs, 0) AS prs,
  s.title, s.description, s.git_branch, s.entrypoint, c.models,
  COALESCE(c.unpriced_calls, 0) AS unpriced_calls
FROM engine_sessions s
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
  SELECT id, id FROM engine_sessions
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
SELECT engine_local_day(a.at) AS day, k.kind, COUNT(DISTINCT a.session_id) AS sessions,
  SUM(a.cost_micros)::FLOAT8 / 1e6 AS cost_usd
FROM engine_api_calls a JOIN v_session_kind k ON k.id = a.session_id
GROUP BY 1, 2 ORDER BY 1 DESC, 2;

CREATE VIEW v_tool_stats AS
SELECT name AS tool, COUNT(*) AS calls, SUM(COALESCE(is_error::INT4, 0)) AS errors,
  engine_round(SUM(duration_ms)::FLOAT8 / 1000, 1) AS total_sec,
  engine_round(SUM(duration_ms)::FLOAT8 / COUNT(duration_ms) / 1000, 1) AS avg_sec,
  engine_round(MAX(duration_ms)::FLOAT8 / 1000, 1) AS max_sec
FROM engine_tool_calls GROUP BY name ORDER BY total_sec DESC NULLS LAST;

CREATE VIEW v_slow_steps AS
SELECT t.session_id, t.started_at AS at, t.name AS tool, s.project, r.id AS run_id,
  r.issue AS run_issue,
  substr(COALESCE(t.input::json ->> 'description', t.input::json ->> 'command',
    t.input::json ->> 'file_path', t.input::json ->> 'pattern',
    t.input::json ->> 'query', t.input::json ->> 'url'), 1, 120) AS summary,
  engine_round(t.duration_ms::FLOAT8 / 1000, 1) AS sec, COALESCE(t.is_error::INT4, 0) AS is_error
FROM engine_tool_calls t JOIN engine_sessions s ON s.id = t.session_id
LEFT JOIN engine_runs r ON r.id::TEXT = s.transcript_session
WHERE t.duration_ms IS NOT NULL ORDER BY t.duration_ms DESC;

CREATE VIEW v_stalls AS
SELECT g.session_id, g.from_at, g.to_at, g.gap_sec, k.kind FROM (
  SELECT session_id, LAG(at) OVER w AS from_at, at AS to_at,
    engine_round((engine_julianday(at) - engine_julianday(LAG(at) OVER w)) * 86400) AS gap_sec
  FROM engine_messages WINDOW w AS (PARTITION BY session_id ORDER BY at)) g
JOIN v_session_kind k ON k.id = g.session_id
WHERE g.gap_sec >= 600 ORDER BY g.gap_sec DESC;

CREATE VIEW v_ci_waits AS
WITH waits AS (
  SELECT t.session_id, k.kind, t.started_at AS at,
    COALESCE(t.duration_ms::FLOAT8,
      (engine_julianday(s.ended_at) - engine_julianday(t.started_at)) * 86400000) AS ms,
    (SELECT a.message_id FROM engine_api_calls a
      WHERE a.session_id = t.session_id AND a.at >= t.ended_at
      ORDER BY a.at LIMIT 1) AS next_call
  FROM engine_tool_calls t JOIN engine_sessions s ON s.id = t.session_id
  JOIN v_session_kind k ON k.id = t.session_id
  WHERE t.name = 'Bash' AND (t.input::json ->> 'command') ILIKE ANY (ARRAY[
    '%gh pr checks%', '%gh run watch%', '%--watch%', '%woodpecker%']))
SELECT w.session_id, w.kind, w.at, engine_round(w.ms / 1000, 1) AS sec,
  CASE WHEN w.next_call IS NULL THEN 0 ELSE a.cost_micros::FLOAT8 / 1e6 END AS cost_usd
FROM waits w LEFT JOIN engine_api_calls a ON a.message_id = w.next_call
WHERE w.ms > 0 ORDER BY w.ms DESC;

CREATE VIEW v_waste AS
WITH repeats AS (
  SELECT session_id, COUNT(*) - COUNT(DISTINCT (name, input)) AS repeated_calls
  FROM engine_tool_calls GROUP BY session_id)
SELECT s.id AS session_id, s.cost_usd, COALESCE(x.repeated_calls, 0) AS repeated_calls,
  s.tool_errors AS failed_calls, s.review_rounds, s.rework, s.restarts, s.ci_wait_sec,
  CASE WHEN s.prs > 0 THEN engine_round(s.cost_usd / s.prs, 2) END AS cost_per_pr,
  s.kind, s.started_at
FROM v_sessions s LEFT JOIN repeats x ON x.session_id = s.id
ORDER BY s.cost_usd DESC NULLS LAST;

CREATE VIEW v_output AS
WITH
calls AS (
  SELECT engine_local_day(a.at) AS day,
    CASE WHEN r.id IS NULL THEN 'interactive' ELSE 'headless' END AS kind,
    a.session_id, a.at, a.message_id, a.cost_micros
  FROM engine_api_calls a
  LEFT JOIN engine_runs r ON r.id::TEXT = split_part(a.session_id, ':', 1)),
spend AS (SELECT day, kind, SUM(cost_micros)::FLOAT8 / 1e6 AS cost_usd FROM calls GROUP BY 1, 2),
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
merged AS (
  SELECT engine_local_day(p.merged_at) AS day,
    CASE WHEN r.id IS NULL THEN 'interactive' ELSE 'headless' END AS kind,
    COUNT(*) AS merged_prs, SUM(p.additions + p.deletions) AS changed_lines
  FROM engine_pr_stats p JOIN creator c ON c.url = p.url AND c.n = 1
  LEFT JOIN engine_runs r ON r.id::TEXT = c.root
  WHERE p.state = 'MERGED' GROUP BY 1, 2),
features AS (
  SELECT engine_local_day(q.updated_at) AS day, 'headless' AS kind, COUNT(*) AS features_done
  FROM engine_queue q
  WHERE q.status = 'done'
    AND NOT EXISTS (
      SELECT 1 FROM engine_issue_links l JOIN engine_queue d ON d.issue = l.from_issue
      WHERE l.to_issue = q.issue AND l.kind = 'blocked_by' AND d.status != 'dropped')
  GROUP BY 1),
parts AS (
  SELECT day, 'headless' AS kind, SUM(step::INT4) AS steps_done,
    SUM((held AND NOT step)::INT4) AS dependencies_done
  FROM (
    SELECT engine_local_day(q.updated_at) AS day,
      EXISTS (SELECT 1 FROM engine_issue_links l
        WHERE l.kind = 'step_of' AND q.issue IN (l.from_issue, l.to_issue)) AS step,
      EXISTS (SELECT 1 FROM engine_issue_links l JOIN engine_queue d ON d.issue = l.from_issue
        WHERE l.to_issue = q.issue AND l.kind = 'blocked_by' AND d.status != 'dropped') AS held
    FROM engine_queue q WHERE q.status = 'done') done_items
  GROUP BY 1),
keys AS (
  SELECT day, kind FROM spend UNION SELECT day, kind FROM merged
  UNION SELECT day, kind FROM features UNION SELECT day, kind FROM parts)
SELECT k.day, k.kind, COALESCE(s.cost_usd, 0) AS cost_usd,
  COALESCE(m.merged_prs, 0) AS merged_prs, COALESCE(m.changed_lines, 0) AS changed_lines,
  CASE WHEN m.merged_prs > 0 THEN engine_round(COALESCE(s.cost_usd, 0) / m.merged_prs, 2)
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
  SELECT engine_local_day(started_at) AS day, COUNT(DISTINCT session_id) AS reverts
  FROM engine_tool_calls WHERE name = 'Bash' AND (input::json ->> 'command') ILIKE ANY (ARRAY[
    '%git revert%', '%gh pr create%--title "revert%', '%gh pr create%--title ''revert%'])
  GROUP BY 1),
days AS (
  SELECT day FROM done UNION SELECT day FROM spend UNION SELECT day FROM rounds
  UNION SELECT day FROM reverts UNION SELECT day FROM v_output WHERE kind = 'headless')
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
  COALESCE(o.features_done, 0) AS features_done, COALESCE(o.start_cost_usd, 0) AS start_cost_usd
FROM days
LEFT JOIN done ON done.day = days.day
LEFT JOIN spend ON spend.day = days.day
LEFT JOIN rounds ON rounds.day = days.day
LEFT JOIN reverts ON reverts.day = days.day
LEFT JOIN v_output o ON o.day = days.day AND o.kind = 'headless'
WHERE days.day IS NOT NULL
ORDER BY days.day DESC;
