CREATE OR REPLACE FUNCTION delete_catalog_photo_image()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
    DELETE FROM images WHERE id = OLD.id;
    RETURN NULL;
END;
$function$;
