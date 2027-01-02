CREATE OR REPLACE FUNCTION weekly_digest_next_at(after timestamp with time zone, weekday smallint, hour smallint, zone text)
 RETURNS timestamp with time zone
 LANGUAGE sql
 STABLE
AS $function$
    SELECT CASE WHEN slot AT TIME ZONE zone > after THEN slot AT TIME ZONE zone
        ELSE (slot + INTERVAL '7 days') AT TIME ZONE zone END
    FROM (
        SELECT date_trunc('day', after AT TIME ZONE zone) + make_interval(
            days => (weekday - extract(isodow FROM after AT TIME ZONE zone)::int + 7) % 7,
            hours => hour
        ) AS slot
    ) AS local
$function$;
