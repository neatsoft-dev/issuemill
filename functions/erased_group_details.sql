CREATE OR REPLACE FUNCTION erased_group_details(kind text, facts jsonb)
 RETURNS jsonb
 LANGUAGE sql
 IMMUTABLE
AS $function$
    SELECT CASE
        WHEN facts ? 'operator' OR kind IN ('operator.file_opened', 'operator.file_downloaded')
            THEN facts - 'name' - 'title'
        ELSE '{}'::jsonb
    END
$function$;
