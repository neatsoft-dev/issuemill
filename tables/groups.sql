CREATE TABLE groups (
  id uuid NOT NULL,
  name character varying(100) NOT NULL,
  owner_user_id integer NOT NULL,
  created_by_user_id integer,
  authorization_revision bigint DEFAULT 1 NOT NULL,
  next_change_sequence bigint DEFAULT 1 NOT NULL,
  created_at timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  updated_at timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  deleted_at timestamp with time zone,
  description character varying(2000) DEFAULT ''::character varying NOT NULL,
  color character varying(16),
  emoji character varying(32),
  imported_at timestamp with time zone,
  changes_oldest_sequence bigint DEFAULT 0 NOT NULL,
  time_zone character varying(64) DEFAULT 'UTC'::character varying NOT NULL,
  CONSTRAINT groups_pkey PRIMARY KEY (id),
  CONSTRAINT groups_authorization_revision_check CHECK ((authorization_revision >= 1)),
  CONSTRAINT groups_changes_oldest_sequence_check CHECK ((changes_oldest_sequence >= 0)),
  CONSTRAINT groups_color_check CHECK (((color)::text ~ '^#[0-9a-f]{6}$'::text)),
  CONSTRAINT groups_description_check CHECK ((char_length((description)::text) <= 500)),
  CONSTRAINT groups_name_check CHECK (((length(btrim((name)::text)) >= 1) AND (length(btrim((name)::text)) <= 100))),
  CONSTRAINT groups_next_change_sequence_check CHECK ((next_change_sequence >= 1))
);

CREATE INDEX idx_groups_created_by ON groups USING btree (created_by_user_id);
CREATE INDEX idx_groups_deleted_at ON groups USING btree (deleted_at) WHERE deleted_at IS NOT NULL;
CREATE INDEX idx_groups_updated_id_active ON groups USING btree (updated_at DESC, id) WHERE deleted_at IS NULL;

ALTER TABLE groups ADD CONSTRAINT groups_created_by_user_id_fkey FOREIGN KEY (created_by_user_id) REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE groups ADD CONSTRAINT groups_owner_user_id_fkey FOREIGN KEY (owner_user_id) REFERENCES users(id) ON DELETE RESTRICT;

-- Referenced by: account_groups CONSTRAINT account_groups_group_id_fkey FOREIGN KEY (group_id) REFERENCES groups(id) ON DELETE CASCADE
-- Referenced by: api_calls_daily CONSTRAINT api_calls_daily_group_id_fkey FOREIGN KEY (group_id) REFERENCES groups(id) ON DELETE CASCADE
-- Referenced by: api_tokens CONSTRAINT api_tokens_group_id_fkey FOREIGN KEY (group_id) REFERENCES groups(id) ON DELETE CASCADE
-- Referenced by: audit_events CONSTRAINT audit_events_group_id_fkey FOREIGN KEY (group_id) REFERENCES groups(id) ON DELETE SET NULL
-- Referenced by: billing_customers CONSTRAINT billing_customers_group_id_fkey FOREIGN KEY (group_id) REFERENCES groups(id) ON DELETE CASCADE
-- Referenced by: billing_duplicate_subscriptions CONSTRAINT billing_duplicate_subscriptions_group_id_fkey FOREIGN KEY (group_id) REFERENCES groups(id) ON DELETE SET NULL
-- Referenced by: billing_founding_places CONSTRAINT billing_founding_places_group_id_fkey FOREIGN KEY (group_id) REFERENCES groups(id) ON DELETE SET NULL
-- Referenced by: billing_gifts CONSTRAINT billing_gifts_group_id_fkey FOREIGN KEY (group_id) REFERENCES groups(id) ON DELETE CASCADE
-- Referenced by: billing_handed_over_customers CONSTRAINT billing_handed_over_customers_group_id_fkey FOREIGN KEY (group_id) REFERENCES groups(id) ON DELETE CASCADE
-- Referenced by: billing_purchases CONSTRAINT billing_purchases_group_id_fkey FOREIGN KEY (group_id) REFERENCES groups(id) ON DELETE CASCADE
-- Referenced by: billing_replaced_subscriptions CONSTRAINT billing_replaced_subscriptions_group_id_fkey FOREIGN KEY (group_id) REFERENCES groups(id) ON DELETE CASCADE
-- Referenced by: daily_digests CONSTRAINT daily_digests_group_id_fkey FOREIGN KEY (group_id) REFERENCES groups(id) ON DELETE CASCADE
-- Referenced by: engine_group_pauses CONSTRAINT engine_group_pauses_group_id_fkey FOREIGN KEY (group_id) REFERENCES groups(id) ON DELETE CASCADE
-- Referenced by: engine_standstills CONSTRAINT engine_standstills_group_id_fkey FOREIGN KEY (group_id) REFERENCES groups(id) ON DELETE CASCADE
-- Referenced by: group_change_tombstones CONSTRAINT group_change_tombstones_group_id_fkey FOREIGN KEY (group_id) REFERENCES groups(id) ON DELETE CASCADE
-- Referenced by: group_daily_limits CONSTRAINT group_daily_limits_group_id_fkey FOREIGN KEY (group_id) REFERENCES groups(id) ON DELETE CASCADE
-- Referenced by: group_invitations CONSTRAINT group_invitations_group_id_fkey FOREIGN KEY (group_id) REFERENCES groups(id) ON DELETE CASCADE
-- Referenced by: group_members CONSTRAINT group_members_group_id_fkey FOREIGN KEY (group_id) REFERENCES groups(id) ON DELETE CASCADE
-- Referenced by: imports CONSTRAINT imports_group_id_fkey FOREIGN KEY (group_id) REFERENCES groups(id) ON DELETE CASCADE
-- Referenced by: notes CONSTRAINT notes_group_id_fkey FOREIGN KEY (group_id) REFERENCES groups(id) ON DELETE CASCADE
-- Referenced by: outbox_events CONSTRAINT outbox_events_group_id_fkey FOREIGN KEY (group_id) REFERENCES groups(id) ON DELETE CASCADE
-- Referenced by: project_accounts CONSTRAINT project_accounts_group_id_fkey FOREIGN KEY (group_id) REFERENCES groups(id) ON DELETE CASCADE
-- Referenced by: referral_links CONSTRAINT referral_links_group_id_fkey FOREIGN KEY (group_id) REFERENCES groups(id) ON DELETE CASCADE
-- Referenced by: referrals CONSTRAINT referrals_referred_group_id_fkey FOREIGN KEY (referred_group_id) REFERENCES groups(id) ON DELETE CASCADE
-- Referenced by: referrals CONSTRAINT referrals_referrer_group_id_fkey FOREIGN KEY (referrer_group_id) REFERENCES groups(id) ON DELETE CASCADE
-- Referenced by: subscriptions CONSTRAINT subscriptions_group_id_fkey FOREIGN KEY (group_id) REFERENCES groups(id) ON DELETE CASCADE
-- Referenced by: tags CONSTRAINT tags_group_id_fkey FOREIGN KEY (group_id) REFERENCES groups(id) ON DELETE CASCADE
-- Referenced by: user_settings CONSTRAINT user_settings_selected_group_id_fkey FOREIGN KEY (selected_group_id) REFERENCES groups(id) ON DELETE SET NULL
