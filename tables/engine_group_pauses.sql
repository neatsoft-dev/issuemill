CREATE TABLE engine_group_pauses (
  group_id uuid NOT NULL,
  reason text NOT NULL,
  until timestamp(3) with time zone,
  updated_by integer NOT NULL,
  updated_at timestamp(3) with time zone DEFAULT now() NOT NULL,
  CONSTRAINT engine_group_pauses_pkey PRIMARY KEY (group_id),
  CONSTRAINT engine_group_pauses_reason_check CHECK ((reason <> ''::text))
);

ALTER TABLE engine_group_pauses ADD CONSTRAINT engine_group_pauses_group_id_fkey FOREIGN KEY (group_id) REFERENCES groups(id) ON DELETE CASCADE;
