CREATE OR REPLACE FUNCTION erase_deleted_push_credentials()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
    NEW.endpoint := '';
    NEW.auth := '';
    NEW.p256dh := '';
    RETURN NEW;
END;
$function$;
