CREATE OR REPLACE FUNCTION queue_items_waiting_since_keep()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
    IF NEW.status <> 2 THEN
        NEW.waiting_since := NULL;
    ELSIF TG_OP = 'INSERT' OR OLD.status <> 2 OR NEW.waits_on IS DISTINCT FROM OLD.waits_on THEN
        NEW.waiting_since := NEW.updated_at;
    ELSE
        NEW.waiting_since := OLD.waiting_since;
    END IF;
    RETURN NEW;
END;
$function$;
