CREATE TABLE catalog_sold_out (
  item_id uuid NOT NULL,
  colour_id uuid,
  size_id uuid,
  CONSTRAINT catalog_sold_out_unique UNIQUE NULLS NOT DISTINCT (item_id, colour_id, size_id)
);

ALTER TABLE catalog_sold_out ADD CONSTRAINT catalog_sold_out_colour_id_fkey FOREIGN KEY (colour_id) REFERENCES catalog_item_colours(id) ON DELETE CASCADE;
ALTER TABLE catalog_sold_out ADD CONSTRAINT catalog_sold_out_item_id_fkey FOREIGN KEY (item_id) REFERENCES catalog_items(id) ON DELETE CASCADE;
ALTER TABLE catalog_sold_out ADD CONSTRAINT catalog_sold_out_size_id_fkey FOREIGN KEY (size_id) REFERENCES catalog_item_sizes(id) ON DELETE CASCADE;
