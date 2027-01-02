CREATE OR REPLACE FUNCTION retain_run_report(target uuid)
 RETURNS void
 LANGUAGE sql
AS $function$
  INSERT INTO retained_runs
  SELECT * FROM v_run_reports WHERE id = target AND ended_at IS NOT NULL
  ON CONFLICT DO NOTHING;

  INSERT INTO retained_run_prs
  SELECT DISTINCT ON (lower(repo), number) run_id, repo, number FROM v_run_prs
  WHERE run_id = target AND ended_at IS NOT NULL
    AND repo COLLATE "C" ~ '^\w[\w.-]*/[\w.-]+$' AND number > 0
  ORDER BY lower(repo), number, repo COLLATE "C"
  ON CONFLICT DO NOTHING;
$function$;
