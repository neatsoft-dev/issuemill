CREATE TABLE catalog_tracking_links (
  id uuid NOT NULL,
  item_id uuid NOT NULL,
  source_id uuid NOT NULL,
  code character varying(32) NOT NULL,
  umami_link_id uuid,
  created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  CONSTRAINT catalog_tracking_links_pkey PRIMARY KEY (id),
  CONSTRAINT catalog_tracking_links_code_unique UNIQUE (code),
  CONSTRAINT catalog_tracking_links_item_source_unique UNIQUE (item_id, source_id),
  CONSTRAINT catalog_tracking_links_code_check CHECK (((code)::text ~ '^[A-Za-z0-9_-]{8,32}$'::text))
);

CREATE INDEX idx_catalog_tracking_links_source ON catalog_tracking_links USING btree (source_id);

ALTER TABLE catalog_tracking_links ADD CONSTRAINT catalog_tracking_links_item_id_fkey FOREIGN KEY (item_id) REFERENCES catalog_items(id) ON DELETE CASCADE;
ALTER TABLE catalog_tracking_links ADD CONSTRAINT catalog_tracking_links_source_id_fkey FOREIGN KEY (source_id) REFERENCES catalog_link_sources(id) ON DELETE CASCADE;
