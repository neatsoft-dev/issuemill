-- Saved batch review holds (spy4x/issuemill#1953). A reader's "no verdict" answer was saved as a
-- rejection, and a rejection with ordinary notes was saved as one no lead may repair.

-- A dispatcher pass holds this lock while it rewrites a repository's row.
SELECT pg_advisory_xact_lock(hashtextextended('queue-batch:' || repo, 0))
FROM (SELECT repo FROM queue_batches ORDER BY repo) AS locked;

UPDATE queue_batches AS b SET state = jsonb_set(b.state, '{rejected}', (
  SELECT coalesce(jsonb_agg(
    CASE
      -- 2 done, 6 failed. The findings are the JSON after the summary's first line.
      WHEN r.status IN (2, 6) AND starts_with(r.result->>'summary', 'CODE REJECT')
        AND r.result->>'injection' IS NULL AND r.result->>'alert' IS NULL
        AND r.result->>'needs_owner' IS NULL AND r.result->'denied' IS NULL
        AND CASE
          WHEN pg_input_is_valid(f.findings, 'jsonb') THEN f.findings::jsonb
            @> jsonb_build_array(jsonb_build_object('pr', split_part(e.entry->>'pr', '#', 2)::int))
          ELSE false
        END
      THEN jsonb_set(e.entry, '{repairable}', 'true')
      ELSE e.entry
    END ORDER BY e.position), '[]')
  FROM jsonb_array_elements(b.state->'rejected') WITH ORDINALITY AS e(entry, position)
  LEFT JOIN runs AS r ON r.id::text = e.entry->>'run'
  CROSS JOIN LATERAL (SELECT substr(
    r.result->>'summary', strpos(r.result->>'summary', E'\n') + 1) AS findings) AS f
  -- Since 2026-12-22 14:00Z readers were told to reject with CODE REJECT, so a later failed
  -- answer without it is no verdict.
  WHERE (NOT (e.entry->>'repairable')::boolean AND r.status = 6
    AND r.started_at >= '2026-12-22 14:00:00+00'
    AND NOT starts_with(coalesce(r.result->>'summary', ''), 'CODE REJECT')) IS NOT TRUE
))
WHERE jsonb_typeof(b.state->'rejected') = 'array';
