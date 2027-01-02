CREATE TABLE notes (
  id uuid NOT NULL,
  group_id uuid NOT NULL,
  title character varying(200) NOT NULL,
  body text DEFAULT ''::text NOT NULL,
  version integer DEFAULT 1 NOT NULL,
  change_sequence bigint NOT NULL,
  created_by_user_id integer,
  updated_by_user_id integer,
  created_at timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  updated_at timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  deleted_at timestamp(3) with time zone,
  search_vector tsvector GENERATED ALWAYS AS ((setweight(to_tsvector('simple'::regconfig, (title)::text), 'A'::"char") || setweight(to_tsvector('simple'::regconfig, body), 'B'::"char"))) STORED,
  CONSTRAINT notes_pkey PRIMARY KEY (id),
  CONSTRAINT notes_body_check CHECK ((length(body) <= 10000)),
  CONSTRAINT notes_change_sequence_check CHECK ((change_sequence >= 1)),
  CONSTRAINT notes_title_check CHECK (((length(btrim((title)::text)) >= 1) AND (length(btrim((title)::text)) <= 200))),
  CONSTRAINT notes_version_check CHECK ((version >= 1))
);

CREATE INDEX idx_notes_created_by ON notes USING btree (created_by_user_id);
CREATE INDEX idx_notes_deleted_at ON notes USING btree (deleted_at) WHERE deleted_at IS NOT NULL;
CREATE INDEX idx_notes_group_change_sequence ON notes USING btree (group_id, change_sequence);
CREATE INDEX idx_notes_group_created_active ON notes USING btree (group_id, created_at) WHERE deleted_at IS NULL;
CREATE INDEX idx_notes_group_search_vector_active ON notes USING gin (group_id, search_vector) WHERE deleted_at IS NULL;
CREATE INDEX idx_notes_group_updated_id_active ON notes USING btree (group_id, updated_at DESC, id) WHERE deleted_at IS NULL;
CREATE INDEX idx_notes_group_updated_id_deleted ON notes USING btree (group_id, updated_at DESC, id) WHERE deleted_at IS NOT NULL;
CREATE INDEX idx_notes_updated_by ON notes USING btree (updated_by_user_id);

ALTER TABLE notes ADD CONSTRAINT notes_created_by_user_id_fkey FOREIGN KEY (created_by_user_id) REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE notes ADD CONSTRAINT notes_group_id_fkey FOREIGN KEY (group_id) REFERENCES groups(id) ON DELETE CASCADE;
ALTER TABLE notes ADD CONSTRAINT notes_updated_by_user_id_fkey FOREIGN KEY (updated_by_user_id) REFERENCES users(id) ON DELETE SET NULL;

-- Referenced by: note_attachments CONSTRAINT note_attachments_note_id_fkey FOREIGN KEY (note_id) REFERENCES notes(id) ON DELETE CASCADE
-- Referenced by: note_tags CONSTRAINT note_tags_note_id_fkey FOREIGN KEY (note_id) REFERENCES notes(id) ON DELETE CASCADE
