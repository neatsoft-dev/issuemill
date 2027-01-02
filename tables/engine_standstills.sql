CREATE TABLE engine_standstills (
  id uuid NOT NULL,
  group_id uuid NOT NULL,
  started_at timestamp(3) with time zone NOT NULL,
  ended_at timestamp(3) with time zone,
  CONSTRAINT engine_standstills_pkey PRIMARY KEY (id),
  CONSTRAINT engine_standstills_order CHECK (((ended_at IS NULL) OR (ended_at >= started_at)))
);

CREATE INDEX engine_standstills_by_time ON engine_standstills USING btree (started_at);
CREATE UNIQUE INDEX engine_standstills_one_open ON engine_standstills USING btree (group_id) WHERE ended_at IS NULL;

ALTER TABLE engine_standstills ADD CONSTRAINT engine_standstills_group_id_fkey FOREIGN KEY (group_id) REFERENCES groups(id) ON DELETE CASCADE;

-- Referenced by: engine_standstill_causes CONSTRAINT engine_standstill_causes_standstill_id_fkey FOREIGN KEY (standstill_id) REFERENCES engine_standstills(id) ON DELETE CASCADE
