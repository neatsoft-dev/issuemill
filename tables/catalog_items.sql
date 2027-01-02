CREATE TABLE catalog_items (
  id uuid NOT NULL,
  slug character varying(100) NOT NULL,
  category_id uuid,
  name jsonb NOT NULL,
  description jsonb DEFAULT '{}'::jsonb NOT NULL,
  material jsonb DEFAULT '{}'::jsonb NOT NULL,
  fit jsonb DEFAULT '{}'::jsonb NOT NULL,
  care jsonb DEFAULT '{}'::jsonb NOT NULL,
  price bigint NOT NULL,
  status character varying(16) DEFAULT 'draft'::character varying NOT NULL,
  published_at timestamp with time zone,
  created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  updated_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  version integer DEFAULT 1 NOT NULL,
  CONSTRAINT catalog_items_pkey PRIMARY KEY (id),
  CONSTRAINT catalog_items_slug_unique UNIQUE (slug),
  CONSTRAINT catalog_items_category_check CHECK ((((status)::text <> 'published'::text) OR (category_id IS NOT NULL))),
  CONSTRAINT catalog_items_price_check CHECK (((price >= 0) AND (price <= '1000000000000'::bigint))),
  CONSTRAINT catalog_items_published_check CHECK ((((status)::text = 'draft'::text) OR (published_at IS NOT NULL))),
  CONSTRAINT catalog_items_slug_check CHECK (((slug)::text ~ '^[a-z0-9]+(-[a-z0-9]+)*$'::text)),
  CONSTRAINT catalog_items_status_check CHECK (((status)::text = ANY ((ARRAY['draft'::character varying, 'published'::character varying, 'hidden'::character varying])::text[]))),
  CONSTRAINT catalog_items_texts_check CHECK (((jsonb_typeof(name) = 'object'::text) AND (jsonb_typeof(description) = 'object'::text) AND (jsonb_typeof(material) = 'object'::text) AND (jsonb_typeof(fit) = 'object'::text) AND (jsonb_typeof(care) = 'object'::text))),
  CONSTRAINT catalog_items_version_check CHECK ((version >= 1))
);

CREATE INDEX idx_catalog_items_category ON catalog_items USING btree (category_id);

ALTER TABLE catalog_items ADD CONSTRAINT catalog_items_category_id_fkey FOREIGN KEY (category_id) REFERENCES catalog_categories(id);

-- Referenced by: catalog_item_colours CONSTRAINT catalog_item_colours_item_id_fkey FOREIGN KEY (item_id) REFERENCES catalog_items(id) ON DELETE CASCADE
-- Referenced by: catalog_item_sizes CONSTRAINT catalog_item_sizes_item_id_fkey FOREIGN KEY (item_id) REFERENCES catalog_items(id) ON DELETE CASCADE
-- Referenced by: catalog_photos CONSTRAINT catalog_photos_item_id_fkey FOREIGN KEY (item_id) REFERENCES catalog_items(id) ON DELETE CASCADE
-- Referenced by: catalog_sold_out CONSTRAINT catalog_sold_out_item_id_fkey FOREIGN KEY (item_id) REFERENCES catalog_items(id) ON DELETE CASCADE
-- Referenced by: catalog_tracking_links CONSTRAINT catalog_tracking_links_item_id_fkey FOREIGN KEY (item_id) REFERENCES catalog_items(id) ON DELETE CASCADE
