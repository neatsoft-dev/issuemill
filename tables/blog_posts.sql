CREATE TABLE blog_posts (
  id uuid NOT NULL,
  slug character varying(100) NOT NULL,
  title character varying(200) NOT NULL,
  seo_title character varying(70),
  description character varying(300) NOT NULL,
  tldr text[] DEFAULT '{}'::text[] NOT NULL,
  topic character varying(50),
  cover_url character varying(2000),
  cover_alt character varying(300),
  body_md text DEFAULT ''::text NOT NULL,
  status character varying(16) DEFAULT 'draft'::character varying NOT NULL,
  publish_at timestamp with time zone,
  published_at timestamp with time zone,
  content_updated_at timestamp with time zone,
  author_id integer,
  author_name character varying(101),
  newsletter_list character varying(64),
  newsletter_sent_at timestamp with time zone,
  newsletter_recipients integer,
  created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  updated_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  version integer DEFAULT 1 NOT NULL,
  language text NOT NULL,
  translation_of uuid,
  reading_minutes integer GENERATED ALWAYS AS (blog_reading_minutes(body_md)) STORED,
  author_url character varying(2000),
  intro character varying(600),
  related_feature character varying(100),
  cover_file character varying(120),
  crossposted_at timestamp with time zone,
  devto_url character varying(2000),
  CONSTRAINT blog_posts_pkey PRIMARY KEY (id),
  CONSTRAINT blog_posts_slug_unique UNIQUE (slug),
  CONSTRAINT blog_posts_author_url_check CHECK (((author_url IS NULL) OR ((author_url)::text ~~ 'https://%'::text))),
  CONSTRAINT blog_posts_body_check CHECK ((length(body_md) <= 200000)),
  CONSTRAINT blog_posts_cover_check CHECK (((cover_url IS NULL) OR (((cover_url)::text ~~ 'https://%'::text) AND (cover_alt IS NOT NULL)))),
  CONSTRAINT blog_posts_cover_file_check CHECK (((cover_file IS NULL) OR (((cover_file)::text ~ '^[a-z0-9]+(-[a-z0-9]+)*\.(svg|webp)$'::text) AND (cover_alt IS NOT NULL)))),
  CONSTRAINT blog_posts_devto_url_check CHECK (((devto_url IS NULL) OR (((devto_url)::text ~~ 'https://%'::text) AND (crossposted_at IS NOT NULL)))),
  CONSTRAINT blog_posts_language_check CHECK (((length(language) >= 2) AND (length(language) <= 35))),
  CONSTRAINT blog_posts_published_check CHECK ((((status)::text <> 'published'::text) OR ((publish_at IS NOT NULL) AND (published_at IS NOT NULL)))),
  CONSTRAINT blog_posts_related_feature_check CHECK (((related_feature IS NULL) OR ((related_feature)::text ~ '^[a-z0-9]+(-[a-z0-9]+)*$'::text))),
  CONSTRAINT blog_posts_scheduled_check CHECK ((((status)::text <> 'scheduled'::text) OR (publish_at IS NOT NULL))),
  CONSTRAINT blog_posts_slug_check CHECK (((slug)::text ~ '^[a-z0-9]+(-[a-z0-9]+)*$'::text)),
  CONSTRAINT blog_posts_status_check CHECK (((status)::text = ANY ((ARRAY['draft'::character varying, 'scheduled'::character varying, 'published'::character varying])::text[]))),
  CONSTRAINT blog_posts_tldr_check CHECK ((cardinality(tldr) <= 5)),
  CONSTRAINT blog_posts_translation_check CHECK ((translation_of <> id)),
  CONSTRAINT blog_posts_version_check CHECK ((version >= 1))
);

CREATE UNIQUE INDEX blog_posts_translation_language_unique ON blog_posts USING btree (translation_of, language) WHERE translation_of IS NOT NULL;
CREATE INDEX idx_blog_posts_language_published ON blog_posts USING btree (language, published_at DESC) WHERE status::text = 'published'::text;
CREATE INDEX idx_blog_posts_published ON blog_posts USING btree (published_at DESC) WHERE status::text = 'published'::text;
CREATE INDEX idx_blog_posts_topic_published ON blog_posts USING btree (topic, published_at DESC) WHERE status::text = 'published'::text;
CREATE INDEX idx_blog_posts_updated ON blog_posts USING btree (updated_at DESC, id DESC);

ALTER TABLE blog_posts ADD CONSTRAINT blog_posts_translation_of_fkey FOREIGN KEY (translation_of) REFERENCES blog_posts(id) ON DELETE SET NULL;

CREATE TRIGGER blog_posts_slug_insert AFTER INSERT ON blog_posts FOR EACH ROW EXECUTE FUNCTION keep_blog_slug_redirect();
CREATE TRIGGER blog_posts_slug_update AFTER UPDATE OF slug ON blog_posts FOR EACH ROW WHEN (old.slug::text IS DISTINCT FROM new.slug::text) EXECUTE FUNCTION keep_blog_slug_redirect();

-- Referenced by: blog_comments CONSTRAINT blog_comments_post_id_fkey FOREIGN KEY (post_id) REFERENCES blog_posts(id) ON DELETE CASCADE
-- Referenced by: blog_post_revisions CONSTRAINT blog_post_revisions_post_id_fkey FOREIGN KEY (post_id) REFERENCES blog_posts(id) ON DELETE CASCADE
-- Referenced by: blog_post_shares CONSTRAINT blog_post_shares_post_id_fkey FOREIGN KEY (post_id) REFERENCES blog_posts(id) ON DELETE CASCADE
-- Referenced by: blog_posts CONSTRAINT blog_posts_translation_of_fkey FOREIGN KEY (translation_of) REFERENCES blog_posts(id) ON DELETE SET NULL
-- Referenced by: blog_slug_redirects CONSTRAINT blog_slug_redirects_post_id_fkey FOREIGN KEY (post_id) REFERENCES blog_posts(id) ON DELETE CASCADE
-- Referenced by: post_video_uploads CONSTRAINT post_video_uploads_post_id_fkey FOREIGN KEY (post_id) REFERENCES blog_posts(id) ON DELETE CASCADE
-- Referenced by: post_videos CONSTRAINT post_videos_post_id_fkey FOREIGN KEY (post_id) REFERENCES blog_posts(id) ON DELETE CASCADE
