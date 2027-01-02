CREATE SEQUENCE audit_events_id_seq;

CREATE TABLE audit_events (
  id bigint DEFAULT nextval('audit_events_id_seq'::regclass) NOT NULL,
  event_kind character varying(64) NOT NULL,
  actor_user_id integer,
  group_id uuid,
  request_id character varying(128),
  created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  target_user_id integer,
  entity_type character varying(32),
  entity_id uuid,
  details jsonb DEFAULT '{}'::jsonb NOT NULL,
  CONSTRAINT audit_events_pkey PRIMARY KEY (id),
  CONSTRAINT audit_events_kind_check CHECK (((length(btrim((event_kind)::text)) >= 1) AND (length(btrim((event_kind)::text)) <= 64)))
);

ALTER SEQUENCE audit_events_id_seq OWNED BY audit_events.id;

CREATE INDEX idx_audit_events_actor_created ON audit_events USING btree (actor_user_id, created_at DESC, id DESC);
CREATE INDEX idx_audit_events_created ON audit_events USING btree (created_at);
CREATE UNIQUE INDEX idx_audit_events_file_access_once ON audit_events USING btree (event_kind, actor_user_id, group_id, entity_id, (details ->> 'fileId'::text), request_id) WHERE (event_kind::text = ANY (ARRAY['operator.file_opened'::character varying, 'operator.file_downloaded'::character varying]::text[])) AND request_id IS NOT NULL;
CREATE INDEX idx_audit_events_group_id_desc ON audit_events USING btree (group_id, id DESC);
CREATE INDEX idx_audit_events_group_kind_created ON audit_events USING btree (group_id, event_kind, created_at DESC);

ALTER TABLE audit_events ADD CONSTRAINT audit_events_actor_user_id_fkey FOREIGN KEY (actor_user_id) REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE audit_events ADD CONSTRAINT audit_events_group_id_fkey FOREIGN KEY (group_id) REFERENCES groups(id) ON DELETE SET NULL;
ALTER TABLE audit_events ADD CONSTRAINT audit_events_target_user_id_fkey FOREIGN KEY (target_user_id) REFERENCES users(id) ON DELETE SET NULL;

CREATE TRIGGER erase_group_audit_details BEFORE UPDATE OF group_id ON audit_events FOR EACH ROW WHEN (old.group_id IS NOT NULL AND new.group_id IS NULL) EXECUTE FUNCTION erase_group_audit_details();
