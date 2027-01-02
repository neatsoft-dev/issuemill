CREATE TABLE billing_gifts (
  id uuid NOT NULL,
  group_id uuid NOT NULL,
  plan_id character varying(64) NOT NULL,
  reason text NOT NULL,
  given_by integer NOT NULL,
  given_at timestamp with time zone NOT NULL,
  ends_at timestamp with time zone,
  ended_at timestamp with time zone,
  ended_by integer,
  end_note text,
  end_warned_at timestamp with time zone,
  CONSTRAINT billing_gifts_pkey PRIMARY KEY (id),
  CONSTRAINT billing_gifts_end_note_check CHECK (((end_note IS NULL) OR (length(end_note) <= 200))),
  CONSTRAINT billing_gifts_ends_at_check CHECK (((ends_at IS NULL) OR (ends_at > given_at))),
  CONSTRAINT billing_gifts_reason_check CHECK (((length(btrim(reason)) >= 1) AND (length(btrim(reason)) <= 200)))
);

CREATE UNIQUE INDEX idx_billing_gifts_open ON billing_gifts USING btree (group_id) WHERE ended_at IS NULL;

ALTER TABLE billing_gifts ADD CONSTRAINT billing_gifts_group_id_fkey FOREIGN KEY (group_id) REFERENCES groups(id) ON DELETE CASCADE;
