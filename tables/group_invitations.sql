CREATE TABLE group_invitations (
  id uuid NOT NULL,
  group_id uuid NOT NULL,
  token_hash character(64) NOT NULL,
  role smallint NOT NULL,
  email text,
  max_uses integer DEFAULT 1 NOT NULL,
  uses integer DEFAULT 0 NOT NULL,
  created_by_user_id integer NOT NULL,
  expires_at timestamp with time zone NOT NULL,
  revoked_at timestamp with time zone,
  declined_at timestamp with time zone,
  created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  CONSTRAINT group_invitations_pkey PRIMARY KEY (id),
  CONSTRAINT group_invitations_email_check CHECK (((email IS NULL) OR ((length(email) >= 3) AND (length(email) <= 254)))),
  CONSTRAINT group_invitations_max_uses_check CHECK (((max_uses >= 1) AND (max_uses <= 100))),
  CONSTRAINT group_invitations_role_check CHECK (((role >= 1) AND (role <= 3))),
  CONSTRAINT group_invitations_token_hash_check CHECK ((token_hash ~ '^[0-9a-f]{64}$'::text)),
  CONSTRAINT group_invitations_uses_check CHECK (((uses >= 0) AND (uses <= max_uses)))
);

CREATE INDEX idx_group_invitations_created_by ON group_invitations USING btree (created_by_user_id);
CREATE INDEX idx_group_invitations_email ON group_invitations USING btree (email) WHERE email IS NOT NULL;
CREATE INDEX idx_group_invitations_group_created ON group_invitations USING btree (group_id, created_at DESC);
CREATE UNIQUE INDEX idx_group_invitations_token_hash ON group_invitations USING btree (token_hash);

ALTER TABLE group_invitations ADD CONSTRAINT group_invitations_created_by_user_id_fkey FOREIGN KEY (created_by_user_id) REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE group_invitations ADD CONSTRAINT group_invitations_group_id_fkey FOREIGN KEY (group_id) REFERENCES groups(id) ON DELETE CASCADE;

COMMENT ON COLUMN group_invitations.role IS '1=viewer, 2=editor, 3=admin';

-- Referenced by: group_invitation_acceptances CONSTRAINT group_invitation_acceptances_invitation_id_fkey FOREIGN KEY (invitation_id) REFERENCES group_invitations(id) ON DELETE CASCADE
