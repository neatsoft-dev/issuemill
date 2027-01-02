CREATE TABLE outbox_events (
  id uuid NOT NULL,
  event_kind character varying(64) NOT NULL,
  aggregate_type character varying(64) NOT NULL,
  aggregate_id uuid NOT NULL,
  aggregate_version bigint NOT NULL,
  group_id uuid,
  actor_user_id integer,
  attempt_count integer DEFAULT 0 NOT NULL,
  available_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  claimed_at timestamp with time zone,
  processed_at timestamp with time zone,
  last_error_code character varying(64),
  created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  cancelled_at timestamp with time zone,
  request_id text,
  client_ip text,
  CONSTRAINT outbox_events_pkey PRIMARY KEY (id),
  CONSTRAINT outbox_events_aggregate_type_check CHECK (((length(btrim((aggregate_type)::text)) >= 1) AND (length(btrim((aggregate_type)::text)) <= 64))),
  CONSTRAINT outbox_events_aggregate_version_check CHECK ((aggregate_version >= 1)),
  CONSTRAINT outbox_events_attempt_count_check CHECK ((attempt_count >= 0)),
  CONSTRAINT outbox_events_group_actor_check CHECK (((group_id IS NULL) = (actor_user_id IS NULL))),
  CONSTRAINT outbox_events_kind_check CHECK (((length(btrim((event_kind)::text)) >= 1) AND (length(btrim((event_kind)::text)) <= 64)))
);

CREATE INDEX idx_outbox_events_actor_user_id ON outbox_events USING btree (actor_user_id);
CREATE UNIQUE INDEX idx_outbox_events_aggregate_version_kind ON outbox_events USING btree (aggregate_type, aggregate_id, aggregate_version, event_kind);
CREATE INDEX idx_outbox_events_available ON outbox_events USING btree (available_at, created_at) WHERE processed_at IS NULL;

ALTER TABLE outbox_events ADD CONSTRAINT outbox_events_actor_user_id_fkey FOREIGN KEY (actor_user_id) REFERENCES users(id) ON DELETE RESTRICT;
ALTER TABLE outbox_events ADD CONSTRAINT outbox_events_group_id_fkey FOREIGN KEY (group_id) REFERENCES groups(id) ON DELETE CASCADE;
