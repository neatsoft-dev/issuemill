CREATE OR REPLACE FUNCTION erase_group_audit_details()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
    NEW.details := erased_group_details(NEW.event_kind, NEW.details);
    RETURN NEW;
END;
$function$;
