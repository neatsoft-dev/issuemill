-- spy4x/ringmaster#647: the zone of the engine's days is a setting (ENGINE_TIME_ZONE), not a name
-- written into the schema. The API stores it at its start in this one-row table
-- (`recordTimeZone`); without the row the days are UTC's. Its own table, since the mirror replaces
-- every row of engine_meta with the old engine's. The subquery keeps Postgres from folding the
-- function into the query, so a query calls it, and reads the one-row table, once per row: about
-- 2.4 µs a row on the review's 200,000-row measure, 4.7 times the old fixed-zone body.
CREATE TABLE engine_time_zone (
    id BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (id),
    zone TEXT NOT NULL
);

CREATE OR REPLACE FUNCTION engine_local_day(at TIMESTAMPTZ) RETURNS TEXT
LANGUAGE sql STABLE STRICT PARALLEL SAFE
RETURN to_char(at AT TIME ZONE COALESCE((SELECT zone FROM engine_time_zone), 'UTC'), 'YYYY-MM-DD');
