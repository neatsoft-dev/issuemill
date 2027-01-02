CREATE OR REPLACE FUNCTION queue_user_picture_deletion()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
    IF OLD.picture_id IS NOT NULL
        AND (TG_OP = 'DELETE' OR NEW.picture_id IS DISTINCT FROM OLD.picture_id) THEN
        INSERT INTO file_deletions (object_key) VALUES ('pictures/' || OLD.picture_id)
        ON CONFLICT DO NOTHING;
        DELETE FROM images WHERE id = OLD.picture_id;
    END IF;
    RETURN NULL;
END;
$function$;
