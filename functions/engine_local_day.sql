CREATE OR REPLACE FUNCTION engine_local_day(at timestamp with time zone)
 RETURNS text
 LANGUAGE sql
 STABLE PARALLEL SAFE
RETURN to_char((at AT TIME ZONE COALESCE(NULLIF(current_setting('issuemill.time_zone'::text, true), ''::text), engine_stored_time_zone())), 'YYYY-MM-DD'::text);
