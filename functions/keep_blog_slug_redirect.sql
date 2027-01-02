CREATE OR REPLACE FUNCTION keep_blog_slug_redirect()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
    DELETE FROM blog_slug_redirects WHERE slug = NEW.slug;
    IF TG_OP = 'UPDATE' AND OLD.published_at IS NOT NULL THEN
        INSERT INTO blog_slug_redirects (slug, post_id) VALUES (OLD.slug, NEW.id)
        ON CONFLICT (slug) DO UPDATE SET post_id = EXCLUDED.post_id, created_at = now();
    END IF;
    RETURN NULL;
END;
$function$;
