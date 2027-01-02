CREATE OR REPLACE FUNCTION queue_items_blocked_at_keep()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
    IF NEW.status <> 5 THEN
        NEW.blocked_at := NULL;
    ELSIF TG_OP = 'INSERT' OR OLD.status <> 5 THEN
        NEW.blocked_at := NEW.updated_at;
    ELSIF NEW.reason IS DISTINCT FROM OLD.reason AND NEW.updated_at <> OLD.updated_at THEN
        NEW.blocked_at := NEW.updated_at;
    ELSE
        NEW.blocked_at := OLD.blocked_at;
    END IF;
    RETURN NEW;
END;
$function$;
