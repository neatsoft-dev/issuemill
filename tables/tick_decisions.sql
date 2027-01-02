CREATE TABLE tick_decisions (
  id uuid NOT NULL,
  tick_id uuid NOT NULL,
  at timestamp(3) with time zone NOT NULL,
  project text,
  issue text,
  kind smallint NOT NULL,
  reason text NOT NULL,
  rank integer,
  waits_on text[] DEFAULT '{}'::text[] NOT NULL,
  CONSTRAINT tick_decisions_pkey PRIMARY KEY (id),
  CONSTRAINT tick_decisions_kind_check CHECK (((kind >= 1) AND (kind <= 16)))
);

CREATE INDEX tick_decisions_by_at ON tick_decisions USING btree (at DESC);
CREATE INDEX tick_decisions_by_tick ON tick_decisions USING btree (tick_id, id);
CREATE INDEX tick_decisions_refusals ON tick_decisions USING btree (reason, project) WHERE kind = 2 AND issue IS NULL;
