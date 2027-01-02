CREATE TABLE tick_parked_events (
  id uuid NOT NULL,
  parked_id uuid NOT NULL,
  kind smallint NOT NULL,
  detail text NOT NULL,
  at timestamp(3) with time zone NOT NULL,
  pending_run_id uuid,
  CONSTRAINT tick_parked_events_pkey PRIMARY KEY (id),
  CONSTRAINT tick_parked_events_kind_check CHECK (((kind >= 1) AND (kind <= 4)))
);

CREATE UNIQUE INDEX tick_parked_events_one_end ON tick_parked_events USING btree (parked_id) WHERE kind = ANY (ARRAY[1, 3]);
CREATE INDEX tick_parked_pending ON tick_parked_events USING btree (pending_run_id) WHERE pending_run_id IS NOT NULL;
