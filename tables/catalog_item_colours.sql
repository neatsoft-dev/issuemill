CREATE TABLE catalog_item_colours (
  id uuid NOT NULL,
  item_id uuid NOT NULL,
  name jsonb NOT NULL,
  swatch character varying(7) NOT NULL,
  "position" integer NOT NULL,
  CONSTRAINT catalog_item_colours_pkey PRIMARY KEY (id),
  CONSTRAINT catalog_item_colours_position_unique UNIQUE (item_id, "position") DEFERRABLE INITIALLY DEFERRED,
  CONSTRAINT catalog_item_colours_name_check CHECK ((jsonb_typeof(name) = 'object'::text)),
  CONSTRAINT catalog_item_colours_swatch_check CHECK (((swatch)::text ~ '^#[0-9a-f]{6}$'::text))
);

ALTER TABLE catalog_item_colours ADD CONSTRAINT catalog_item_colours_item_id_fkey FOREIGN KEY (item_id) REFERENCES catalog_items(id) ON DELETE CASCADE;

-- Referenced by: catalog_photos CONSTRAINT catalog_photos_colour_id_fkey FOREIGN KEY (colour_id) REFERENCES catalog_item_colours(id) ON DELETE SET NULL
-- Referenced by: catalog_sold_out CONSTRAINT catalog_sold_out_colour_id_fkey FOREIGN KEY (colour_id) REFERENCES catalog_item_colours(id) ON DELETE CASCADE
