CREATE TABLE blog_channels (
  id uuid NOT NULL,
  name character varying(100) NOT NULL,
  kind character varying(16) NOT NULL,
  address character varying(2000) NOT NULL,
  utm_source character varying(60) NOT NULL,
  add_utm boolean DEFAULT true NOT NULL,
  languages text[] NOT NULL,
  starts_at timestamp with time zone,
  archived_at timestamp with time zone,
  created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  updated_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  version integer DEFAULT 1 NOT NULL,
  auto_post boolean DEFAULT false NOT NULL,
  CONSTRAINT blog_channels_pkey PRIMARY KEY (id),
  CONSTRAINT blog_channels_utm_source_unique UNIQUE (utm_source),
  CONSTRAINT blog_channels_address_check CHECK ((length(btrim((address)::text)) >= 1)),
  CONSTRAINT blog_channels_kind_check CHECK (((kind)::text = ANY ((ARRAY['devto'::character varying, 'telegram'::character varying, 'mastodon'::character varying, 'bluesky'::character varying, 'hashnode'::character varying, 'linkedin'::character varying, 'youtube'::character varying, 'x'::character varying, 'reddit'::character varying, 'hackernews'::character varying, 'newsletter'::character varying, 'other'::character varying])::text[]))),
  CONSTRAINT blog_channels_languages_check CHECK (((cardinality(languages) >= 1) AND (cardinality(languages) <= 20))),
  CONSTRAINT blog_channels_name_check CHECK ((length(btrim((name)::text)) >= 1)),
  CONSTRAINT blog_channels_utm_source_check CHECK (((utm_source)::text ~ '^[a-z0-9]+(-[a-z0-9]+)*$'::text)),
  CONSTRAINT blog_channels_version_check CHECK ((version >= 1))
);

CREATE UNIQUE INDEX blog_channels_name_unique ON blog_channels USING btree (lower(name::text));

-- Referenced by: blog_post_shares CONSTRAINT blog_post_shares_channel_id_fkey FOREIGN KEY (channel_id) REFERENCES blog_channels(id) ON DELETE RESTRICT
-- Referenced by: post_video_sends CONSTRAINT post_video_sends_channel_id_fkey FOREIGN KEY (channel_id) REFERENCES blog_channels(id) ON DELETE CASCADE
