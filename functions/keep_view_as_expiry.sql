CREATE OR REPLACE FUNCTION keep_view_as_expiry()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
    IF EXISTS (SELECT 1 FROM view_as_sessions WHERE session_id = NEW.id) THEN
        NEW.expires_at := OLD.expires_at;
    END IF;
    RETURN NEW;
END;
$function$;
