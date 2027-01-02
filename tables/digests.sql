CREATE TABLE digests (
  id uuid NOT NULL,
  at timestamp(3) with time zone NOT NULL,
  since timestamp(3) with time zone NOT NULL,
  text text NOT NULL,
  facts jsonb NOT NULL,
  summary text,
  CONSTRAINT digests_pkey PRIMARY KEY (id)
);

CREATE INDEX digests_by_at ON digests USING btree (at DESC);
