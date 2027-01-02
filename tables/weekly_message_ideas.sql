CREATE TABLE weekly_message_ideas (
  id uuid NOT NULL,
  message_id uuid NOT NULL,
  "position" smallint NOT NULL,
  issue text NOT NULL,
  project text NOT NULL,
  title text NOT NULL,
  excerpt text NOT NULL,
  url text NOT NULL,
  priority text NOT NULL,
  decision text,
  decided_at timestamp(3) with time zone,
  decided_by integer,
  skip_until timestamp(3) with time zone,
  sync_status text,
  sync_action text,
  sync_error text,
  synced_at timestamp(3) with time zone,
  CONSTRAINT weekly_message_ideas_pkey PRIMARY KEY (id),
  CONSTRAINT weekly_message_ideas_message_id_issue_key UNIQUE (message_id, issue),
  CONSTRAINT weekly_message_ideas_message_id_position_key UNIQUE (message_id, "position"),
  CONSTRAINT weekly_message_ideas_decision_check CHECK (((decision IS NULL) OR (decision = ANY (ARRAY['approve'::text, 'skip'::text])))),
  CONSTRAINT weekly_message_ideas_issue_check CHECK ((issue ~ '^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+#[0-9]+$'::text)),
  CONSTRAINT weekly_message_ideas_position_check CHECK (("position" >= 0)),
  CONSTRAINT weekly_message_ideas_priority_check CHECK ((priority = ANY (ARRAY['p4-low'::text, 'p5-someday'::text]))),
  CONSTRAINT weekly_message_ideas_sync_action_check CHECK (((sync_action IS NULL) OR (sync_action = ANY (ARRAY['approve'::text, 'undo_approve'::text])))),
  CONSTRAINT weekly_message_ideas_sync_status_check CHECK (((sync_status IS NULL) OR (sync_status = ANY (ARRAY['pending'::text, 'applied'::text, 'failed'::text]))))
);

CREATE INDEX weekly_message_ideas_by_issue ON weekly_message_ideas USING btree (lower(issue), id DESC);
CREATE INDEX weekly_message_ideas_pending_sync ON weekly_message_ideas USING btree (id) WHERE sync_status = 'pending'::text;

ALTER TABLE weekly_message_ideas ADD CONSTRAINT weekly_message_ideas_decided_by_fkey FOREIGN KEY (decided_by) REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE weekly_message_ideas ADD CONSTRAINT weekly_message_ideas_message_id_fkey FOREIGN KEY (message_id) REFERENCES weekly_messages(id) ON DELETE CASCADE;
