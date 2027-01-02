CREATE TABLE note_attachments (
  id uuid NOT NULL,
  note_id uuid NOT NULL,
  object_key character varying(200) NOT NULL,
  name character varying(255) NOT NULL,
  content_type character varying(100) NOT NULL,
  size_bytes integer NOT NULL,
  created_by_user_id integer,
  created_at timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  CONSTRAINT note_attachments_pkey PRIMARY KEY (id),
  CONSTRAINT note_attachments_object_key_unique UNIQUE (object_key),
  CONSTRAINT note_attachments_name_check CHECK (((length(btrim((name)::text)) >= 1) AND (length(btrim((name)::text)) <= 255))),
  CONSTRAINT note_attachments_size_check CHECK ((size_bytes >= 1))
);

CREATE INDEX idx_note_attachments_created_by ON note_attachments USING btree (created_by_user_id);
CREATE INDEX idx_note_attachments_note ON note_attachments USING btree (note_id, created_at, id);

ALTER TABLE note_attachments ADD CONSTRAINT note_attachments_created_by_user_id_fkey FOREIGN KEY (created_by_user_id) REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE note_attachments ADD CONSTRAINT note_attachments_note_id_fkey FOREIGN KEY (note_id) REFERENCES notes(id) ON DELETE CASCADE;

CREATE TRIGGER note_attachments_queue_deletion AFTER DELETE ON note_attachments FOR EACH ROW EXECUTE FUNCTION queue_attachment_deletion();
