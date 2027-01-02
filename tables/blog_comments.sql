CREATE TABLE blog_comments (
  id uuid NOT NULL,
  post_id uuid NOT NULL,
  user_id integer NOT NULL,
  body text NOT NULL,
  status character varying(16) DEFAULT 'pending'::character varying NOT NULL,
  created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  moderated_at timestamp with time zone,
  moderated_by integer,
  CONSTRAINT blog_comments_pkey PRIMARY KEY (id),
  CONSTRAINT blog_comments_body_check CHECK (((length(btrim(body)) >= 1) AND (length(body) <= 2000))),
  CONSTRAINT blog_comments_status_check CHECK (((status)::text = ANY ((ARRAY['pending'::character varying, 'approved'::character varying, 'removed'::character varying])::text[])))
);

CREATE INDEX idx_blog_comments_post_status_created ON blog_comments USING btree (post_id, status, created_at);
CREATE INDEX idx_blog_comments_status_created ON blog_comments USING btree (status, created_at);

ALTER TABLE blog_comments ADD CONSTRAINT blog_comments_post_id_fkey FOREIGN KEY (post_id) REFERENCES blog_posts(id) ON DELETE CASCADE;
ALTER TABLE blog_comments ADD CONSTRAINT blog_comments_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;
