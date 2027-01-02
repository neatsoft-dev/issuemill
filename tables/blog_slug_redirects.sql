CREATE TABLE blog_slug_redirects (
  slug character varying(100) NOT NULL,
  post_id uuid NOT NULL,
  created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  CONSTRAINT blog_slug_redirects_pkey PRIMARY KEY (slug)
);

CREATE INDEX idx_blog_slug_redirects_post ON blog_slug_redirects USING btree (post_id);

ALTER TABLE blog_slug_redirects ADD CONSTRAINT blog_slug_redirects_post_id_fkey FOREIGN KEY (post_id) REFERENCES blog_posts(id) ON DELETE CASCADE;
