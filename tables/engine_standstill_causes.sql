CREATE TABLE engine_standstill_causes (
  id uuid NOT NULL,
  standstill_id uuid NOT NULL,
  key text NOT NULL,
  text text NOT NULL,
  began_at timestamp(3) with time zone NOT NULL,
  pushed_at timestamp(3) with time zone,
  CONSTRAINT engine_standstill_causes_pkey PRIMARY KEY (id),
  CONSTRAINT engine_standstill_causes_text_check CHECK ((char_length(text) <= 500))
);

CREATE INDEX engine_standstill_causes_by_stretch ON engine_standstill_causes USING btree (standstill_id, began_at);

ALTER TABLE engine_standstill_causes ADD CONSTRAINT engine_standstill_causes_standstill_id_fkey FOREIGN KEY (standstill_id) REFERENCES engine_standstills(id) ON DELETE CASCADE;
