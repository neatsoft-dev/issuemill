CREATE OR REPLACE FUNCTION engine_api_call_bins_lock()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
    PERFORM pg_advisory_xact_lock(
        hashtextextended('engine_api_call_bins:' || TG_TABLE_SCHEMA, 0));
    RETURN NULL;
END;
$function$;
