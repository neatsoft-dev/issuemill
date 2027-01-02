CREATE TABLE tags (
  id uuid NOT NULL,
  group_id uuid NOT NULL,
  name character varying(40) NOT NULL,
  color character varying(10) DEFAULT '#4b5563'::character varying NOT NULL,
  version integer DEFAULT 1 NOT NULL,
  change_sequence bigint NOT NULL,
  created_by_user_id integer,
  updated_by_user_id integer,
  created_at timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  updated_at timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  CONSTRAINT tags_pkey PRIMARY KEY (id),
  CONSTRAINT tags_change_sequence_check CHECK ((change_sequence >= 1)),
  CONSTRAINT tags_color_check CHECK (((color)::text ~ '^#[0-9a-f]{6}$'::text)),
  CONSTRAINT tags_name_check CHECK (((length(btrim((name)::text)) >= 1) AND (length(btrim((name)::text)) <= 40))),
  CONSTRAINT tags_version_check CHECK ((version >= 1))
);

CREATE INDEX idx_tags_created_by ON tags USING btree (created_by_user_id);
CREATE INDEX idx_tags_group_change_sequence ON tags USING btree (group_id, change_sequence);
CREATE UNIQUE INDEX idx_tags_group_name ON tags USING btree (group_id, lower(name::text));
CREATE INDEX idx_tags_updated_by ON tags USING btree (updated_by_user_id);

ALTER TABLE tags ADD CONSTRAINT tags_created_by_user_id_fkey FOREIGN KEY (created_by_user_id) REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE tags ADD CONSTRAINT tags_group_id_fkey FOREIGN KEY (group_id) REFERENCES groups(id) ON DELETE CASCADE;
ALTER TABLE tags ADD CONSTRAINT tags_updated_by_user_id_fkey FOREIGN KEY (updated_by_user_id) REFERENCES users(id) ON DELETE SET NULL;

-- Referenced by: note_tags CONSTRAINT note_tags_tag_id_fkey FOREIGN KEY (tag_id) REFERENCES tags(id) ON DELETE CASCADE
