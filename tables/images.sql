CREATE TABLE images (
  id uuid NOT NULL,
  object_key character varying(200) NOT NULL,
  processed_at timestamp(3) with time zone,
  refused smallint,
  created_at timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  CONSTRAINT images_pkey PRIMARY KEY (id),
  CONSTRAINT images_object_key_unique UNIQUE (object_key)
);

CREATE TRIGGER images_queue_deletion AFTER DELETE ON images FOR EACH ROW EXECUTE FUNCTION queue_image_object_deletion();

-- Referenced by: blog_images CONSTRAINT blog_images_id_fkey FOREIGN KEY (id) REFERENCES images(id) ON DELETE CASCADE
-- Referenced by: catalog_photos CONSTRAINT catalog_photos_id_fkey FOREIGN KEY (id) REFERENCES images(id) ON DELETE CASCADE
-- Referenced by: image_variants CONSTRAINT image_variants_image_id_fkey FOREIGN KEY (image_id) REFERENCES images(id) ON DELETE CASCADE
