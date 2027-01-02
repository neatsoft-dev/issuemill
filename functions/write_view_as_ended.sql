CREATE OR REPLACE FUNCTION write_view_as_ended()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
    UPDATE auth_sessions SET status = 3 WHERE id = OLD.session_id AND status = 1;
    INSERT INTO auth_audits (user_id, event_type, identifier)
    SELECT id, 50, 'operator:' || OLD.operator_id FROM users WHERE id = OLD.user_id;
    RETURN NULL;
END;
$function$;
