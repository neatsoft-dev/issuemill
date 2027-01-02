CREATE TABLE post_video_sends (
  id uuid NOT NULL,
  video_id uuid NOT NULL,
  channel_id uuid NOT NULL,
  cut_version integer NOT NULL,
  status smallint DEFAULT 1 NOT NULL,
  url character varying(2000),
  error character varying(500),
  created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  updated_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  attempted_at timestamp with time zone,
  CONSTRAINT post_video_sends_pkey PRIMARY KEY (id),
  CONSTRAINT post_video_sends_video_channel_cut_key UNIQUE (video_id, channel_id, cut_version),
  CONSTRAINT post_video_sends_cut_version_check CHECK ((cut_version >= 1)),
  CONSTRAINT post_video_sends_status_check CHECK ((status = ANY (ARRAY[1, 2, 3, 4])))
);

CREATE INDEX idx_post_video_sends_channel ON post_video_sends USING btree (channel_id);

ALTER TABLE post_video_sends ADD CONSTRAINT post_video_sends_channel_id_fkey FOREIGN KEY (channel_id) REFERENCES blog_channels(id) ON DELETE CASCADE;
ALTER TABLE post_video_sends ADD CONSTRAINT post_video_sends_video_id_fkey FOREIGN KEY (video_id) REFERENCES post_videos(id) ON DELETE CASCADE;
