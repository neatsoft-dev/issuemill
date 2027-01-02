CREATE VIEW v_red_main AS
 SELECT engine_local_day(merged_at) AS day,
    repo,
    count(*) AS red_merges,
    string_agg(url, ','::text ORDER BY merged_at, (url COLLATE "C")) AS prs
   FROM v_pr_stats
  WHERE ((state = 'MERGED'::text) AND (main_ci = ANY (ARRAY['failure'::text, 'error'::text])) AND (merged_at IS NOT NULL))
  GROUP BY (engine_local_day(merged_at)), repo
  ORDER BY (engine_local_day(merged_at)) DESC, repo;
