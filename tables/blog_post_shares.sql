CREATE TABLE blog_post_shares (
  id uuid NOT NULL,
  post_id uuid NOT NULL,
  channel_id uuid NOT NULL,
  status character varying(16) NOT NULL,
  url character varying(2000),
  shared_at timestamp with time zone,
  skip_reason character varying(200),
  automatic boolean DEFAULT false NOT NULL,
  error character varying(500),
  created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  updated_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  read_error character varying(500),
  read_failed_at timestamp with time zone,
  post_attempted_at timestamp with time zone,
  CONSTRAINT blog_post_shares_pkey PRIMARY KEY (id),
  CONSTRAINT blog_post_shares_post_channel_unique UNIQUE (post_id, channel_id),
  CONSTRAINT blog_post_shares_read_error_check CHECK (((read_error IS NULL) = (read_failed_at IS NULL))),
  CONSTRAINT blog_post_shares_skip_reason_check CHECK (((skip_reason IS NULL) OR ((status)::text = 'skipped'::text))),
  CONSTRAINT blog_post_shares_status_check CHECK (((status)::text = ANY ((ARRAY['todo'::character varying, 'suggested'::character varying, 'posted'::character varying, 'skipped'::character varying])::text[]))),
  CONSTRAINT blog_post_shares_url_check CHECK (((url IS NULL) OR ((url)::text ~~ 'https://%'::text)))
);

CREATE INDEX idx_blog_post_shares_channel ON blog_post_shares USING btree (channel_id);

ALTER TABLE blog_post_shares ADD CONSTRAINT blog_post_shares_channel_id_fkey FOREIGN KEY (channel_id) REFERENCES blog_channels(id) ON DELETE RESTRICT;
ALTER TABLE blog_post_shares ADD CONSTRAINT blog_post_shares_post_id_fkey FOREIGN KEY (post_id) REFERENCES blog_posts(id) ON DELETE CASCADE;

-- Referenced by: blog_share_results CONSTRAINT blog_share_results_share_id_fkey FOREIGN KEY (share_id) REFERENCES blog_post_shares(id) ON DELETE CASCADE
