CREATE TABLE users (
  id integer NOT NULL,
  first_name character varying(50),
  last_name character varying(50),
  role smallint DEFAULT 1 NOT NULL,
  created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  updated_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  last_login_at timestamp with time zone,
  deleted_at timestamp with time zone,
  mfa smallint DEFAULT 1 NOT NULL,
  last_seen_at timestamp with time zone,
  onboarding_dismissed_at timestamp with time zone,
  onboarding_tour_seen_at timestamp with time zone,
  blocked_at timestamp with time zone,
  trial_group_id uuid,
  trial_used_at timestamp with time zone,
  guest_since timestamp with time zone,
  guest_visit_days smallint DEFAULT 0 NOT NULL,
  picture_id uuid,
  picture_type character varying(20),
  picture_state smallint,
  sign_in_review_since timestamp with time zone,
  CONSTRAINT users_pkey PRIMARY KEY (id),
  CONSTRAINT users_picture_id_unique UNIQUE (picture_id),
  CONSTRAINT users_mfa_check CHECK ((mfa = ANY (ARRAY[1, 2, 3]))),
  CONSTRAINT users_picture_check CHECK (((picture_id IS NULL) = (picture_type IS NULL))),
  CONSTRAINT users_picture_state_check CHECK ((((picture_id IS NULL) = (picture_state IS NULL)) AND ((picture_state >= 1) AND (picture_state <= 3)))),
  CONSTRAINT users_role_check CHECK (((role >= 1) AND (role <= 4)))
);

CREATE INDEX idx_users_blocked_at ON users USING btree (blocked_at) WHERE blocked_at IS NOT NULL;
CREATE INDEX idx_users_created_at ON users USING btree (created_at);
CREATE INDEX idx_users_guest_since ON users USING btree (guest_since) WHERE guest_since IS NOT NULL;
CREATE INDEX idx_users_last_seen_at ON users USING btree (last_seen_at);

ALTER TABLE users ADD CONSTRAINT users_id_auth_users_fkey FOREIGN KEY (id) REFERENCES auth_users(id) ON DELETE CASCADE;

CREATE TRIGGER users_queue_picture_deletion AFTER DELETE OR UPDATE OF picture_id ON users FOR EACH ROW EXECUTE FUNCTION queue_user_picture_deletion();

COMMENT ON COLUMN users.role IS '1=viewer, 2=operator, 3=supervisor, 4=administrator';
COMMENT ON COLUMN users.mfa IS '1=not_configured, 2=confuration_not_finished, 3=configured';

-- Referenced by: api_tokens CONSTRAINT api_tokens_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
-- Referenced by: app_credentials CONSTRAINT app_credentials_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
-- Referenced by: audit_events CONSTRAINT audit_events_actor_user_id_fkey FOREIGN KEY (actor_user_id) REFERENCES users(id) ON DELETE SET NULL
-- Referenced by: audit_events CONSTRAINT audit_events_target_user_id_fkey FOREIGN KEY (target_user_id) REFERENCES users(id) ON DELETE SET NULL
-- Referenced by: auth_audits CONSTRAINT auth_audits_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
-- Referenced by: billing_duplicate_subscriptions CONSTRAINT billing_duplicate_subscriptions_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
-- Referenced by: billing_handed_over_customers CONSTRAINT billing_handed_over_customers_previous_owner_user_id_fkey FOREIGN KEY (previous_owner_user_id) REFERENCES users(id) ON DELETE SET NULL
-- Referenced by: billing_replaced_subscriptions CONSTRAINT billing_replaced_subscriptions_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
-- Referenced by: blog_comments CONSTRAINT blog_comments_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
-- Referenced by: blog_upload_tokens CONSTRAINT blog_upload_tokens_created_by_fkey FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE CASCADE
-- Referenced by: chat_images CONSTRAINT chat_images_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
-- Referenced by: chat_turns CONSTRAINT chat_turns_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
-- Referenced by: chats CONSTRAINT chats_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
-- Referenced by: feedback CONSTRAINT feedback_done_by_fkey FOREIGN KEY (done_by) REFERENCES users(id) ON DELETE SET NULL
-- Referenced by: feedback CONSTRAINT feedback_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
-- Referenced by: feedback_replies CONSTRAINT feedback_replies_sent_by_fkey FOREIGN KEY (sent_by) REFERENCES users(id) ON DELETE SET NULL
-- Referenced by: file_uploads CONSTRAINT file_uploads_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
-- Referenced by: group_invitation_acceptances CONSTRAINT group_invitation_acceptances_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
-- Referenced by: group_invitations CONSTRAINT group_invitations_created_by_user_id_fkey FOREIGN KEY (created_by_user_id) REFERENCES users(id) ON DELETE CASCADE
-- Referenced by: group_members CONSTRAINT group_members_added_by_user_id_fkey FOREIGN KEY (added_by_user_id) REFERENCES users(id) ON DELETE SET NULL
-- Referenced by: group_members CONSTRAINT group_members_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
-- Referenced by: groups CONSTRAINT groups_created_by_user_id_fkey FOREIGN KEY (created_by_user_id) REFERENCES users(id) ON DELETE SET NULL
-- Referenced by: groups CONSTRAINT groups_owner_user_id_fkey FOREIGN KEY (owner_user_id) REFERENCES users(id) ON DELETE RESTRICT
-- Referenced by: guest_reminders CONSTRAINT guest_reminders_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
-- Referenced by: guest_switches CONSTRAINT guest_switches_guest_user_id_fkey FOREIGN KEY (guest_user_id) REFERENCES users(id) ON DELETE CASCADE
-- Referenced by: guest_switches CONSTRAINT guest_switches_target_user_id_fkey FOREIGN KEY (target_user_id) REFERENCES users(id) ON DELETE CASCADE
-- Referenced by: idempotency_keys CONSTRAINT idempotency_keys_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
-- Referenced by: imports CONSTRAINT imports_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
-- Referenced by: note_attachments CONSTRAINT note_attachments_created_by_user_id_fkey FOREIGN KEY (created_by_user_id) REFERENCES users(id) ON DELETE SET NULL
-- Referenced by: notes CONSTRAINT notes_created_by_user_id_fkey FOREIGN KEY (created_by_user_id) REFERENCES users(id) ON DELETE SET NULL
-- Referenced by: notes CONSTRAINT notes_updated_by_user_id_fkey FOREIGN KEY (updated_by_user_id) REFERENCES users(id) ON DELETE SET NULL
-- Referenced by: notifications CONSTRAINT notifications_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
-- Referenced by: operator_tokens CONSTRAINT operator_tokens_created_by_fkey FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE CASCADE
-- Referenced by: outbox_events CONSTRAINT outbox_events_actor_user_id_fkey FOREIGN KEY (actor_user_id) REFERENCES users(id) ON DELETE RESTRICT
-- Referenced by: push_messages CONSTRAINT push_messages_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
-- Referenced by: sign_in_code_requests CONSTRAINT sign_in_code_requests_requested_by_user_id_fkey FOREIGN KEY (requested_by_user_id) REFERENCES users(id) ON DELETE CASCADE
-- Referenced by: sign_up_requests CONSTRAINT sign_up_requests_guest_user_id_fkey FOREIGN KEY (guest_user_id) REFERENCES users(id) ON DELETE CASCADE
-- Referenced by: slack_installs CONSTRAINT slack_installs_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
-- Referenced by: tags CONSTRAINT tags_created_by_user_id_fkey FOREIGN KEY (created_by_user_id) REFERENCES users(id) ON DELETE SET NULL
-- Referenced by: tags CONSTRAINT tags_updated_by_user_id_fkey FOREIGN KEY (updated_by_user_id) REFERENCES users(id) ON DELETE SET NULL
-- Referenced by: telegram_messages CONSTRAINT telegram_messages_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
-- Referenced by: user_billing_customers CONSTRAINT user_billing_customers_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
-- Referenced by: user_preferences CONSTRAINT user_preferences_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
-- Referenced by: user_push_tokens CONSTRAINT user_push_tokens_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
-- Referenced by: user_settings CONSTRAINT user_settings_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
-- Referenced by: user_subscriptions CONSTRAINT user_subscriptions_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
-- Referenced by: user_totp CONSTRAINT user_totp_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
-- Referenced by: view_as_sessions CONSTRAINT view_as_sessions_operator_id_fkey FOREIGN KEY (operator_id) REFERENCES users(id) ON DELETE CASCADE
-- Referenced by: view_as_sessions CONSTRAINT view_as_sessions_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
-- Referenced by: weekly_digests CONSTRAINT weekly_digests_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
-- Referenced by: weekly_message_ideas CONSTRAINT weekly_message_ideas_decided_by_fkey FOREIGN KEY (decided_by) REFERENCES users(id) ON DELETE SET NULL
