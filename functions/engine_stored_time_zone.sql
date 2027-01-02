CREATE OR REPLACE FUNCTION engine_stored_time_zone()
 RETURNS text
 LANGUAGE sql
 STABLE PARALLEL SAFE
RETURN COALESCE((SELECT engine_time_zone.zone FROM engine_time_zone), 'UTC'::text);
