CREATE TABLE catalog_item_sizes (
  id uuid NOT NULL,
  item_id uuid NOT NULL,
  label character varying(40) NOT NULL,
  "position" integer NOT NULL,
  height_min_cm smallint,
  height_max_cm smallint,
  weight_min_kg smallint,
  weight_max_kg smallint,
  CONSTRAINT catalog_item_sizes_pkey PRIMARY KEY (id),
  CONSTRAINT catalog_item_sizes_position_unique UNIQUE (item_id, "position") DEFERRABLE INITIALLY DEFERRED,
  CONSTRAINT catalog_item_sizes_height_check CHECK ((((height_min_cm IS NULL) = (height_max_cm IS NULL)) AND (height_min_cm <= height_max_cm))),
  CONSTRAINT catalog_item_sizes_weight_check CHECK ((((weight_min_kg IS NULL) = (weight_max_kg IS NULL)) AND (weight_min_kg <= weight_max_kg)))
);

ALTER TABLE catalog_item_sizes ADD CONSTRAINT catalog_item_sizes_item_id_fkey FOREIGN KEY (item_id) REFERENCES catalog_items(id) ON DELETE CASCADE;

-- Referenced by: catalog_sold_out CONSTRAINT catalog_sold_out_size_id_fkey FOREIGN KEY (size_id) REFERENCES catalog_item_sizes(id) ON DELETE CASCADE
