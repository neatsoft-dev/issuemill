CREATE TABLE image_variants (
  object_key character varying(200) NOT NULL,
  image_id uuid NOT NULL,
  content_type character varying(20) NOT NULL,
  width integer NOT NULL,
  height integer NOT NULL,
  CONSTRAINT image_variants_pkey PRIMARY KEY (object_key),
  CONSTRAINT image_variants_size_check CHECK (((width > 0) AND (height > 0)))
);

CREATE INDEX idx_image_variants_image ON image_variants USING btree (image_id);

ALTER TABLE image_variants ADD CONSTRAINT image_variants_image_id_fkey FOREIGN KEY (image_id) REFERENCES images(id) ON DELETE CASCADE;

CREATE TRIGGER image_variants_queue_deletion AFTER DELETE ON image_variants FOR EACH ROW EXECUTE FUNCTION queue_image_object_deletion();
