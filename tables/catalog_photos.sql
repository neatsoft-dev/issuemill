CREATE TABLE catalog_photos (
  id uuid NOT NULL,
  item_id uuid NOT NULL,
  colour_id uuid,
  alt jsonb DEFAULT '{}'::jsonb NOT NULL,
  "position" integer NOT NULL,
  created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  CONSTRAINT catalog_photos_pkey PRIMARY KEY (id),
  CONSTRAINT catalog_photos_position_unique UNIQUE (item_id, "position") DEFERRABLE INITIALLY DEFERRED,
  CONSTRAINT catalog_photos_alt_check CHECK ((jsonb_typeof(alt) = 'object'::text))
);

CREATE INDEX idx_catalog_photos_colour ON catalog_photos USING btree (colour_id);

ALTER TABLE catalog_photos ADD CONSTRAINT catalog_photos_colour_id_fkey FOREIGN KEY (colour_id) REFERENCES catalog_item_colours(id) ON DELETE SET NULL;
ALTER TABLE catalog_photos ADD CONSTRAINT catalog_photos_id_fkey FOREIGN KEY (id) REFERENCES images(id) ON DELETE CASCADE;
ALTER TABLE catalog_photos ADD CONSTRAINT catalog_photos_item_id_fkey FOREIGN KEY (item_id) REFERENCES catalog_items(id) ON DELETE CASCADE;

CREATE TRIGGER catalog_photos_delete_image AFTER DELETE ON catalog_photos FOR EACH ROW EXECUTE FUNCTION delete_catalog_photo_image();
