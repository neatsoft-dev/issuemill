CREATE OR REPLACE FUNCTION end_view_as_of_session()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
    DELETE FROM view_as_sessions WHERE session_id = NEW.id;
    RETURN NULL;
END;
$function$;
