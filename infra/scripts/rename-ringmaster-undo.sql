-- Undoes `rename-ringmaster.sql` from its `rename_backup`: every changed cell gets its old value
-- back, the last change first, and every removed row comes back. Rows the engine
-- wrote after the rename keep the new names.
--
--   docker exec -i ringmaster-db psql -U app -d app -v ON_ERROR_STOP=1 < infra/scripts/rename-ringmaster-undo.sql

BEGIN;

DO $$
DECLARE
  b record;
  cond text;
  coltype text;
BEGIN
  FOR b IN SELECT * FROM rename_backup WHERE kind <> 'deleted' ORDER BY seq DESC LOOP
    -- Later changes are undone first, so each key cell holds its value from the backup, except the
    -- changed cell itself when it is part of the key: that one holds its new value.
    -- Each key cell is compared in its own type, so the primary key's index finds the row.
    SELECT string_agg(CASE WHEN w IS NULL THEN format('%I IS NULL', k)
        ELSE format('%I = %L::%s', k, w, format_type(a.atttypid, a.atttypmod)) END, ' AND ')
      INTO cond
      FROM jsonb_each_text(b.pk) AS e(k, v)
      CROSS JOIN LATERAL (SELECT CASE WHEN k = b.col THEN b.new_text ELSE v END AS w) AS x
      JOIN pg_attribute a ON a.attrelid = format('public.%I', b.tbl)::regclass AND a.attname = k;
    SELECT format_type(atttypid, atttypmod) INTO coltype FROM pg_attribute
      WHERE attrelid = format('public.%I', b.tbl)::regclass AND attname = b.col;
    EXECUTE format('UPDATE %I SET %I = %L::%s WHERE %s', b.tbl, b.col, b.old_text, coltype, cond);
  END LOOP;
  FOR b IN SELECT * FROM rename_backup WHERE kind = 'deleted' LOOP
    EXECUTE format('INSERT INTO %I SELECT * FROM jsonb_populate_record(NULL::%I, %L)',
      b.tbl, b.tbl, b.old_row);
  END LOOP;
END $$;

DROP FUNCTION rename_refs(text);
DROP FUNCTION rename_project(text);
DROP FUNCTION rename_key(text);
DROP TABLE rename_backup;
DROP TABLE rename_issue_map;

COMMIT;
