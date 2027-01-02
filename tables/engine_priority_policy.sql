CREATE TABLE engine_priority_policy (
  id boolean DEFAULT true NOT NULL,
  wait_hours integer NOT NULL,
  updated_by integer NOT NULL,
  updated_at timestamp(3) with time zone DEFAULT now() NOT NULL,
  CONSTRAINT engine_priority_policy_pkey PRIMARY KEY (id),
  CONSTRAINT engine_priority_policy_id_check CHECK (id),
  CONSTRAINT engine_priority_policy_wait_hours_check CHECK (((wait_hours >= 0) AND (wait_hours <= 48)))
);
