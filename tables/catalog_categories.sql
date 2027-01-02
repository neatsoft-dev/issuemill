CREATE TABLE catalog_categories (
  id uuid NOT NULL,
  slug character varying(100) NOT NULL,
  name jsonb NOT NULL,
  "position" integer NOT NULL,
  created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  updated_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  version integer DEFAULT 1 NOT NULL,
  CONSTRAINT catalog_categories_pkey PRIMARY KEY (id),
  CONSTRAINT catalog_categories_position_unique UNIQUE ("position") DEFERRABLE INITIALLY DEFERRED,
  CONSTRAINT catalog_categories_slug_unique UNIQUE (slug),
  CONSTRAINT catalog_categories_name_check CHECK ((jsonb_typeof(name) = 'object'::text)),
  CONSTRAINT catalog_categories_position_check CHECK (("position" >= 0)),
  CONSTRAINT catalog_categories_slug_check CHECK (((slug)::text ~ '^[a-z0-9]+(-[a-z0-9]+)*$'::text)),
  CONSTRAINT catalog_categories_version_check CHECK ((version >= 1))
);

-- Referenced by: catalog_items CONSTRAINT catalog_items_category_id_fkey FOREIGN KEY (category_id) REFERENCES catalog_categories(id)
