CREATE TABLE group_members (
  group_id uuid NOT NULL,
  user_id integer NOT NULL,
  role smallint NOT NULL,
  added_by_user_id integer,
  created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  updated_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  CONSTRAINT group_members_pkey PRIMARY KEY (group_id, user_id),
  CONSTRAINT group_members_role_check CHECK (((role >= 1) AND (role <= 4)))
);

CREATE UNIQUE INDEX group_members_one_owner_key ON group_members USING btree (group_id) WHERE role = 4;
CREATE INDEX idx_group_members_added_by ON group_members USING btree (added_by_user_id);
CREATE INDEX idx_group_members_group_role ON group_members USING btree (group_id, role);
CREATE INDEX idx_group_members_user_group_role ON group_members USING btree (user_id, group_id) INCLUDE (role);

ALTER TABLE group_members ADD CONSTRAINT group_members_added_by_user_id_fkey FOREIGN KEY (added_by_user_id) REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE group_members ADD CONSTRAINT group_members_group_id_fkey FOREIGN KEY (group_id) REFERENCES groups(id) ON DELETE CASCADE;
ALTER TABLE group_members ADD CONSTRAINT group_members_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;

COMMENT ON COLUMN group_members.role IS '1=viewer, 2=editor, 3=admin, 4=owner';
