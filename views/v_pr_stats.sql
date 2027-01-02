CREATE VIEW v_pr_stats AS
 SELECT DISTINCT ON (repo, number) ((('https://github.com/'::text || repo) || '/pull/'::text) || number) AS url,
    repo,
    number,
    state,
    merged_at,
    additions,
    deletions,
    checked_at,
    title,
    merge_commit,
    main_ci
   FROM ( SELECT
                CASE
                    WHEN (engine_pr_stats.repo = 'spy4x/ringmaster-next'::text) THEN 'spy4x/ringmaster'::text
                    WHEN ((engine_pr_stats.repo = 'spy4x/ringmaster'::text) AND (engine_pr_stats.checked_at < '2026-11-28 00:00:00+00'::timestamp with time zone)) THEN 'spy4x/ringmaster-prototype'::text
                    ELSE engine_pr_stats.repo
                END AS repo,
            engine_pr_stats.number,
            engine_pr_stats.state,
            engine_pr_stats.merged_at,
            engine_pr_stats.additions,
            engine_pr_stats.deletions,
            engine_pr_stats.checked_at,
            engine_pr_stats.title,
            engine_pr_stats.merge_commit,
            engine_pr_stats.main_ci
           FROM engine_pr_stats) named
  ORDER BY repo, number, checked_at DESC, merged_at DESC NULLS LAST;
