CREATE TABLE blog_post_revisions (
  id uuid NOT NULL,
  post_id uuid NOT NULL,
  slug character varying(100) NOT NULL,
  title character varying(200) NOT NULL,
  seo_title character varying(70),
  description character varying(300) NOT NULL,
  tldr text[] DEFAULT '{}'::text[] NOT NULL,
  topic character varying(50),
  cover_url character varying(2000),
  cover_alt character varying(300),
  author_url character varying(2000),
  body_md text NOT NULL,
  language text NOT NULL,
  translation_of uuid,
  saved_by_id integer,
  saved_by_name character varying(320),
  created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  intro character varying(600),
  related_feature character varying(100),
  CONSTRAINT blog_post_revisions_pkey PRIMARY KEY (id)
);

CREATE INDEX idx_blog_post_revisions_post ON blog_post_revisions USING btree (post_id, created_at DESC, id DESC);

ALTER TABLE blog_post_revisions ADD CONSTRAINT blog_post_revisions_post_id_fkey FOREIGN KEY (post_id) REFERENCES blog_posts(id) ON DELETE CASCADE;
