-- spy4x/issuemill#1446, from Seed's 2027_01_10_0002_blog_svg_covers.sql (spy4x/seed#1838): the
-- post files draw their covers as SVG code, so `cover_file` names a `.svg` file in
-- `libs/server/blog/seed-posts/covers/` as well as a `.webp` one. The name stays a slug with one of
-- the two endings, so it can never leave that folder, and it still needs `cover_alt`.
--
-- Only the check changes: no row is rewritten, and a second run drops and adds the same check.
ALTER TABLE blog_posts
    DROP CONSTRAINT IF EXISTS blog_posts_cover_file_check,
    ADD CONSTRAINT blog_posts_cover_file_check
        CHECK (cover_file IS NULL OR
            (cover_file ~ '^[a-z0-9]+(-[a-z0-9]+)*\.(svg|webp)$' AND cover_alt IS NOT NULL));
