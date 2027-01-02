CREATE TABLE group_change_tombstones (
  group_id uuid NOT NULL,
  kind text NOT NULL,
  entity_id uuid NOT NULL,
  change_sequence bigint NOT NULL,
  created_at timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  CONSTRAINT group_change_tombstones_pkey PRIMARY KEY (group_id, kind, entity_id),
  CONSTRAINT group_change_tombstones_change_sequence_check CHECK ((change_sequence >= 1)),
  CONSTRAINT group_change_tombstones_kind_check CHECK (((length(kind) >= 1) AND (length(kind) <= 40)))
);

CREATE INDEX idx_group_change_tombstones_created_at ON group_change_tombstones USING btree (created_at);
CREATE INDEX idx_group_change_tombstones_group_sequence ON group_change_tombstones USING btree (group_id, change_sequence);

ALTER TABLE group_change_tombstones ADD CONSTRAINT group_change_tombstones_group_id_fkey FOREIGN KEY (group_id) REFERENCES groups(id) ON DELETE CASCADE;
