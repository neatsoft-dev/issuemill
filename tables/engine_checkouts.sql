CREATE TABLE engine_checkouts (
  name text NOT NULL,
  seen_at timestamp(3) with time zone NOT NULL,
  CONSTRAINT engine_checkouts_pkey PRIMARY KEY (name)
);
