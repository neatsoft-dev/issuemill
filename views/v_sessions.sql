CREATE VIEW v_sessions AS
 WITH calls AS (
         SELECT engine_api_calls.session_id,
            sum(engine_api_calls.input_tokens) AS input_tokens,
            sum(engine_api_calls.output_tokens) AS output_tokens,
            sum(engine_api_calls.cache_read_tokens) AS cache_read_tokens,
            sum((engine_api_calls.cache_write_5m_tokens + engine_api_calls.cache_write_1h_tokens)) AS cache_write_tokens,
            sum(engine_api_calls.cost_micros) AS cost_micros,
            sum(((engine_api_calls.cost_micros IS NULL))::integer) AS unpriced_calls,
            string_agg(DISTINCT engine_api_calls.model, ','::text ORDER BY engine_api_calls.model) AS models
           FROM engine_api_calls
          GROUP BY engine_api_calls.session_id
        ), top_model AS (
         SELECT engine_api_calls.session_id,
            engine_api_calls.model,
            row_number() OVER (PARTITION BY engine_api_calls.session_id ORDER BY (count(*)) DESC, (engine_api_calls.model COLLATE "C")) AS n
           FROM engine_api_calls
          GROUP BY engine_api_calls.session_id, engine_api_calls.model
        ), tools AS (
         SELECT engine_tool_calls.session_id,
            count(*) AS tool_calls,
            sum(COALESCE((engine_tool_calls.is_error)::integer, 0)) AS tool_errors,
            engine_round(((sum(
                CASE
                    WHEN ((engine_tool_calls.name = 'Bash'::text) AND (((engine_tool_calls.input)::json ->> 'command'::text) ~~* ANY (ARRAY['%gh pr checks%'::text, '%gh run watch%'::text, '%--watch%'::text, '%woodpecker%'::text]))) THEN COALESCE(engine_tool_calls.duration_ms, (0)::bigint)
                    ELSE (0)::bigint
                END))::double precision / (1000)::double precision), 1) AS ci_wait_sec,
            sum((((engine_tool_calls.name = 'Agent'::text) AND (ltrim(COALESCE(engine_tool_calls.output, ''::text), ' 	
'::text) ~~* 'Agent terminated early due to an API error%'::text) AND (((engine_tool_calls.input)::json ->> 'subagent_type'::text) = 'implementer-xhigh'::text)))::integer) AS xhigh_restarts,
            sum((((engine_tool_calls.name = 'Agent'::text) AND (ltrim(COALESCE(engine_tool_calls.output, ''::text), ' 	
'::text) ~~* 'Agent terminated early due to an API error%'::text) AND (((engine_tool_calls.input)::json ->> 'subagent_type'::text) ~~* 'implementer%'::text) AND (((engine_tool_calls.input)::json ->> 'subagent_type'::text) <> 'implementer-xhigh'::text)))::integer) AS implementer_restarts
           FROM engine_tool_calls
          GROUP BY engine_tool_calls.session_id
        ), resumed AS (
         SELECT t_1.session_id,
            sum(((a.agent_type = ANY (ARRAY['reviewer'::text, 'design-reviewer'::text])))::integer) AS reviewer_resumes,
            sum(((a.agent_type ~~* 'implementer%'::text))::integer) AS implementer_resumes
           FROM ((engine_tool_calls t_1
             JOIN engine_sessions s_1 ON ((s_1.id = t_1.session_id)))
             JOIN engine_sessions a ON ((a.id = ((s_1.transcript_session || ':'::text) || t_1.resumed_agent_id))))
          WHERE ((t_1.name = 'SendMessage'::text) AND (t_1.resumed_agent_id IS NOT NULL))
          GROUP BY t_1.session_id
        ), spawned AS (
         SELECT engine_sessions.parent_id AS session_id,
            sum(((engine_sessions.agent_type = ANY (ARRAY['reviewer'::text, 'design-reviewer'::text])))::integer) AS reviewer_spawns,
            sum(((engine_sessions.agent_type = 'implementer-xhigh'::text))::integer) AS xhigh_spawns,
            sum((((engine_sessions.agent_type ~~* 'implementer%'::text) AND (engine_sessions.agent_type <> 'implementer-xhigh'::text)))::integer) AS implementer_spawns
           FROM engine_sessions
          WHERE engine_sessions.is_subagent
          GROUP BY engine_sessions.parent_id
        ), prs AS (
         SELECT engine_session_prs.session_id,
            count(DISTINCT engine_session_prs.url) AS prs
           FROM engine_session_prs
          GROUP BY engine_session_prs.session_id
        )
 SELECT s.id,
    k.parent_id,
    k.run_id,
    k.kind,
    s.agent_type,
    s.project,
    s.cwd,
    s.started_at,
    s.ended_at,
    engine_round(((engine_julianday(s.ended_at) - engine_julianday(s.started_at)) * (86400)::double precision)) AS wall_sec,
    m.model,
    COALESCE(c.input_tokens, (0)::numeric) AS input_tokens,
    COALESCE(c.output_tokens, (0)::numeric) AS output_tokens,
    COALESCE(c.cache_read_tokens, (0)::numeric) AS cache_read_tokens,
    COALESCE(c.cache_write_tokens, (0)::numeric) AS cache_write_tokens,
        CASE
            WHEN (c.session_id IS NULL) THEN (0)::double precision
            ELSE ((c.cost_micros)::double precision / ('1000000'::numeric)::double precision)
        END AS cost_usd,
    COALESCE(t.tool_calls, (0)::bigint) AS tool_calls,
    COALESCE(t.tool_errors, (0)::bigint) AS tool_errors,
    (COALESCE(sp.reviewer_spawns, (0)::bigint) + COALESCE(r.reviewer_resumes, (0)::bigint)) AS review_rounds,
    COALESCE(t.ci_wait_sec, (0)::double precision) AS ci_wait_sec,
    (
        CASE
            WHEN (k.kind = 'headless'::text) THEN (GREATEST((COALESCE(sp.xhigh_spawns, (0)::bigint) - COALESCE(t.xhigh_restarts, (0)::bigint)), (0)::bigint) + GREATEST(((COALESCE(sp.implementer_spawns, (0)::bigint) - 1) - COALESCE(t.implementer_restarts, (0)::bigint)), (0)::bigint))
            ELSE COALESCE(sp.xhigh_spawns, (0)::bigint)
        END + COALESCE(r.implementer_resumes, (0)::bigint)) AS rework,
    (COALESCE(t.xhigh_restarts, (0)::bigint) + COALESCE(t.implementer_restarts, (0)::bigint)) AS restarts,
    COALESCE(p.prs, (0)::bigint) AS prs,
    s.title,
    s.description,
    s.git_branch,
    s.entrypoint,
    c.models,
    COALESCE(c.unpriced_calls, (0)::bigint) AS unpriced_calls
   FROM (((((((engine_sessions s
     JOIN v_session_kind k ON ((k.id = s.id)))
     LEFT JOIN calls c ON ((c.session_id = s.id)))
     LEFT JOIN top_model m ON (((m.session_id = s.id) AND (m.n = 1))))
     LEFT JOIN tools t ON ((t.session_id = s.id)))
     LEFT JOIN resumed r ON ((r.session_id = s.id)))
     LEFT JOIN spawned sp ON ((sp.session_id = s.id)))
     LEFT JOIN prs p ON ((p.session_id = s.id)));
