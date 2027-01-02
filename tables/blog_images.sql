CREATE TABLE blog_images (
  id uuid NOT NULL,
  created_by integer NOT NULL,
  created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  CONSTRAINT blog_images_pkey PRIMARY KEY (id)
);

ALTER TABLE blog_images ADD CONSTRAINT blog_images_id_fkey FOREIGN KEY (id) REFERENCES images(id) ON DELETE CASCADE;
