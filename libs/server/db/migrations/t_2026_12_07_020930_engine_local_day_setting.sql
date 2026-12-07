-- spy4x/issuemill#843: `engine_local_day` read engine_time_zone once per row, since a function
-- whose body holds a subquery is never folded into the query: 647-989 ms for 360,000 rows, against
-- 206-404 ms inline. It now reads the zone from the `issuemill.time_zone` setting, which the API
-- makes the database's default at its start (`publishTimeZone`), and reads the table only when the
-- setting is unset or empty, as in the tests or a hand `psql`. COALESCE stops at the setting, so
-- the table read is skipped. Neither STRICT nor a subquery in its body: either one keeps Postgres
-- from folding it in. A NULL time still gives NULL, since to_char of NULL is NULL.
CREATE FUNCTION engine_stored_time_zone() RETURNS TEXT
LANGUAGE sql STABLE PARALLEL SAFE
RETURN COALESCE((SELECT zone FROM engine_time_zone), 'UTC');

CREATE OR REPLACE FUNCTION engine_local_day(at TIMESTAMPTZ) RETURNS TEXT
LANGUAGE sql STABLE PARALLEL SAFE
RETURN to_char(at AT TIME ZONE COALESCE(NULLIF(current_setting('issuemill.time_zone', true), ''),
  engine_stored_time_zone()), 'YYYY-MM-DD');
