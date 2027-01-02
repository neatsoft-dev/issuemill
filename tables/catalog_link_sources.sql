CREATE TABLE catalog_link_sources (
  id uuid NOT NULL,
  slug character varying(100) NOT NULL,
  name character varying(60) NOT NULL,
  "position" integer NOT NULL,
  created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  updated_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  version integer DEFAULT 1 NOT NULL,
  tone text DEFAULT ''::text NOT NULL,
  CONSTRAINT catalog_link_sources_pkey PRIMARY KEY (id),
  CONSTRAINT catalog_link_sources_position_unique UNIQUE ("position") DEFERRABLE INITIALLY DEFERRED,
  CONSTRAINT catalog_link_sources_slug_unique UNIQUE (slug),
  CONSTRAINT catalog_link_sources_position_check CHECK (("position" >= 0)),
  CONSTRAINT catalog_link_sources_slug_check CHECK (((slug)::text ~ '^[a-z0-9]+(-[a-z0-9]+)*$'::text)),
  CONSTRAINT catalog_link_sources_tone_check CHECK ((char_length(tone) <= 1000)),
  CONSTRAINT catalog_link_sources_version_check CHECK ((version >= 1))
);

-- Referenced by: catalog_tracking_links CONSTRAINT catalog_tracking_links_source_id_fkey FOREIGN KEY (source_id) REFERENCES catalog_link_sources(id) ON DELETE CASCADE
