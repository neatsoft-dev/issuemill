CREATE OR REPLACE FUNCTION engine_api_call_bins_keep()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
    IF TG_OP = 'TRUNCATE' THEN
        DELETE FROM engine_api_call_bins;
        RETURN NULL;
    ELSIF TG_OP = 'INSERT' THEN
        INSERT INTO engine_api_call_bins AS b (session_id, bin, calls, micros)
        SELECT session_id, engine_api_call_bin(at), COUNT(*), SUM(COALESCE(cost_micros, 0))
        FROM new_calls GROUP BY 1, 2 ORDER BY 1, 2
        ON CONFLICT (session_id, bin) DO UPDATE
        SET calls = b.calls + excluded.calls, micros = b.micros + excluded.micros;
        RETURN NULL;
    ELSIF TG_OP = 'UPDATE' THEN
        -- The old rows out and the new ones in; a bin the update leaves as it was is not written.
        INSERT INTO engine_api_call_bins AS b (session_id, bin, calls, micros)
        SELECT session_id, bin, SUM(calls), SUM(micros) FROM (
            SELECT session_id, engine_api_call_bin(at) AS bin, -1 AS calls,
                -COALESCE(cost_micros, 0) AS micros
            FROM old_calls
            UNION ALL
            SELECT session_id, engine_api_call_bin(at), 1, COALESCE(cost_micros, 0)
            FROM new_calls
        ) c
        GROUP BY 1, 2 HAVING SUM(calls) <> 0 OR SUM(micros) <> 0 ORDER BY 1, 2
        ON CONFLICT (session_id, bin) DO UPDATE
        SET calls = b.calls + excluded.calls, micros = b.micros + excluded.micros;
    ELSE
        INSERT INTO engine_api_call_bins AS b (session_id, bin, calls, micros)
        SELECT session_id, engine_api_call_bin(at), -COUNT(*), -SUM(COALESCE(cost_micros, 0))
        FROM old_calls GROUP BY 1, 2 ORDER BY 1, 2
        ON CONFLICT (session_id, bin) DO UPDATE
        SET calls = b.calls + excluded.calls, micros = b.micros + excluded.micros;
    END IF;
    -- Only a bin that lost calls can have none left.
    DELETE FROM engine_api_call_bins b
    USING (SELECT DISTINCT session_id, engine_api_call_bin(at) AS bin FROM old_calls) o
    WHERE b.session_id = o.session_id AND b.bin = o.bin AND b.calls = 0;
    RETURN NULL;
END;
$function$;
