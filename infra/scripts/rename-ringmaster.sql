-- The 2026-11-28 repository rename, run once by hand on the live database with the engine paused:
--   spy4x/ringmaster       → spy4x/ringmaster-prototype (project `ringmaster` → `ringmaster-prototype`)
--   spy4x/ringmaster-next  → spy4x/ringmaster           (project `ringmaster-next` → `ringmaster`)
-- The prototype's 34 open issues moved to the new repository first; `rename_issue_map` holds their
-- old and new numbers, so a reference to one of them points at its new number.
--
-- Every changed cell is saved in `rename_backup` first; `rename-ringmaster-undo.sql` puts each back.
-- Every `engine_*` table is left alone. Most are the mirror's (libs/server/engine-mirror/tables.ts),
-- rewritten from the old engine's file every five minutes; the rest hold no repository ref. `audit_events` is an audit
-- log and stays as written.
--
--   docker exec -i ringmaster-db psql -U app -d app -v ON_ERROR_STOP=1 < infra/scripts/rename-ringmaster.sql

BEGIN;

CREATE TABLE rename_issue_map (old integer PRIMARY KEY, new integer NOT NULL UNIQUE);
INSERT INTO rename_issue_map VALUES
  (7, 469), (11, 470), (26, 471), (34, 472), (41, 473), (69, 474), (71, 475), (76, 476),
  (93, 477), (120, 478), (140, 479), (141, 480), (143, 481), (166, 482), (187, 483), (192, 484),
  (219, 485), (224, 486), (229, 487), (267, 488), (272, 489), (277, 490), (278, 491), (299, 492),
  (316, 493), (318, 494), (339, 495), (376, 496), (403, 497), (460, 498), (462, 499), (468, 500),
  (507, 501), (508, 502);

-- One row per changed cell, in the order of the changes: the row's primary key as JSON, and the
-- cell before and after. A deleted row keeps its whole row in `old_row`.
CREATE TABLE rename_backup (
  seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tbl text NOT NULL,
  col text,
  pk jsonb,
  old_text text,
  new_text text,
  old_row jsonb,
  kind text NOT NULL
);

-- A text with every repository reference moved to the new names.
CREATE FUNCTION rename_refs(s text) RETURNS text LANGUAGE plpgsql STABLE AS $$
DECLARE m record;
BEGIN
  IF s IS NULL OR s !~ 'ringmaster' THEN RETURN s; END IF;
  s := regexp_replace(s, 'spy4x/ringmaster-next(?![-\w])', '{{RMNEW}}', 'g');
  FOR m IN SELECT old, new FROM rename_issue_map LOOP
    s := regexp_replace(s, 'spy4x/ringmaster#' || m.old || '(?!\d)', '{{RMNEW}}#' || m.new, 'g');
    s := regexp_replace(s, 'spy4x/ringmaster/issues/' || m.old || '(?!\d)',
      '{{RMNEW}}/issues/' || m.new, 'g');
  END LOOP;
  s := regexp_replace(s, 'spy4x/ringmaster(?![-\w])', 'spy4x/ringmaster-prototype', 'g');
  s := regexp_replace(s, '(sync/code|worktrees)/ringmaster(?![-\w])', '\1/ringmaster-prototype', 'g');
  s := regexp_replace(s, '(sync/code|worktrees)/ringmaster-next(?![-\w])', '\1/ringmaster', 'g');
  RETURN replace(s, '{{RMNEW}}', 'spy4x/ringmaster');
END $$;

-- A project name moved to the new names.
CREATE FUNCTION rename_project(s text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE s WHEN 'ringmaster' THEN 'ringmaster-prototype' WHEN 'ringmaster-next' THEN 'ringmaster'
    ELSE s END
$$;

-- The `jsonb_build_object` arguments that name a row of `t`: its primary key, or every column when
-- it has none.
CREATE FUNCTION rename_key(t text) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT coalesce(
    (SELECT string_agg(format('%L, %I', a.attname, a.attname), ', ')
      FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey)
      WHERE i.indrelid = format('public.%I', t)::regclass AND i.indisprimary),
    (SELECT string_agg(format('%L, %I', attname, attname), ', ') FROM pg_attribute
      WHERE attrelid = format('public.%I', t)::regclass AND attnum > 0 AND NOT attisdropped))
$$;

DO $$
DECLARE
  c record;
  pkcols text;
  step text;
  moved text;
  expr text;
  n bigint;
BEGIN
  -- Matches a reference to one of the prototype's moved issues.
  SELECT 'spy4x/ringmaster(#|/issues/)(' || string_agg(old::text, '|') || ')(?!\d)' INTO moved
    FROM rename_issue_map;
  -- A prototype queue row whose issue moved and is already queued under its new number: the
  -- new row wins, the old one is saved whole and removed, so the unique issue stays unique.
  INSERT INTO rename_backup (tbl, old_row, kind)
    SELECT 'queue_items', to_jsonb(q), 'deleted' FROM queue_items q
    WHERE rename_refs(q.issue) IN (SELECT rename_refs(issue) FROM queue_items o WHERE o.id <> q.id)
      AND q.issue ~ 'spy4x/ringmaster#';
  DELETE FROM queue_items q
    WHERE rename_refs(q.issue) IN (SELECT rename_refs(issue) FROM queue_items o WHERE o.id <> q.id)
      AND q.issue ~ 'spy4x/ringmaster#';
  INSERT INTO rename_backup (tbl, old_row, kind)
    SELECT 'issue_links', to_jsonb(l), 'deleted' FROM issue_links l
    WHERE EXISTS (SELECT 1 FROM issue_links o WHERE o.ctid <> l.ctid AND o.kind = l.kind
      AND lower(rename_refs(o.from_issue)) = lower(rename_refs(l.from_issue))
      AND lower(rename_refs(o.to_issue)) = lower(rename_refs(l.to_issue)))
    AND (l.from_issue ~ 'spy4x/ringmaster#' OR l.to_issue ~ 'spy4x/ringmaster#');
  DELETE FROM issue_links l
    WHERE EXISTS (SELECT 1 FROM issue_links o WHERE o.ctid <> l.ctid AND o.kind = l.kind
      AND lower(rename_refs(o.from_issue)) = lower(rename_refs(l.from_issue))
      AND lower(rename_refs(o.to_issue)) = lower(rename_refs(l.to_issue)))
    AND (l.from_issue ~ 'spy4x/ringmaster#' OR l.to_issue ~ 'spy4x/ringmaster#');

  -- Project keys first, the prototype's before the new one's, so no two rows share a key.
  FOR c IN
    SELECT table_name t, column_name col FROM information_schema.columns
    JOIN information_schema.tables USING (table_schema, table_name)
    WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND column_name = 'project'
      AND data_type = 'text' AND table_name NOT LIKE 'engine\_%'
      AND table_name NOT IN ('audit_events', 'rename_backup', 'rename_issue_map')
  LOOP
    pkcols := rename_key(c.t);
    FOR expr IN SELECT unnest(ARRAY['ringmaster', 'ringmaster-next']) LOOP
      EXECUTE format('INSERT INTO rename_backup (tbl, col, pk, old_text, new_text, kind)
        SELECT %L, %L, jsonb_build_object(%s), %I, rename_project(%I), %L FROM %I WHERE %I = %L',
        c.t, c.col, pkcols, c.col, c.col, 'project', c.t, c.col, expr);
      EXECUTE format('UPDATE %I SET %I = rename_project(%I) WHERE %I = %L',
        c.t, c.col, c.col, c.col, expr);
    END LOOP;
  END LOOP;

  -- Then every reference in every text, JSON and text-array cell.
  FOR c IN
    SELECT table_name t, column_name col, data_type dt FROM information_schema.columns
    JOIN information_schema.tables USING (table_schema, table_name)
    WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
      AND data_type IN ('text', 'jsonb', 'ARRAY', 'character varying')
      AND table_name NOT LIKE 'engine\_%'
      AND table_name NOT IN ('audit_events', 'rename_backup', 'rename_issue_map', 'migrations')
  LOOP
    pkcols := rename_key(c.t);
    expr := CASE c.dt
      WHEN 'jsonb' THEN format('rename_refs(%I::text)::jsonb', c.col)
      WHEN 'ARRAY' THEN format('coalesce((SELECT array_agg(rename_refs(e) ORDER BY o)
        FROM unnest(%I) WITH ORDINALITY AS u(e, o)), %I)', c.col, c.col)
      ELSE format('rename_refs(%I)', c.col) END;
    EXECUTE format('SELECT count(*) FROM %I WHERE %I::text ~ %L', c.t, c.col,
      'spy4x/ringmaster|(sync/code|worktrees)/ringmaster') INTO n;
    CONTINUE WHEN n = 0;
    -- In three steps, so a unique key never holds one name twice on the way: the prototype's
    -- other references (`spy4x/ringmaster#502` → `spy4x/ringmaster-prototype#502`), then its moved
    -- issues (`spy4x/ringmaster#508` → `spy4x/ringmaster#502`), then the new repository's.
    FOREACH step IN ARRAY ARRAY[
      format('%I::text !~ %L AND %I::text !~ %L', c.col, moved, c.col, 'ringmaster-next'),
      format('%I::text ~ %L AND %I::text !~ %L', c.col, moved, c.col, 'ringmaster-next'),
      format('%I::text ~ %L', c.col, 'ringmaster-next')
    ] LOOP
      EXECUTE format('INSERT INTO rename_backup (tbl, col, pk, old_text, new_text, kind)
        SELECT %L, %L, jsonb_build_object(%s), %I::text, (%s)::text, %L FROM %I
        WHERE %I::text ~ %L AND %s AND %I::text IS DISTINCT FROM (%s)::text',
        c.t, c.col, pkcols, c.col, expr, 'ref', c.t, c.col, 'ringmaster', step, c.col, expr);
      EXECUTE format('UPDATE %I SET %I = %s
        WHERE %I::text ~ %L AND %s AND %I::text IS DISTINCT FROM (%s)::text',
        c.t, c.col, expr, c.col, 'ringmaster', step, c.col, expr);
    END LOOP;
  END LOOP;

  -- A row about one of the moved issues belongs to the new repository's project now.
  FOR c IN
    SELECT table_name t FROM information_schema.columns
    JOIN information_schema.tables USING (table_schema, table_name)
    WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND column_name IN ('project', 'issue')
      AND data_type = 'text' AND table_name NOT LIKE 'engine\_%'
      AND table_name NOT IN ('audit_events', 'rename_backup', 'rename_issue_map')
    GROUP BY table_name HAVING count(*) = 2
  LOOP
    EXECUTE format('INSERT INTO rename_backup (tbl, col, pk, old_text, new_text, kind)
      SELECT %L, %L, jsonb_build_object(%s), project, %L, %L FROM %I
      WHERE project = %L AND issue ~ %L',
      c.t, 'project', rename_key(c.t), 'ringmaster', 'project', c.t, 'ringmaster-prototype',
      '^spy4x/ringmaster#');
    EXECUTE format('UPDATE %I SET project = %L WHERE project = %L AND issue ~ %L',
      c.t, 'ringmaster', 'ringmaster-prototype', '^spy4x/ringmaster#');
  END LOOP;
END $$;

SELECT tbl, col, kind, count(*) FROM rename_backup GROUP BY 1, 2, 3 ORDER BY 1, 2;

COMMIT;
