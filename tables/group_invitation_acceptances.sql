CREATE TABLE group_invitation_acceptances (
  invitation_id uuid NOT NULL,
  user_id integer NOT NULL,
  accepted_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  CONSTRAINT group_invitation_acceptances_pkey PRIMARY KEY (invitation_id, user_id)
);

ALTER TABLE group_invitation_acceptances ADD CONSTRAINT group_invitation_acceptances_invitation_id_fkey FOREIGN KEY (invitation_id) REFERENCES group_invitations(id) ON DELETE CASCADE;
ALTER TABLE group_invitation_acceptances ADD CONSTRAINT group_invitation_acceptances_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;
