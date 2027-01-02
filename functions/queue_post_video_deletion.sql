CREATE OR REPLACE FUNCTION queue_post_video_deletion()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
    kept TEXT[] := '{}';
BEGIN
    IF TG_OP = 'UPDATE' THEN
        kept := ARRAY(
            SELECT key FROM unnest(ARRAY[NEW.file_key, NEW.captions_key, NEW.thumbnail_key]) AS key
            WHERE key IS NOT NULL
            UNION ALL
            SELECT value FROM jsonb_each_text(NEW.thumbnail_candidates)
        );
    END IF;
    INSERT INTO file_deletions (object_key)
    SELECT held.key FROM (
        SELECT unnest(ARRAY[OLD.file_key, OLD.captions_key, OLD.thumbnail_key]) AS key
        UNION
        SELECT value FROM jsonb_each_text(OLD.thumbnail_candidates)
    ) AS held
    WHERE held.key IS NOT NULL AND held.key <> ALL (kept)
    ON CONFLICT DO NOTHING;
    -- An AFTER trigger's return value is ignored.
    RETURN NULL;
END;
$function$;
