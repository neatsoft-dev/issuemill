CREATE TABLE blog_share_results (
  id uuid NOT NULL,
  share_id uuid NOT NULL,
  read_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  source character varying(8) NOT NULL,
  views integer,
  reactions integer,
  comments integer,
  score integer,
  CONSTRAINT blog_share_results_pkey PRIMARY KEY (id),
  CONSTRAINT blog_share_results_any_check CHECK ((num_nonnulls(views, reactions, comments, score) >= 1)),
  CONSTRAINT blog_share_results_counts_check CHECK ((((views IS NULL) OR (views >= 0)) AND ((reactions IS NULL) OR (reactions >= 0)) AND ((comments IS NULL) OR (comments >= 0)) AND ((score IS NULL) OR (score >= 0)))),
  CONSTRAINT blog_share_results_source_check CHECK (((source)::text = ANY ((ARRAY['job'::character varying, 'hand'::character varying])::text[])))
);

CREATE INDEX idx_blog_share_results_share ON blog_share_results USING btree (share_id, read_at DESC);

ALTER TABLE blog_share_results ADD CONSTRAINT blog_share_results_share_id_fkey FOREIGN KEY (share_id) REFERENCES blog_post_shares(id) ON DELETE CASCADE;
