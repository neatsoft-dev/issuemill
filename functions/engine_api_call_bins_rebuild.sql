CREATE OR REPLACE FUNCTION engine_api_call_bins_rebuild()
 RETURNS void
 LANGUAGE plpgsql
AS $function$
BEGIN
    LOCK TABLE engine_api_calls IN SHARE ROW EXCLUSIVE MODE;
    DELETE FROM engine_api_call_bins;
    INSERT INTO engine_api_call_bins (session_id, bin, calls, micros)
    SELECT session_id, engine_api_call_bin(at), COUNT(*), SUM(COALESCE(cost_micros, 0))
    FROM engine_api_calls GROUP BY 1, 2;
END;
$function$;
