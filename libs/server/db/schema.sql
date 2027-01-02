-- =============================================================================
-- Template Database Schema
-- =============================================================================
-- The whole schema as the migrations build it; tests/integration/schema-snapshot.integration.test.ts
-- compares the two. Enums start at 1
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS plpgsql;
CREATE EXTENSION IF NOT EXISTS btree_gin SCHEMA public;

-- In a migrated database the runner of @spy4x/server/db creates its own history table, with
-- checksums; the snapshot test leaves this table out of the comparison.
CREATE TABLE migrations (
    id SERIAL PRIMARY KEY,
    name VARCHAR(100) NOT NULL,
    created_at TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP NOT NULL
);

-- Sign-in tables: AUTH_POSTGRES_SCHEMA of @spy4x/server 1.0.0 (auth/postgres).
CREATE TABLE auth_users (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);

-- One row per proven address: the user who owns it. The primary key is the one-owner rule.
CREATE TABLE auth_email_owners (
  email text PRIMARY KEY,
  user_id integer NOT NULL REFERENCES auth_users (id) ON DELETE CASCADE,
  CONSTRAINT auth_email_owners_email_user_key UNIQUE (email, user_id)
);

CREATE INDEX auth_email_owners_user_id_idx ON auth_email_owners (user_id);

CREATE TABLE auth_keys (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id integer NOT NULL REFERENCES auth_users (id) ON DELETE CASCADE,
  method text NOT NULL,
  subject text NOT NULL,
  email text,
  secret text,
  proven_at timestamptz,
  -- The address, only while the key is proven. Referenced below, so a proven key's address is
  -- always owned by the key's own user.
  proven_email text GENERATED ALWAYS AS (CASE WHEN proven_at IS NULL THEN NULL ELSE email END) STORED,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT auth_keys_method_subject_key UNIQUE (method, subject),
  CONSTRAINT auth_keys_id_user_key UNIQUE (id, user_id),
  CONSTRAINT auth_keys_proven_email_owner_fkey FOREIGN KEY (proven_email, user_id)
    REFERENCES auth_email_owners (email, user_id),
  CONSTRAINT auth_keys_method_check CHECK (length(method) BETWEEN 1 AND 64),
  CONSTRAINT auth_keys_subject_check CHECK (length(subject) BETWEEN 1 AND 255),
  CONSTRAINT auth_keys_email_check CHECK (email = lower(btrim(email)) AND length(email) <= 254),
  CONSTRAINT auth_keys_secret_check CHECK (length(secret) BETWEEN 1 AND 1024),
  CONSTRAINT auth_keys_proven_email_check CHECK (proven_at IS NULL OR email IS NOT NULL)
);

CREATE INDEX auth_keys_user_id_idx ON auth_keys (user_id);
CREATE INDEX auth_keys_email_idx ON auth_keys (email) WHERE email IS NOT NULL;

-- #222: what only a passkey key has. See migration 2026_11_25_0001_auth_passkeys.sql.
CREATE TABLE auth_passkeys (
    key_id INT4 PRIMARY KEY,
    user_id INT4 NOT NULL,
    public_key BYTEA NOT NULL,
    counter INT8 DEFAULT 0 NOT NULL,
    transports TEXT[] DEFAULT '{}' NOT NULL,
    backed_up BOOLEAN DEFAULT false NOT NULL,
    name TEXT NOT NULL,
    last_used_at TIMESTAMPTZ,
    -- See migration t_2026_12_27_033200_passkey_backup_eligible.sql. NULL: unknown, not checked.
    backup_eligible BOOLEAN,
    CONSTRAINT auth_passkeys_key_fkey FOREIGN KEY (key_id, user_id)
        REFERENCES auth_keys (id, user_id) ON DELETE CASCADE,
    CONSTRAINT auth_passkeys_public_key_check CHECK (octet_length(public_key) BETWEEN 1 AND 2048),
    CONSTRAINT auth_passkeys_counter_check CHECK (counter BETWEEN 0 AND 4294967295),
    CONSTRAINT auth_passkeys_name_check CHECK (length(name) BETWEEN 1 AND 64)
);

CREATE INDEX auth_passkeys_user_id_idx ON auth_passkeys (user_id);

-- Status: 1 = active, 2 = expired, 3 = signed out. Second factor: 1 = not required, 2 = pending,
-- 3 = completed. The values of SessionStatus and SecondFactorStatus in @spy4x/server/sign-in.
CREATE TABLE auth_sessions (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id integer NOT NULL,
  key_id integer NOT NULL,
  token_hash text NOT NULL,
  status smallint NOT NULL,
  second_factor smallint NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  -- #151: "Firefox on Linux", the address with its last part hidden, the last time it was used.
  device_name text NOT NULL DEFAULT '',
  ip_hint text,
  last_used_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT auth_sessions_device_name_check CHECK (length(device_name) <= 100),
  CONSTRAINT auth_sessions_ip_hint_check CHECK (length(ip_hint) <= 45),
  CONSTRAINT auth_sessions_key_fkey FOREIGN KEY (key_id, user_id)
    REFERENCES auth_keys (id, user_id) ON DELETE CASCADE,
  CONSTRAINT auth_sessions_status_check CHECK (status IN (1, 2, 3)),
  CONSTRAINT auth_sessions_second_factor_check CHECK (second_factor IN (1, 2, 3))
);

CREATE INDEX auth_sessions_user_id_idx ON auth_sessions (user_id);
CREATE INDEX auth_sessions_key_id_idx ON auth_sessions (key_id);
CREATE INDEX auth_sessions_active_expires_at_idx ON auth_sessions (expires_at) WHERE status = 1;

-- Guess-counted challenges. Expired rows are harmless and may be deleted at any time:
-- DELETE FROM auth_challenges WHERE expires_at <= now()
CREATE TABLE auth_challenges (
  purpose text NOT NULL,
  subject text NOT NULL,
  secret_hash text NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (purpose, subject),
  CONSTRAINT auth_challenges_purpose_check CHECK (length(purpose) BETWEEN 1 AND 64),
  CONSTRAINT auth_challenges_subject_check CHECK (length(subject) BETWEEN 1 AND 255),
  CONSTRAINT auth_challenges_secret_hash_check CHECK (length(secret_hash) BETWEEN 1 AND 1024),
  CONSTRAINT auth_challenges_attempts_check CHECK (attempts >= 0)
);

CREATE INDEX auth_challenges_expires_at_idx ON auth_challenges (expires_at);

CREATE TABLE users (
    id INT4 PRIMARY KEY,
    first_name VARCHAR(50),
    last_name VARCHAR(50),
    role INT2 DEFAULT 1 NOT NULL,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
    last_login_at TIMESTAMPTZ,
    deleted_at TIMESTAMPTZ,
    mfa INT2 DEFAULT 1 NOT NULL,
    -- #152: last signed-in activity, written at most every five minutes.
    last_seen_at TIMESTAMPTZ,
    -- #298: when the person closed the first-steps checklist, and when they finished or skipped
    -- the tour. `NULL` while each is still shown.
    onboarding_dismissed_at TIMESTAMPTZ,
    onboarding_tour_seen_at TIMESTAMPTZ,
    -- #146: when an operator blocked the person. `NULL` while they are not blocked.
    blocked_at TIMESTAMPTZ,
    -- #205: when the person's one billing trial was used, and the group it went to. Both `NULL`
    -- while unused; a trial of a personal plan leaves the group `NULL`.
    trial_group_id UUID,
    trial_used_at TIMESTAMPTZ,
    -- #224: when the guest account was made; NULL for an account with a sign-in method, and again
    -- once a guest keeps the account. `guest_visit_days` counts the days the guest used the app.
    guest_since TIMESTAMPTZ,
    guest_visit_days INT2 DEFAULT 0 NOT NULL,
    -- #228: the person's profile picture, kept in the file store as `pictures/<picture_id>`.
    -- `NULL` while they have none. `picture_type` is the type the store confirmed.
    picture_id UUID,
    picture_type VARCHAR(20),
    -- #464: where the picture stands (`PictureState`): 1 preparing, 2 ready, 3 refused.
    picture_state SMALLINT,
    -- #2718: when the password was last reset, until the person has reviewed the passkeys and
    -- linked accounts added up to then. `NULL` when there is nothing to review.
    sign_in_review_since TIMESTAMPTZ,
    CONSTRAINT users_role_check CHECK (role >= 1 AND role <= 4),
    CONSTRAINT users_mfa_check CHECK (mfa = ANY (ARRAY[1, 2, 3])),
    CONSTRAINT users_id_auth_users_fkey FOREIGN KEY (id) REFERENCES auth_users (id)
        ON DELETE CASCADE,
    CONSTRAINT users_picture_id_unique UNIQUE (picture_id),
    CONSTRAINT users_picture_check CHECK ((picture_id IS NULL) = (picture_type IS NULL)),
    CONSTRAINT users_picture_state_check CHECK (
        (picture_id IS NULL) = (picture_state IS NULL) AND picture_state BETWEEN 1 AND 3
    )
);

COMMENT ON COLUMN users.role IS '1=viewer, 2=operator, 3=supervisor, 4=administrator';
COMMENT ON COLUMN users.mfa IS '1=not_configured, 2=confuration_not_finished, 3=configured';
-- #462: the dashboard's counts of sign-ups, active people and blocked people.
CREATE INDEX idx_users_created_at ON users (created_at);
CREATE INDEX idx_users_last_seen_at ON users (last_seen_at);
CREATE INDEX idx_users_blocked_at ON users (blocked_at) WHERE blocked_at IS NOT NULL;
CREATE INDEX idx_users_guest_since ON users (guest_since) WHERE guest_since IS NOT NULL;

CREATE TABLE groups (
    id UUID PRIMARY KEY,
    name VARCHAR(100) NOT NULL,
    owner_user_id INT4 NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    created_by_user_id INT4 REFERENCES users(id) ON DELETE SET NULL,
    authorization_revision BIGINT DEFAULT 1 NOT NULL,
    next_change_sequence BIGINT DEFAULT 1 NOT NULL,
    created_at TIMESTAMPTZ(3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at TIMESTAMPTZ(3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
    deleted_at TIMESTAMPTZ,
    description VARCHAR(2000) DEFAULT '' NOT NULL,
    color VARCHAR(16),
    emoji VARCHAR(32),
    imported_at TIMESTAMPTZ,
    changes_oldest_sequence BIGINT DEFAULT 0 NOT NULL,
    time_zone VARCHAR(64) DEFAULT 'UTC' NOT NULL,
    CONSTRAINT groups_name_check CHECK (length(btrim(name)) BETWEEN 1 AND 100),
    CONSTRAINT groups_description_check CHECK (char_length(description) <= 500),
    CONSTRAINT groups_color_check CHECK (color ~ '^#[0-9a-f]{6}$'),
    CONSTRAINT groups_authorization_revision_check CHECK (authorization_revision >= 1),
    CONSTRAINT groups_next_change_sequence_check CHECK (next_change_sequence >= 1),
    CONSTRAINT groups_changes_oldest_sequence_check CHECK (changes_oldest_sequence >= 0)
);

CREATE INDEX idx_groups_updated_id_active
    ON groups (updated_at DESC, id)
    WHERE deleted_at IS NULL;
CREATE INDEX idx_groups_deleted_at ON groups (deleted_at) WHERE deleted_at IS NOT NULL;
CREATE INDEX idx_groups_created_by ON groups (created_by_user_id);

CREATE TABLE group_members (
    group_id UUID NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    user_id INT4 NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role INT2 NOT NULL,
    added_by_user_id INT4 REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
    PRIMARY KEY (group_id, user_id),
    CONSTRAINT group_members_role_check CHECK (role BETWEEN 1 AND 4)
);

COMMENT ON COLUMN group_members.role IS '1=viewer, 2=editor, 3=admin, 4=owner';

CREATE INDEX idx_group_members_user_group_role
    ON group_members (user_id, group_id) INCLUDE (role);
CREATE INDEX idx_group_members_group_role ON group_members (group_id, role);
CREATE INDEX idx_group_members_added_by ON group_members (added_by_user_id);
CREATE UNIQUE INDEX group_members_one_owner_key ON group_members (group_id) WHERE role = 4;

CREATE TABLE user_totp (
    user_id INT4 PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    secret TEXT NOT NULL,
    confirmed_at TIMESTAMPTZ,
    last_accepted_step INT4,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
    failed_attempts INT4 DEFAULT 0 NOT NULL,
    locked_until TIMESTAMPTZ,
    last_failure_at TIMESTAMPTZ,
    CONSTRAINT user_totp_secret_check CHECK (length(secret) BETWEEN 1 AND 256),
    CONSTRAINT user_totp_last_accepted_step_check CHECK (last_accepted_step >= 0),
    CONSTRAINT user_totp_failed_attempts_check CHECK (failed_attempts >= 0)
);

CREATE TABLE user_push_tokens (
    id SERIAL PRIMARY KEY,
    user_id INT4 REFERENCES users(id) ON DELETE CASCADE,
    device_id VARCHAR(256) NOT NULL,
    endpoint TEXT NOT NULL,
    auth VARCHAR(256) NOT NULL,
    p256dh VARCHAR(256) NOT NULL,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
    deleted_at TIMESTAMPTZ,
    -- #181: the session that stored the row, so ending that session removes it. No foreign key:
    -- some steps delete the session before they remove its rows.
    session_id INT4,
    -- #1097: "Firefox on Linux", copied from the session that stored the row; '' when unknown.
    device_name text NOT NULL DEFAULT '',
    CONSTRAINT user_push_tokens_device_name_check CHECK (length(device_name) <= 100),
    -- The limits of `PUSH_SUBSCRIPTION_LIMITS` (`@spy4x/platform/model`). `endpoint` has no index,
    -- and must never get a btree one: 2048 characters can be 8192 bytes, past what an index row
    -- holds.
    CONSTRAINT user_push_tokens_endpoint_check CHECK (length(endpoint) <= 2048)
);

CREATE INDEX idx_user_push_tokens_by_deleted_at ON user_push_tokens (deleted_at);
CREATE INDEX idx_user_push_tokens_by_user_id_deleted_at ON user_push_tokens (user_id, deleted_at);
CREATE INDEX idx_user_push_tokens_by_device_user ON user_push_tokens (device_id, user_id);
CREATE UNIQUE INDEX idx_user_push_tokens_live_by_user_device
    ON user_push_tokens (user_id, device_id)
    WHERE deleted_at IS NULL;

-- Every removal sets deleted_at. Keep the history row without its push address or keys.
CREATE OR REPLACE FUNCTION erase_deleted_push_credentials() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    NEW.endpoint := '';
    NEW.auth := '';
    NEW.p256dh := '';
    RETURN NEW;
END;
$$;

CREATE OR REPLACE TRIGGER erase_deleted_push_credentials
    BEFORE UPDATE OF deleted_at ON user_push_tokens
    FOR EACH ROW WHEN (NEW.deleted_at IS NOT NULL)
    EXECUTE FUNCTION erase_deleted_push_credentials();

CREATE TABLE audit_events (
    id BIGSERIAL PRIMARY KEY,
    event_kind VARCHAR(64) NOT NULL,
    actor_user_id INT4 REFERENCES users(id) ON DELETE SET NULL,
    group_id UUID REFERENCES groups(id) ON DELETE SET NULL,
    request_id VARCHAR(128),
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
    target_user_id INT4 REFERENCES users(id) ON DELETE SET NULL,
    entity_type VARCHAR(32),
    entity_id UUID,
    details JSONB DEFAULT '{}' NOT NULL,
    CONSTRAINT audit_events_kind_check CHECK (length(btrim(event_kind)) BETWEEN 1 AND 64)
);

-- Deliberately not unique: an audit log must be able to record the same kind of
-- event for a group more than once.
CREATE INDEX idx_audit_events_group_kind_created
    ON audit_events (group_id, event_kind, created_at DESC);
CREATE INDEX idx_audit_events_actor_created
    ON audit_events (actor_user_id, created_at DESC, id DESC);
CREATE INDEX idx_audit_events_group_id_desc ON audit_events (group_id, id DESC);
CREATE INDEX idx_audit_events_created ON audit_events (created_at);
-- An operator's read of one file under one request id is one row, however often it arrives.
CREATE UNIQUE INDEX idx_audit_events_file_access_once
    ON audit_events (event_kind, actor_user_id, group_id, entity_id, (details->>'fileId'), request_id)
    WHERE event_kind IN ('operator.file_opened', 'operator.file_downloaded')
        AND request_id IS NOT NULL;

-- Group file reads and removals can quote content even when an operator acted.
-- Keep the operator marker and administrative facts such as the role changed.
CREATE OR REPLACE FUNCTION erased_group_details(kind TEXT, facts JSONB) RETURNS JSONB
LANGUAGE sql IMMUTABLE AS $$
    SELECT CASE
        WHEN facts ? 'operator' OR kind IN ('operator.file_opened', 'operator.file_downloaded')
            THEN facts - 'name' - 'title'
        ELSE '{}'::jsonb
    END
$$;

-- The foreign key clears group_id in the deleting transaction. Scrub that same row version.
CREATE OR REPLACE FUNCTION erase_group_audit_details() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    NEW.details := erased_group_details(NEW.event_kind, NEW.details);
    RETURN NEW;
END;
$$;

CREATE OR REPLACE TRIGGER erase_group_audit_details
    BEFORE UPDATE OF group_id ON audit_events
    FOR EACH ROW WHEN (OLD.group_id IS NOT NULL AND NEW.group_id IS NULL)
    EXECUTE FUNCTION erase_group_audit_details();

CREATE TABLE outbox_events (
    id UUID PRIMARY KEY,
    event_kind VARCHAR(64) NOT NULL,
    aggregate_type VARCHAR(64) NOT NULL,
    aggregate_id UUID NOT NULL,
    aggregate_version BIGINT NOT NULL,
    group_id UUID REFERENCES groups(id) ON DELETE CASCADE,
    actor_user_id INT4 REFERENCES users(id) ON DELETE RESTRICT,
    attempt_count INT4 DEFAULT 0 NOT NULL,
    available_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
    claimed_at TIMESTAMPTZ,
    processed_at TIMESTAMPTZ,
    last_error_code VARCHAR(64),
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
    cancelled_at TIMESTAMPTZ,
    request_id TEXT,
    client_ip TEXT,
    CONSTRAINT outbox_events_kind_check CHECK (length(btrim(event_kind)) BETWEEN 1 AND 64),
    CONSTRAINT outbox_events_aggregate_type_check CHECK (
        length(btrim(aggregate_type)) BETWEEN 1 AND 64
    ),
    CONSTRAINT outbox_events_aggregate_version_check CHECK (aggregate_version >= 1),
    CONSTRAINT outbox_events_attempt_count_check CHECK (attempt_count >= 0),
    CONSTRAINT outbox_events_group_actor_check CHECK ((group_id IS NULL) = (actor_user_id IS NULL))
);

CREATE UNIQUE INDEX idx_outbox_events_aggregate_version_kind
    ON outbox_events (aggregate_type, aggregate_id, aggregate_version, event_kind);
CREATE INDEX idx_outbox_events_available
    ON outbox_events (available_at, created_at)
    WHERE processed_at IS NULL;
CREATE INDEX idx_outbox_events_actor_user_id ON outbox_events (actor_user_id);

-- One row per command a client sent with an idempotency key (ADR 002, "Idempotency"). A retry
-- with the same key returns `result` instead of running the command again.
--
-- `status` is 1 while the first run is in flight and 2 once its result is stored. `updated_at`
-- is when the row was claimed or finished; a claim that stays at 1 past its lease belongs to a
-- run that died, and the next retry takes it over under a new `claim_token`; `complete` and
-- `release` change only the row whose token they hold. The store makes the token, a version 7
-- UUID; the column has no default. Rows older than seven days are removed by the worker's sweep
-- and are ignored by readers before that.
--
-- The key is scoped to the user, so one user cannot replay or block another user's key.
-- `request_hash` fingerprints the command's input: the same key with different input is refused
-- instead of answered with the first command's result.
CREATE TABLE idempotency_keys (
    user_id INT4 NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    key VARCHAR(128) NOT NULL,
    command_name VARCHAR(100) NOT NULL,
    request_hash VARCHAR(64) NOT NULL,
    status INT2 NOT NULL,
    result JSONB,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
    claim_token UUID NOT NULL,
    PRIMARY KEY (user_id, key),
    CONSTRAINT idempotency_keys_key_check CHECK (length(key) BETWEEN 1 AND 128),
    CONSTRAINT idempotency_keys_status_check CHECK (status = ANY (ARRAY[1, 2])),
    CONSTRAINT idempotency_keys_done_has_result_check CHECK (status = 1 OR result IS NOT NULL)
);

COMMENT ON COLUMN idempotency_keys.status IS '1=started, 2=done';

CREATE INDEX idx_idempotency_keys_created ON idempotency_keys (created_at);

-- Notes: the reference aggregate (docs/aggregates.md). See migration 2026_10_02_0001_notes.sql.
CREATE TABLE notes (
    id UUID PRIMARY KEY,
    group_id UUID NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    title VARCHAR(200) NOT NULL,
    body TEXT DEFAULT '' NOT NULL,
    version INT4 DEFAULT 1 NOT NULL,
    change_sequence BIGINT NOT NULL,
    created_by_user_id INT4 REFERENCES users(id) ON DELETE SET NULL,
    updated_by_user_id INT4 REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ(3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at TIMESTAMPTZ(3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
    deleted_at TIMESTAMPTZ(3),
    search_vector tsvector GENERATED ALWAYS AS (
        setweight(to_tsvector('simple'::regconfig, title), 'A')
        || setweight(to_tsvector('simple'::regconfig, body), 'B')
    ) STORED,
    CONSTRAINT notes_title_check CHECK (length(btrim(title)) BETWEEN 1 AND 200),
    CONSTRAINT notes_body_check CHECK (length(body) <= 10000),
    CONSTRAINT notes_version_check CHECK (version >= 1),
    CONSTRAINT notes_change_sequence_check CHECK (change_sequence >= 1)
);

-- The list: a group's live notes, newest first, paged by (updated_at, id).
CREATE INDEX idx_notes_group_updated_id_active
    ON notes (group_id, updated_at DESC, id)
    WHERE deleted_at IS NULL;
-- The weekly digest counts new notes by creation time, independent of later edits.
CREATE INDEX idx_notes_group_created_active
    ON notes (group_id, created_at)
    WHERE deleted_at IS NULL;
-- The "Show deleted" list and the nightly purge. See migration 2026_10_23_0001.
CREATE INDEX idx_notes_group_updated_id_deleted
    ON notes (group_id, updated_at DESC, id)
    WHERE deleted_at IS NOT NULL;
CREATE INDEX idx_notes_deleted_at ON notes (deleted_at) WHERE deleted_at IS NOT NULL;
-- Search over one group's live notes. See migrations 2026_11_22_0001 and 2027_01_22_0001.
CREATE INDEX idx_notes_group_search_vector_active ON notes USING GIN (group_id, search_vector)
    WHERE deleted_at IS NULL;

-- A future pull by cursor: a group's notes changed after a sequence, deleted ones included.
CREATE INDEX idx_notes_group_change_sequence ON notes (group_id, change_sequence);
CREATE INDEX idx_notes_created_by ON notes (created_by_user_id);
CREATE INDEX idx_notes_updated_by ON notes (updated_by_user_id);

-- Per-user settings. See migration 2026_10_05_0001_user_settings.sql.
-- `version` grows by one with every change of the selection. It is not the sequence of a hint: the
-- selection's hint is sent by `GroupSelectedEvent`, from the handler.
CREATE TABLE user_settings (
    user_id INT4 PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    selected_group_id UUID REFERENCES groups(id) ON DELETE SET NULL,
    version INT4 DEFAULT 1 NOT NULL,
    updated_at TIMESTAMPTZ(3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT user_settings_version_check CHECK (version >= 1)
);

CREATE INDEX idx_user_settings_selected_group
    ON user_settings (selected_group_id)
    WHERE selected_group_id IS NOT NULL;

-- Password reset by e-mail. See migrations 2026_10_06_0001_password_reset.sql and
-- 2026_12_14_0002_email_codes.sql (a code, waited for in the browser that asked).
CREATE TABLE password_reset_requests (
    id UUID PRIMARY KEY,
    email TEXT NOT NULL,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    by_operator BOOLEAN DEFAULT false NOT NULL,
    CONSTRAINT password_reset_requests_email_check CHECK (length(email) BETWEEN 3 AND 254)
);

-- Development only: the worker copies every mail here with ENV=dev, for the e2e specs.
CREATE TABLE dev_mail (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    to_address TEXT NOT NULL,
    subject TEXT NOT NULL,
    text_body TEXT NOT NULL,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE INDEX dev_mail_to_address_idx ON dev_mail (to_address, id);

-- A new address waiting for its code; the old one stays until it is proven.
CREATE TABLE email_changes (
    user_id INT4 PRIMARY KEY REFERENCES auth_users (id) ON DELETE CASCADE,
    email TEXT NOT NULL,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT email_changes_email_check CHECK (length(email) BETWEEN 3 AND 254)
);

-- Code mails the worker has not sent yet; the code itself is made at send time.
CREATE TABLE email_code_requests (
    id UUID PRIMARY KEY,
    user_id INT4 NOT NULL REFERENCES auth_users (id) ON DELETE CASCADE,
    email TEXT NOT NULL,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT email_code_requests_email_check CHECK (length(email) BETWEEN 3 AND 254)
);

CREATE INDEX email_code_requests_user_id_idx ON email_code_requests (user_id);

-- Wrong e-mail codes per user, with a lock that grows per failure.
CREATE TABLE email_code_failures (
    user_id INT4 PRIMARY KEY REFERENCES auth_users (id) ON DELETE CASCADE,
    failed_attempts INT4 DEFAULT 0 NOT NULL,
    locked_until TIMESTAMPTZ,
    last_failure_at TIMESTAMPTZ,
    CONSTRAINT email_code_failures_failed_attempts_check CHECK (failed_attempts >= 0)
);

-- Wrong passwords per sign-in name (the SHA-256 of what was typed), with a short lock.
CREATE TABLE password_failures (
    subject CHAR(64) PRIMARY KEY,
    failed_attempts INT4 DEFAULT 0 NOT NULL,
    locked_until TIMESTAMPTZ,
    last_failure_at TIMESTAMPTZ,
    CONSTRAINT password_failures_failed_attempts_check CHECK (failed_attempts >= 0)
);

-- Wrong passwords a signed-in account types at the steps that ask for it again.
CREATE TABLE password_check_failures (
    user_id INT4 PRIMARY KEY REFERENCES auth_users (id) ON DELETE CASCADE,
    failed_attempts INT4 DEFAULT 0 NOT NULL,
    locked_until TIMESTAMPTZ,
    last_failure_at TIMESTAMPTZ,
    CONSTRAINT password_check_failures_failed_attempts_check CHECK (failed_attempts >= 0)
);

-- One subscription per group, paid through a provider. See the migration for the why.
CREATE TABLE billing_customers (
    group_id UUID PRIMARY KEY REFERENCES groups(id) ON DELETE CASCADE,
    provider_customer_id VARCHAR(255) NOT NULL,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE UNIQUE INDEX idx_billing_customers_provider_customer_id
    ON billing_customers (provider_customer_id);

-- Customers handed over by a transfer of ownership, for good. See the migration for the why.
CREATE TABLE billing_handed_over_customers (
    provider_customer_id VARCHAR(255) PRIMARY KEY,
    group_id UUID NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    -- The owner who paid with this customer; `NULL` once their account is deleted.
    previous_owner_user_id INT4 REFERENCES users(id) ON DELETE SET NULL,
    handed_over_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
    -- #2639: this customer's subscription that the group held at the transfer: it runs out and is
    -- never refunded. `NULL` when the group held none of this customer's.
    provider_subscription_id VARCHAR(255)
);

-- A group's subscription as the newest applied event left it. `provider_event_at` and
-- `provider_event_rank` (1 created, 2 updated, 3 canceled) order the events: one that sorts before
-- them is older and changes nothing, so a late delivery never rolls the plan back.
CREATE TABLE subscriptions (
    group_id UUID PRIMARY KEY REFERENCES groups(id) ON DELETE CASCADE,
    provider_subscription_id VARCHAR(255) NOT NULL,
    plan_id VARCHAR(64),
    status INT2 NOT NULL,
    current_period_end TIMESTAMPTZ,
    cancel_at_period_end BOOLEAN DEFAULT FALSE NOT NULL,
    provider_event_at TIMESTAMPTZ NOT NULL,
    provider_event_rank INT2 NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
    -- When the provider first reported it past due: the grace period counts from here. A
    -- later past-due event keeps it; any other status clears it.
    past_due_since TIMESTAMPTZ,
    -- When the trial ends, as the provider last reported it; `NULL` without a trial.
    trial_end TIMESTAMPTZ,
    -- The seats the provider last reported the subscription bills. A per-member plan bills
    -- one per member; the worker changes the subscription when the member count differs.
    quantity INTEGER,
    -- Whether this subscription was ever active, so it has paid at least once. Only then
    -- does a failed payment get the grace period; a trial whose first charge fails gets none.
    ever_active BOOLEAN DEFAULT FALSE NOT NULL,
    -- The customer this subscription bills, so a handed-over customer's subscription is
    -- known by its own customer and not by the group's current one.
    provider_customer_id VARCHAR(255),
    -- How often the price the provider last reported bills; `NULL` when that price is in no
    -- plan.
    billing_period INT2,
    -- When this subscription first became active (the provider's event time), written when
    -- `ever_active` turns true; `NULL` for one that paid before this was recorded.
    active_since TIMESTAMPTZ,
    -- When the provider first reported this subscription canceled; any other status clears it.
    canceled_at TIMESTAMPTZ,
    -- Whether the provider reports this subscription on the founding rate. Added last by
    -- migration t_2027_01_02_100223_billing_founding_places.sql.
    founding BOOLEAN DEFAULT FALSE NOT NULL,
    CONSTRAINT subscriptions_status_check CHECK (status BETWEEN 1 AND 6),
    CONSTRAINT subscriptions_provider_event_rank_check CHECK (provider_event_rank BETWEEN 1 AND 3),
    CONSTRAINT subscriptions_past_due_since_check
        CHECK ((status = 3) = (past_due_since IS NOT NULL)),
    CONSTRAINT subscriptions_billing_period_check CHECK (billing_period IN (1, 2))
);

COMMENT ON COLUMN subscriptions.status IS
    '1=trialing, 2=active, 3=past_due, 4=canceled, 5=incomplete, 6=paused';

COMMENT ON COLUMN subscriptions.billing_period IS '1=month, 2=year';

CREATE INDEX idx_subscriptions_provider_subscription_id
    ON subscriptions (provider_subscription_id);

-- #2244: a plan a person pays for, apart from any group's. See migration
-- t_2026_12_27_033230_user_subscriptions.sql.
CREATE TABLE user_billing_customers (
    user_id INT4 PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    provider_customer_id VARCHAR(255) NOT NULL,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE UNIQUE INDEX idx_user_billing_customers_provider_customer_id
    ON user_billing_customers (provider_customer_id);

-- A person's subscription as the newest applied event left it. The columns mean what they mean in
-- `subscriptions`, and the same code writes both.
CREATE TABLE user_subscriptions (
    user_id INT4 PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    provider_subscription_id VARCHAR(255) NOT NULL,
    plan_id VARCHAR(64),
    status INT2 NOT NULL,
    current_period_end TIMESTAMPTZ,
    cancel_at_period_end BOOLEAN DEFAULT FALSE NOT NULL,
    provider_event_at TIMESTAMPTZ NOT NULL,
    provider_event_rank INT2 NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
    past_due_since TIMESTAMPTZ,
    trial_end TIMESTAMPTZ,
    quantity INTEGER,
    ever_active BOOLEAN DEFAULT FALSE NOT NULL,
    provider_customer_id VARCHAR(255),
    billing_period INT2,
    active_since TIMESTAMPTZ,
    canceled_at TIMESTAMPTZ,
    CONSTRAINT user_subscriptions_status_check CHECK (status BETWEEN 1 AND 6),
    CONSTRAINT user_subscriptions_provider_event_rank_check
        CHECK (provider_event_rank BETWEEN 1 AND 3),
    CONSTRAINT user_subscriptions_past_due_since_check
        CHECK ((status = 3) = (past_due_since IS NOT NULL)),
    CONSTRAINT user_subscriptions_billing_period_check CHECK (billing_period IN (1, 2))
);

COMMENT ON COLUMN user_subscriptions.status IS
    '1=trialing, 2=active, 3=past_due, 4=canceled, 5=incomplete, 6=paused';

COMMENT ON COLUMN user_subscriptions.billing_period IS '1=month, 2=year';

-- Every webhook event already handled, by the provider's event id. It is written in the transaction
-- that applies the event, so a second delivery finds it and changes nothing.
CREATE TABLE billing_events (
    id VARCHAR(255) PRIMARY KEY,
    event_type INT2 NOT NULL,
    received_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT billing_events_event_type_check CHECK (event_type BETWEEN 1 AND 7)
);

-- Invitations to a group. See the migration for the why.
CREATE TABLE group_invitations (
    id UUID PRIMARY KEY,
    group_id UUID NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    token_hash CHAR(64) NOT NULL,
    role INT2 NOT NULL,
    email TEXT,
    max_uses INT4 DEFAULT 1 NOT NULL,
    uses INT4 DEFAULT 0 NOT NULL,
    created_by_user_id INT4 NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TIMESTAMPTZ NOT NULL,
    revoked_at TIMESTAMPTZ,
    declined_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT group_invitations_role_check CHECK (role BETWEEN 1 AND 3),
    CONSTRAINT group_invitations_max_uses_check CHECK (max_uses BETWEEN 1 AND 100),
    CONSTRAINT group_invitations_uses_check CHECK (uses BETWEEN 0 AND max_uses),
    CONSTRAINT group_invitations_token_hash_check CHECK (token_hash ~ '^[0-9a-f]{64}$'),
    CONSTRAINT group_invitations_email_check
        CHECK (email IS NULL OR length(email) BETWEEN 3 AND 254)
);

COMMENT ON COLUMN group_invitations.role IS '1=viewer, 2=editor, 3=admin';

-- A link finds its invitation by the token's hash.
CREATE UNIQUE INDEX idx_group_invitations_token_hash ON group_invitations (token_hash);
-- The group's Invitations section, newest first.
CREATE INDEX idx_group_invitations_group_created ON group_invitations (group_id, created_at DESC);
-- The invitations a person sees for the addresses they proved.
CREATE INDEX idx_group_invitations_email ON group_invitations (email) WHERE email IS NOT NULL;
-- Whether a person ever made an invitation (the first-steps checklist), and the cascade when a
-- user is deleted.
CREATE INDEX idx_group_invitations_created_by ON group_invitations (created_by_user_id);

-- Who accepted each invitation. A person accepts one invitation once: a member removed from the
-- group cannot come back through the invitation link they joined with.
CREATE TABLE group_invitation_acceptances (
    invitation_id UUID NOT NULL REFERENCES group_invitations(id) ON DELETE CASCADE,
    user_id INT4 NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    accepted_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
    PRIMARY KEY (invitation_id, user_id)
);

-- Mail subscriptions for visitors. See migration 2026_10_17_0001_subscribers.sql.
CREATE TABLE subscribers (
  list_id text NOT NULL,
  email text NOT NULL,
  key text NOT NULL,
  subscribed_at timestamptz NOT NULL,
  -- #527: the language of the page the address confirmed on, for its mails.
  language TEXT,
  PRIMARY KEY (list_id, email),
  CONSTRAINT subscribers_list_key_unique UNIQUE (list_id, key),
  CONSTRAINT subscribers_language_check CHECK (length(language) BETWEEN 2 AND 35)
);

CREATE INDEX idx_subscribers_list_subscribed ON subscribers (list_id, subscribed_at);

CREATE TABLE subscriber_unsubscribes (
  list_id text NOT NULL,
  mark text NOT NULL,
  unsubscribed_at timestamptz NOT NULL,
  PRIMARY KEY (list_id, mark)
);

CREATE INDEX idx_subscriber_unsubscribes_at ON subscriber_unsubscribes (list_id, unsubscribed_at);

CREATE TABLE subscriber_sends (
  list_id text NOT NULL,
  issue text NOT NULL,
  subject text NOT NULL,
  started_at timestamptz NOT NULL,
  audience text[],
  recipients text[],
  sent integer,
  failed integer,
  completed_at timestamptz,
  PRIMARY KEY (list_id, issue)
);

CREATE TABLE subscriber_send_recipients (
  list_id text NOT NULL,
  issue text NOT NULL,
  mark text NOT NULL,
  PRIMARY KEY (list_id, issue, mark),
  FOREIGN KEY (list_id, issue) REFERENCES subscriber_sends (list_id, issue) ON DELETE CASCADE
);

CREATE TABLE subscriber_send_failures (
  list_id text NOT NULL,
  issue text NOT NULL,
  mark text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('permanent', 'temporary')),
  attempt bigint GENERATED ALWAYS AS IDENTITY,
  PRIMARY KEY (list_id, issue, mark),
  FOREIGN KEY (list_id, issue) REFERENCES subscriber_sends (list_id, issue) ON DELETE CASCADE
);

CREATE TABLE subscriber_send_locks (
  list_id text NOT NULL,
  issue text NOT NULL,
  owner text NOT NULL,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (list_id, issue)
);

-- One row per mail the worker has not sent yet: a confirm link after POST /api/subscribers, or a
-- welcome mail after a confirm. A job in outbox_events carries no payload, so the job points at
-- this row by id. The API writes the row and the job the same way for a known and a new address,
-- and only the worker signs a token. The worker deletes the row once it has handled it; the nightly
-- cleanup removes rows it never reached.
CREATE TABLE subscription_requests (
  id UUID PRIMARY KEY,
  list_id TEXT NOT NULL,
  email TEXT NOT NULL,
  created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
  -- #527: the language of the page that asked, for the mail.
  language TEXT,
  CONSTRAINT subscription_requests_email_check CHECK (length(email) BETWEEN 3 AND 254),
  CONSTRAINT subscription_requests_language_check CHECK (length(language) BETWEEN 2 AND 35)
);

CREATE INDEX idx_subscription_requests_created ON subscription_requests (created_at);

-- The rendered issue `deno task subscribers:send` stores for the send-issue job, which points at it
-- by id. `html` and `text` hold the unsubscribe placeholder that sendIssue fills per recipient.
-- Kept after the send, so a rerun of the same issue mails only the addresses the first run missed.
CREATE TABLE subscriber_issue_content (
  id UUID PRIMARY KEY,
  list_id TEXT NOT NULL,
  issue_id TEXT NOT NULL,
  subject TEXT NOT NULL,
  html TEXT NOT NULL,
  text TEXT NOT NULL,
  created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
  -- #527: the issue's language, whose subscribers alone get it; NULL for the whole list.
  language TEXT,
  CONSTRAINT subscriber_issue_content_list_issue_unique UNIQUE (list_id, issue_id),
  CONSTRAINT subscriber_issue_content_language_check CHECK (length(language) BETWEEN 2 AND 35)
);

-- A person's request to delete their account. See migration 2026_10_20_0001.
CREATE TABLE account_deletions (
    id UUID PRIMARY KEY,
    user_id INT4 NOT NULL UNIQUE REFERENCES auth_users(id) ON DELETE CASCADE,
    requested_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
    delete_after TIMESTAMPTZ NOT NULL
);

CREATE INDEX idx_account_deletions_delete_after ON account_deletions (delete_after);

-- A restore whose mail is not sent yet. See migration 2026_10_20_0001.
CREATE TABLE account_restorations (
    id UUID PRIMARY KEY,
    user_id INT4 NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
    restored_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE INDEX idx_account_restorations_user_id ON account_restorations (user_id);

-- A sign-in method linked or unlinked whose mail is not sent yet. See migration
-- 2026_11_07_0001.
CREATE TABLE sign_in_method_changes (
    id UUID PRIMARY KEY,
    user_id INT4 NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
    event_type INT2 NOT NULL CHECK (event_type IN (13, 14)),
    method VARCHAR(64) NOT NULL,
    changed_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE INDEX idx_sign_in_method_changes_user_id ON sign_in_method_changes (user_id);

-- #147: the in-app inbox. One row is one thing the app tells a person: an invitation, a role
-- change, a removal, a group handed to them. The row is written in the transaction of the change it
-- tells about, so it exists exactly when the change does. `payload` holds the few facts the
-- sentence needs, never a note body or an address. `link` is the in-app page the notification is
-- about. A row of a deleted account goes with the account; a read row is deleted by the worker's
-- nightly cleanup 90 days after `read_at`.
CREATE TABLE notifications (
    id BIGSERIAL PRIMARY KEY,
    user_id INT4 NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind VARCHAR(64) NOT NULL,
    payload JSONB DEFAULT '{}' NOT NULL,
    link TEXT NOT NULL,
    read_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT notifications_kind_check CHECK (length(btrim(kind)) BETWEEN 1 AND 64),
    CONSTRAINT notifications_link_check CHECK (
        length(link) BETWEEN 1 AND 500
        AND link LIKE '/%'
        AND link NOT LIKE '//%'
        AND position('\' IN link) = 0
        AND link !~ '[[:space:][:cntrl:]]'
    )
);

-- A person's inbox: their notifications, newest first, paged by id.
CREATE INDEX idx_notifications_user_id_desc ON notifications (user_id, id DESC);
-- The bell's number: only unread rows, so it stays cheap in a long inbox.
CREATE INDEX idx_notifications_unread ON notifications (user_id) WHERE read_at IS NULL;
-- The retention job: read rows past their 90 days, across every user.
CREATE INDEX idx_notifications_read_at ON notifications (read_at) WHERE read_at IS NOT NULL;
-- The retention job: unread rows past their year. See migration 2026_11_06_0001.
CREATE INDEX idx_notifications_unread_created_at ON notifications (created_at) WHERE read_at IS NULL;

-- #167: personal API tokens. See migration 2026_10_25_0001_api_tokens.sql. A person lets a script use the API in one of their groups. Only a
-- keyed SHA-256 of the token is kept (`token_hash`): the token itself is shown once and never
-- stored. `access` is 1 for read-only, 2 for read-write. `expires_at` is NULL for a token that
-- never expires. `last_used_at` is written at most every few minutes. Revoking sets `revoked_at`
-- (migration 2026_10_30_0001_api_token_hardening.sql), so the next request with the token is refused
-- and can still be audited; the worker deletes the row 30 days later. The row goes with its owner
-- and with its group.
-- spy4x/issuemill#2183: a row can also be a person's approval of an OAuth client (migration
-- t_2026_12_25_013900_connect_apps.sql). It names the client in `oauth_client_id` instead of holding
-- a hash, only reads, always expires, and names no group, since it covers all of its person's. The
-- client's own tokens are in `mcp_oauth`, and each names this row as its subject. `oauth_loopback`
-- says that the client receives its code on the person's own device; such an approval replaces no
-- other one, since two devices then share one client id. `oauth_client_name` is the unchecked name
-- the client gives itself (migration t_2026_12_25_094434_approved_app_names.sql).
CREATE TABLE api_tokens (
    id UUID PRIMARY KEY,
    user_id INT4 NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    group_id UUID REFERENCES groups(id) ON DELETE CASCADE,
    name VARCHAR(60) NOT NULL,
    token_hash CHAR(64),
    access INT2 NOT NULL,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
    expires_at TIMESTAMPTZ,
    last_used_at TIMESTAMPTZ,
    revoked_at TIMESTAMPTZ,
    oauth_client_id TEXT,
    oauth_loopback BOOLEAN,
    oauth_client_name VARCHAR(100),
    CONSTRAINT api_tokens_token_hash_key UNIQUE (token_hash),
    CONSTRAINT api_tokens_name_check CHECK (length(btrim(name)) BETWEEN 1 AND 60),
    CONSTRAINT api_tokens_access_check CHECK (access IN (1, 2)),
    CONSTRAINT api_tokens_token_hash_check CHECK (token_hash ~ '^[0-9a-f]{64}$'),
    CONSTRAINT api_tokens_oauth_client_id_check
        CHECK (length(oauth_client_id) BETWEEN 1 AND 2048),
    CONSTRAINT api_tokens_credential_check CHECK (num_nonnulls(token_hash, oauth_client_id) = 1),
    CONSTRAINT api_tokens_oauth_expiry_check
        CHECK (oauth_client_id IS NULL OR expires_at IS NOT NULL),
    CONSTRAINT api_tokens_oauth_loopback_check
        CHECK ((oauth_client_id IS NULL) = (oauth_loopback IS NULL)),
    CONSTRAINT api_tokens_oauth_read_only_check CHECK (oauth_client_id IS NULL OR access = 1),
    CONSTRAINT api_tokens_oauth_group_check
        CHECK ((oauth_client_id IS NULL) = (group_id IS NOT NULL)),
    CONSTRAINT api_tokens_oauth_client_name_check
        CHECK (oauth_client_name IS NULL OR oauth_client_id IS NOT NULL)
);

-- A person's list of tokens, newest first.
CREATE INDEX idx_api_tokens_user_id ON api_tokens (user_id, created_at DESC);
-- The cascade from a deleted group.
CREATE INDEX idx_api_tokens_group_id ON api_tokens (group_id);

-- How many requests each group's API tokens sent to the token API, per UTC day. Counts only: no
-- path, body or token. The token API adds one per request with an upsert on the key; the worker's
-- nightly cleanup deletes the days past the overview's longest range and the period before it.
-- See migration t_2026_12_30_032319_api_calls_daily.sql.
CREATE TABLE api_calls_daily (
    group_id UUID NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    day DATE NOT NULL,
    calls INT4 NOT NULL,
    PRIMARY KEY (group_id, day)
);

-- spy4x/issuemill#2183: the records of the authorization server in `@spy4x/server/mcp-oauth`
-- (consents, codes, access and refresh tokens). Every secret in a key is hashed by the library;
-- `expires_at` is in milliseconds.
CREATE TABLE mcp_oauth (
    kind text NOT NULL,
    key text NOT NULL,
    payload text NOT NULL,
    expires_at bigint NOT NULL,
    grant_id text,
    PRIMARY KEY (kind, key)
);
CREATE INDEX mcp_oauth_expiry ON mcp_oauth (expires_at);
CREATE INDEX mcp_oauth_grant ON mcp_oauth (grant_id) WHERE grant_id IS NOT NULL;

-- spy4x/issuemill#2183: credentials a person makes for an app that asks for a Client ID and a Client
-- secret. `id` is the Client ID. Only the SHA-256 of the secret is kept: the secret is random, and is
-- shown once. An approval names the client in `api_tokens.oauth_client_id`, without a foreign key,
-- since an app that publishes its own client address has no row here.
CREATE TABLE app_credentials (
    id UUID PRIMARY KEY,
    user_id INT4 NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name VARCHAR(60) NOT NULL,
    redirect_uri VARCHAR(2000) NOT NULL,
    secret_hash CHAR(64) NOT NULL,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT app_credentials_name_check CHECK (length(btrim(name)) BETWEEN 1 AND 60),
    CONSTRAINT app_credentials_redirect_uri_check CHECK (redirect_uri ~* '^https:'),
    CONSTRAINT app_credentials_secret_hash_check CHECK (secret_hash ~ '^[0-9a-f]{64}$')
);

CREATE INDEX idx_app_credentials_user_id ON app_credentials (user_id, created_at DESC);

-- The audit rows of an account: sign-in, sign-out, profile, sessions and personal API tokens. See
-- migration 2026_01_26_0002_auth_profiles_audit.sql and, for the event types, the migrations that
-- widen the check (the last is t_2026_12_27_033231_referral_actions.sql). `identifier` is plain
-- text with no foreign key, so a row outlives what it names.
CREATE TABLE auth_audits (
    id SERIAL PRIMARY KEY,
    user_id INT4 NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    event_type INT2 NOT NULL,
    identifier VARCHAR(320),
    ip VARCHAR(45),
    user_agent VARCHAR(300),
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
    deleted_at TIMESTAMPTZ,
    CONSTRAINT auth_audits_event_type_check
        CHECK (event_type = ANY (ARRAY[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51, 52, 53, 54, 55, 56]))
);

CREATE INDEX idx_auth_audits_user_created_at ON auth_audits (user_id, created_at DESC);
CREATE INDEX idx_auth_audits_event_type ON auth_audits (event_type);
-- #424: the dashboard's active people per day read the trail by time alone.
CREATE INDEX idx_auth_audits_created_at ON auth_audits (created_at);
-- #462: the audit log's filters by IP prefix and by operator (`operator:<id>` rows only).
CREATE INDEX idx_auth_audits_ip ON auth_audits (ip text_pattern_ops);
CREATE INDEX idx_auth_audits_operator ON auth_audits (identifier text_pattern_ops)
    WHERE identifier LIKE 'operator:%';

-- #165: starter data on sign-up. See migration 2026_10_26_0001_starter_data.sql. Sign-up writes one
-- row here and queues a worker job that names it. The job creates the welcome note in the person's
-- first group, then sets `done_at` in a second write. The note's id is the request's id, so a job
-- that runs again, even after a crash between the two writes, finds the note and adds none. One
-- row per user: the unique key also stops a second request. The row goes with
-- the auth user.
CREATE TABLE starter_data_requests (
    id UUID PRIMARY KEY,
    user_id INT4 NOT NULL UNIQUE REFERENCES auth_users(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
    done_at TIMESTAMPTZ,
    language TEXT
);

-- Tags: the second offline-writable aggregate and the parent of notes (docs/aggregates.md,
-- "Relations between aggregates"). A tag belongs to one group and has a name and a colour. Every
-- member reads a group's tags and an editor or above writes them; the handlers check that.
--
-- `version` and `change_sequence` work as on notes. A tag is deleted for good, so there is no
-- `deleted_at`: the delete still records one change on the group, which announces it.
--
-- Names are unique in a group without regard to case, so "Work" and "work" cannot both exist.
CREATE TABLE tags (
    id UUID PRIMARY KEY,
    group_id UUID NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    name VARCHAR(40) NOT NULL,
    color VARCHAR(10) DEFAULT '#4b5563' NOT NULL,
    version INT4 DEFAULT 1 NOT NULL,
    change_sequence BIGINT NOT NULL,
    created_by_user_id INT4 REFERENCES users(id) ON DELETE SET NULL,
    updated_by_user_id INT4 REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ(3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at TIMESTAMPTZ(3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT tags_name_check CHECK (length(btrim(name)) BETWEEN 1 AND 40),
    CONSTRAINT tags_color_check CHECK (color ~ '^#[0-9a-f]{6}$'),
    CONSTRAINT tags_version_check CHECK (version >= 1),
    CONSTRAINT tags_change_sequence_check CHECK (change_sequence >= 1)
);

CREATE UNIQUE INDEX idx_tags_group_name ON tags (group_id, lower(name));
CREATE INDEX idx_tags_group_change_sequence ON tags (group_id, change_sequence);
CREATE INDEX idx_tags_created_by ON tags (created_by_user_id);
CREATE INDEX idx_tags_updated_by ON tags (updated_by_user_id);

-- The link between a note and a tag. Deleting a tag removes its links and never touches the notes
-- (ADR 003, section 5, rule 3), so a tag's delete does not change any note's version. The tag
-- being in the note's group is kept by the repository, not by the database.
CREATE TABLE note_tags (
    note_id UUID NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
    tag_id UUID NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
    PRIMARY KEY (note_id, tag_id)
);

CREATE INDEX idx_note_tags_tag ON note_tags (tag_id);

-- #429: when the backup service last finished a backup well, per target (`database` today). See
-- migration 2026_11_14_0001_backup_status.sql. `infra/backup/backup.sh` writes it; the API reads it.
CREATE TABLE backup_status (
    target VARCHAR(32) PRIMARY KEY,
    succeeded_at TIMESTAMPTZ NOT NULL
);

-- #254: the public demo's reset writes one row, for the day's data seed, as its last step; the
-- worker seeds again unless it exists. See migration t_2026_12_27_033224_demo_seeds.sql.
CREATE TABLE demo_seeds (
    data_seed INTEGER PRIMARY KEY,
    seeded_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL
);

-- #196: one row per billing action an operator asked for, by the idempotency key the page made.
-- The key is claimed before the provider is called; the audit row is written once (`audited_at`).
-- See migration 2026_11_16_0001_admin_billing.sql.
CREATE TABLE admin_billing_actions (
    idempotency_key UUID PRIMARY KEY,
    action VARCHAR(32) NOT NULL,
    group_id UUID NOT NULL,
    operator_id INT4 NOT NULL,
    -- The new trial end the first try computed for time at no charge, so a retry sends the provider
    -- the same request; `NULL` for the other actions.
    until TIMESTAMPTZ,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
    audited_at TIMESTAMPTZ,
    -- The request that holds the claim: only it gives the key back, and a duplicate while it runs
    -- is refused. A claim older than the lease, or one its request ended without an audit
    -- (`claimed_at = '-infinity'`), is taken over with a new token.
    -- See migration t_2026_12_27_033205_admin_billing_claim_token.sql.
    claim_token UUID,
    claimed_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL
);

-- #142: a sign-up waits here for the code mailed to its address; the account is created only
-- once the code is entered. See migration 2026_11_17_0001_sign_up_requests.sql.
CREATE TABLE sign_up_requests (
    id UUID PRIMARY KEY,
    email TEXT NOT NULL,
    secret TEXT NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
    -- #224: set when a guest keeps their own account with this address and password.
    guest_user_id INT4 REFERENCES users(id) ON DELETE CASCADE,
    -- #277: the language of the page that asked, for the code mail.
    language TEXT,
    CONSTRAINT sign_up_requests_email_check CHECK (length(email) BETWEEN 3 AND 254),
    CONSTRAINT sign_up_requests_language_check CHECK (length(language) BETWEEN 2 AND 35)
);

CREATE INDEX sign_up_requests_expires_at_idx ON sign_up_requests (expires_at);

-- One code mail of a waiting sign-up that the worker has not sent yet.
CREATE TABLE sign_up_code_requests (
    id UUID PRIMARY KEY,
    sign_up_id UUID NOT NULL REFERENCES sign_up_requests (id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE INDEX sign_up_code_requests_sign_up_id_idx ON sign_up_code_requests (sign_up_id);

-- #163: a person's display preferences, one versioned row per person. See migration
-- 2026_11_20_0001_user_preferences.sql.
CREATE TABLE user_preferences (
    user_id INT4 PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    value JSONB DEFAULT '{}'::jsonb NOT NULL,
    version INT4 DEFAULT 0 NOT NULL,
    first_time_zone VARCHAR(64),
    first_locale VARCHAR(64),
    updated_at TIMESTAMPTZ(3),
    CONSTRAINT user_preferences_version_check CHECK (version >= 0)
);

-- #224: guest accounts. See migration 2026_11_26_0001_guest_accounts.sql.
CREATE TABLE guest_events (
    id UUID PRIMARY KEY,
    kind INT2 NOT NULL,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT guest_events_kind_check CHECK (kind BETWEEN 1 AND 3)
);

CREATE INDEX idx_guest_events_kind_created_at ON guest_events (kind, created_at);

CREATE TABLE guest_switches (
    guest_user_id INT4 PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    target_user_id INT4 NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    target_key_id INT4 NOT NULL,
    method TEXT NOT NULL,
    needs_password BOOLEAN NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT guest_switches_key_fkey FOREIGN KEY (target_key_id, target_user_id)
        REFERENCES auth_keys (id, user_id) ON DELETE CASCADE,
    CONSTRAINT guest_switches_other_user_check CHECK (target_user_id <> guest_user_id)
);

CREATE TABLE guest_reminders (
    user_id INT4 NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind INT2 NOT NULL,
    sent_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
    PRIMARY KEY (user_id, kind),
    CONSTRAINT guest_reminders_kind_check CHECK (kind BETWEEN 1 AND 3)
);

-- #391: sign-in by e-mail (a link until #752, now a code). See migrations
-- 2026_11_29_0001_sign_in_links.sql and 2026_12_14_0002_email_codes.sql.
CREATE TABLE sign_in_code_requests (
    id UUID PRIMARY KEY,
    email TEXT NOT NULL,
    next TEXT,
    requested_by_user_id INT4 REFERENCES users(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
    -- #277: the language of the page that asked, for the code mail.
    language TEXT,
    -- #752: the request, and its code, work until then; a new code moves it on.
    expires_at TIMESTAMPTZ NOT NULL,
    CONSTRAINT sign_in_code_requests_email_check CHECK (length(email) BETWEEN 3 AND 254),
    CONSTRAINT sign_in_code_requests_next_check CHECK (length(next) BETWEEN 1 AND 2048),
    CONSTRAINT sign_in_code_requests_language_check CHECK (length(language) BETWEEN 2 AND 35)
);

CREATE INDEX idx_sign_in_code_requests_email ON sign_in_code_requests (email);

-- #806: a post body's reading minutes, for `blog_posts.reading_minutes`. See migration
-- t_2026_12_27_015702_blog_reading_minutes_cjk.sql.
CREATE FUNCTION blog_reading_minutes(body TEXT) RETURNS INT4
LANGUAGE sql IMMUTABLE PARALLEL SAFE
RETURN (
    WITH cjk(pattern) AS (VALUES (
        '[·̣̅⺀-⺙⺛-⻳⼀-⿕⿰-⿿、-〃'
        '々-】〓-〟〡-〭〰-〵〷-〿ぁ-ゖ'
        '゙-ヿ㆐-㆟㇀-㇥㇯-ㇿ㈠-㉇㊀-㊰'
        '㋀-㋋㋐-㍰㍻-㍿㏠-㏾㐀-䶿一-鿿'
        '꜀-꜇豈-舘並-龎﹅-﹆｡-ﾟ'
        '\U00016fe2-\U00016fe3\U00016ff0-\U00016ff1\U0001aff0-\U0001aff3\U0001aff5-\U0001affb'
        '\U0001affd-\U0001affe\U0001b000-\U0001b122\U0001b132\U0001b150-\U0001b152\U0001b155'
        '\U0001b164-\U0001b167\U0001d360-\U0001d371\U0001f200\U0001f250-\U0001f251'
        '\U00020000-\U0002a6df\U0002a700-\U0002b739\U0002b740-\U0002b81d\U0002b820-\U0002cea1'
        '\U0002ceb0-\U0002ebe0\U0002ebf0-\U0002ee5d\U0002f800-\U0002fa1d\U00030000-\U0003134a\U00031350-\U000323af]'
    ))
    SELECT GREATEST(1, round((
        regexp_count(
            regexp_replace(body, pattern, ' ', 'g'),
            '[^\t\n\v\f\r    -     　﻿]+'
        )
        + regexp_count(body, pattern) * 230.0 / CASE
            WHEN body ~ ('[ぁ-ゖゝ-ゟァ-ヺヽ-ヿㇰ-ㇿ'
                '㋐-㋾㌀-㍗ｦ-ｯｱ-ﾝ\U0001aff0-\U0001aff3'
                '\U0001aff5-\U0001affb\U0001affd-\U0001affe\U0001b000-\U0001b122\U0001b132'
                '\U0001b150-\U0001b152\U0001b155\U0001b164-\U0001b167\U0001f200]')
            THEN 650 ELSE 450 END
    ) / 230.0))::int4
    FROM cjk
);

-- #395: the blog's posts. See migration 2026_11_30_0001_blog_posts.sql.
CREATE TABLE blog_posts (
    id UUID PRIMARY KEY,
    slug VARCHAR(100) NOT NULL,
    title VARCHAR(200) NOT NULL,
    seo_title VARCHAR(70),
    description VARCHAR(300) NOT NULL,
    tldr TEXT[] DEFAULT '{}' NOT NULL,
    topic VARCHAR(50),
    cover_url VARCHAR(2000),
    cover_alt VARCHAR(300),
    body_md TEXT DEFAULT '' NOT NULL,
    status VARCHAR(16) DEFAULT 'draft' NOT NULL,
    publish_at TIMESTAMPTZ,
    published_at TIMESTAMPTZ,
    content_updated_at TIMESTAMPTZ,
    author_id INT4,
    author_name VARCHAR(101),
    newsletter_list VARCHAR(64),
    newsletter_sent_at TIMESTAMPTZ,
    newsletter_recipients INT4,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
    version INT4 DEFAULT 1 NOT NULL,
    -- #527: the post's language, and the post it translates. See 2026_12_10_0001_blog_language.sql.
    language TEXT NOT NULL,
    translation_of UUID REFERENCES blog_posts(id) ON DELETE SET NULL,
    -- #416: the reading minutes of `body_md`. See 2026_12_12_0001_blog_reading_minutes.sql.
    -- #806: Chinese and Japanese counted by characters. See t_2026_12_27_015702_blog_reading_minutes_cjk.sql.
    reading_minutes INT4 GENERATED ALWAYS AS (blog_reading_minutes(body_md)) STORED,
    -- #730: the page the author's name links to. See 2026_12_13_0001_blog_author_url.sql.
    author_url VARCHAR(2000),
    -- #733: intro, related feature, a cover file, the Dev.to cross-post. See
    -- 2026_12_14_0004_blog_publishing.sql.
    intro VARCHAR(600),
    related_feature VARCHAR(100),
    cover_file VARCHAR(120),
    crossposted_at TIMESTAMPTZ,
    devto_url VARCHAR(2000),
    CONSTRAINT blog_posts_slug_unique UNIQUE (slug),
    CONSTRAINT blog_posts_slug_check CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
    CONSTRAINT blog_posts_status_check CHECK (status IN ('draft', 'scheduled', 'published')),
    CONSTRAINT blog_posts_tldr_check CHECK (cardinality(tldr) <= 5),
    CONSTRAINT blog_posts_body_check CHECK (length(body_md) <= 200000),
    CONSTRAINT blog_posts_cover_check
        CHECK (cover_url IS NULL OR (cover_url LIKE 'https://%' AND cover_alt IS NOT NULL)),
    CONSTRAINT blog_posts_scheduled_check CHECK (status <> 'scheduled' OR publish_at IS NOT NULL),
    CONSTRAINT blog_posts_published_check
        CHECK (status <> 'published' OR (publish_at IS NOT NULL AND published_at IS NOT NULL)),
    CONSTRAINT blog_posts_version_check CHECK (version >= 1),
    CONSTRAINT blog_posts_language_check CHECK (length(language) BETWEEN 2 AND 35),
    CONSTRAINT blog_posts_translation_check CHECK (translation_of <> id),
    CONSTRAINT blog_posts_author_url_check
        CHECK (author_url IS NULL OR author_url LIKE 'https://%'),
    CONSTRAINT blog_posts_related_feature_check
        CHECK (related_feature IS NULL OR related_feature ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
    CONSTRAINT blog_posts_cover_file_check
        CHECK (cover_file IS NULL OR
            (cover_file ~ '^[a-z0-9]+(-[a-z0-9]+)*\.(svg|webp)$' AND cover_alt IS NOT NULL)),
    CONSTRAINT blog_posts_devto_url_check
        CHECK (devto_url IS NULL OR (devto_url LIKE 'https://%' AND crossposted_at IS NOT NULL))
);

CREATE UNIQUE INDEX blog_posts_translation_language_unique
    ON blog_posts (translation_of, language) WHERE translation_of IS NOT NULL;

-- The public website's reads: newest published first, and the same per topic.
CREATE INDEX idx_blog_posts_published ON blog_posts (published_at DESC) WHERE status = 'published';
CREATE INDEX idx_blog_posts_topic_published
    ON blog_posts (topic, published_at DESC) WHERE status = 'published';
CREATE INDEX idx_blog_posts_language_published
    ON blog_posts (language, published_at DESC) WHERE status = 'published';
-- The admin list, most recently changed first.
CREATE INDEX idx_blog_posts_updated ON blog_posts (updated_at DESC, id DESC);

-- #418: the old addresses of posts that moved. See migration 2026_12_13_0002_blog_slug_redirects.sql.
CREATE TABLE blog_slug_redirects (
    slug VARCHAR(100) PRIMARY KEY,
    post_id UUID NOT NULL REFERENCES blog_posts(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE INDEX idx_blog_slug_redirects_post ON blog_slug_redirects (post_id);

CREATE FUNCTION keep_blog_slug_redirect() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    DELETE FROM blog_slug_redirects WHERE slug = NEW.slug;
    IF TG_OP = 'UPDATE' AND OLD.published_at IS NOT NULL THEN
        INSERT INTO blog_slug_redirects (slug, post_id) VALUES (OLD.slug, NEW.id)
        ON CONFLICT (slug) DO UPDATE SET post_id = EXCLUDED.post_id, created_at = now();
    END IF;
    RETURN NULL;
END;
$$;

CREATE TRIGGER blog_posts_slug_insert
    AFTER INSERT ON blog_posts
    FOR EACH ROW EXECUTE FUNCTION keep_blog_slug_redirect();

CREATE TRIGGER blog_posts_slug_update
    AFTER UPDATE OF slug ON blog_posts
    FOR EACH ROW WHEN (OLD.slug IS DISTINCT FROM NEW.slug)
    EXECUTE FUNCTION keep_blog_slug_redirect();

-- #418: a post's earlier versions. See migration 2026_12_14_0001_blog_post_revisions.sql.
CREATE TABLE blog_post_revisions (
    id UUID PRIMARY KEY,
    post_id UUID NOT NULL REFERENCES blog_posts(id) ON DELETE CASCADE,
    slug VARCHAR(100) NOT NULL,
    title VARCHAR(200) NOT NULL,
    seo_title VARCHAR(70),
    description VARCHAR(300) NOT NULL,
    tldr TEXT[] DEFAULT '{}' NOT NULL,
    topic VARCHAR(50),
    cover_url VARCHAR(2000),
    cover_alt VARCHAR(300),
    author_url VARCHAR(2000),
    body_md TEXT NOT NULL,
    language TEXT NOT NULL,
    translation_of UUID,
    saved_by_id INT4,
    saved_by_name VARCHAR(320),
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
    -- 2026_12_14_0004_blog_publishing.sql.
    intro VARCHAR(600),
    related_feature VARCHAR(100)
);

CREATE INDEX idx_blog_post_revisions_post
    ON blog_post_revisions (post_id, created_at DESC, id DESC);

-- #229: a person's data exports. See migration 2026_12_01_0001_data_exports.sql.
CREATE TABLE data_exports (
    id UUID PRIMARY KEY,
    user_id INT4 NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
    requested_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
    ready_at TIMESTAMPTZ,
    expires_at TIMESTAMPTZ,
    expired_at TIMESTAMPTZ,
    size_bytes INT8,
    CONSTRAINT data_exports_ready_check
        CHECK ((ready_at IS NULL) = (expires_at IS NULL) AND (ready_at IS NULL) = (size_bytes IS NULL)),
    CONSTRAINT data_exports_size_check CHECK (size_bytes >= 0)
);

CREATE INDEX idx_data_exports_user_requested ON data_exports (user_id, requested_at DESC);

-- #269: a notification on its way to the person's Telegram chat. See migration
-- 2026_12_04_0001_telegram.sql. The worker's job names this row, reads the notification and the
-- link when it runs, and deletes the row once the message is sent.
CREATE TABLE telegram_messages (
    id UUID PRIMARY KEY,
    user_id INT4 NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    notification_id BIGINT NOT NULL REFERENCES notifications(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE INDEX idx_telegram_messages_user_id ON telegram_messages (user_id);
CREATE INDEX idx_telegram_messages_notification_id ON telegram_messages (notification_id);

-- #290: the Slack app installed in a workspace (docs/slack.md). One row per workspace: a second
-- install of the same team replaces the row, its token and the person who installed it. The bot
-- token is sealed with SLACK_TOKEN_KEY and the row's team id as context, so a ciphertext copied to
-- another row does not open. The row goes when Slack says the app was uninstalled or its token
-- revoked, when the person disconnects, and with its person.
CREATE TABLE slack_installs (
    id UUID PRIMARY KEY,
    user_id INT4 NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    team_id TEXT NOT NULL UNIQUE,
    team_name TEXT,
    app_id TEXT NOT NULL,
    bot_user_id TEXT NOT NULL,
    scopes TEXT NOT NULL,
    channel_id TEXT,
    bot_token_encrypted TEXT NOT NULL,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
    installer_slack_id TEXT
);

CREATE INDEX idx_slack_installs_user_id ON slack_installs (user_id);

-- #1807: a notification on its way to the person's devices as a web push. See migration
-- t_2026_12_27_033209_push_messages.sql. The worker's job names this row, reads the notification when
-- it runs, and deletes the row once it is done.
CREATE TABLE push_messages (
    id UUID PRIMARY KEY,
    user_id INT4 NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    notification_id BIGINT NOT NULL REFERENCES notifications(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE INDEX idx_push_messages_user_id ON push_messages (user_id);
CREATE INDEX idx_push_messages_notification_id ON push_messages (notification_id);

-- Note attachments (docs/files.md). A file is kept in the file store under `object_key`;
-- this table says which note it belongs to. A note's group is the file's group, so a file moves
-- with its note and needs no group column of its own. Deleting the note (its purge, its group's,
-- its owner's account) deletes the row through the foreign key, and the trigger below queues the
-- stored object for the worker to delete.
CREATE TABLE note_attachments (
    id UUID PRIMARY KEY,
    note_id UUID NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
    object_key VARCHAR(200) NOT NULL,
    name VARCHAR(255) NOT NULL,
    content_type VARCHAR(100) NOT NULL,
    size_bytes INT4 NOT NULL,
    created_by_user_id INT4 REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ(3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT note_attachments_object_key_unique UNIQUE (object_key),
    CONSTRAINT note_attachments_name_check CHECK (length(btrim(name)) BETWEEN 1 AND 255),
    CONSTRAINT note_attachments_size_check CHECK (size_bytes >= 1)
);

CREATE INDEX idx_note_attachments_note ON note_attachments (note_id, created_at, id);
CREATE INDEX idx_note_attachments_created_by ON note_attachments (created_by_user_id);

-- An upload that was signed, by any feature: an attachment's names its record by kind and id
-- (`note`), a profile picture's has neither. No foreign key, since the kinds' records live in
-- tables of their own: the confirm checks the record is still live under the group's lock. The
-- browser PUTs to `staging_key`; the confirm settles this row first (`settled_at`), so one upload
-- is confirmed at most once, only by `user_id` and only through its own kind. The id is the
-- file's id once confirmed. The worker deletes rows a day after they were signed or settled, and
-- queues the file of a settled one that no row uses. A deleted account's rows stay until then, with
-- `user_id` emptied: they are the only record of a file that never got its own row.
CREATE TABLE file_uploads (
    id UUID PRIMARY KEY,
    user_id INT4 REFERENCES users(id) ON DELETE SET NULL,
    staging_key VARCHAR(200) NOT NULL,
    name VARCHAR(255) NOT NULL,
    content_type VARCHAR(100) NOT NULL,
    size_bytes INT4 NOT NULL,
    created_at TIMESTAMPTZ(3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
    -- When the upload was confirmed or cancelled; NULL while it waits. A settled row stays until
    -- the clean-up, so the hourly upload budget still counts it.
    settled_at TIMESTAMPTZ(3),
    record_kind VARCHAR(40),
    record_id UUID,
    cancelled_at TIMESTAMPTZ(3),
    CONSTRAINT file_uploads_staging_key_unique UNIQUE (staging_key),
    CONSTRAINT file_uploads_size_check CHECK (size_bytes >= 1),
    CONSTRAINT file_uploads_record_check CHECK ((record_kind IS NULL) = (record_id IS NULL))
);

CREATE INDEX idx_file_uploads_record ON file_uploads (record_kind, record_id);
CREATE INDEX idx_file_uploads_user ON file_uploads (user_id);
CREATE INDEX idx_file_uploads_created ON file_uploads (created_at);

-- Stored objects to delete. No foreign key, so the demo's nightly wipe keeps it (KEPT_TABLES) and
-- a deleted row's object is still found. The worker deletes the object, then the row.
CREATE TABLE file_deletions (
    object_key VARCHAR(200) PRIMARY KEY,
    queued_at TIMESTAMPTZ(3) DEFAULT CURRENT_TIMESTAMP NOT NULL
);

-- Every kind's attachment table queues its deleted rows' objects through this one function.
CREATE FUNCTION queue_attachment_deletion() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO file_deletions (object_key) VALUES (OLD.object_key) ON CONFLICT DO NOTHING;
    RETURN OLD;
END;
$$;

CREATE TRIGGER note_attachments_queue_deletion
    AFTER DELETE ON note_attachments
    FOR EACH ROW EXECUTE FUNCTION queue_attachment_deletion();

-- #464: an uploaded photo, keyed by its original's object, and the AVIF and WebP widths the
-- worker made of it. `refused` is the processor's reason when it made none. A deleted row queues
-- its object for deletion; a replaced or removed picture takes its image along.
CREATE TABLE images (
    id UUID PRIMARY KEY,
    object_key VARCHAR(200) NOT NULL,
    processed_at TIMESTAMPTZ(3),
    refused SMALLINT,
    created_at TIMESTAMPTZ(3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT images_object_key_unique UNIQUE (object_key)
);

CREATE TABLE image_variants (
    object_key VARCHAR(200) PRIMARY KEY,
    image_id UUID NOT NULL REFERENCES images (id) ON DELETE CASCADE,
    content_type VARCHAR(20) NOT NULL,
    width INTEGER NOT NULL,
    height INTEGER NOT NULL,
    CONSTRAINT image_variants_size_check CHECK (width > 0 AND height > 0)
);

CREATE INDEX idx_image_variants_image ON image_variants (image_id);

CREATE FUNCTION queue_image_object_deletion() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO file_deletions (object_key) VALUES (OLD.object_key) ON CONFLICT DO NOTHING;
    RETURN NULL;
END;
$$;

CREATE TRIGGER images_queue_deletion
    AFTER DELETE ON images
    FOR EACH ROW EXECUTE FUNCTION queue_image_object_deletion();

CREATE TRIGGER image_variants_queue_deletion
    AFTER DELETE ON image_variants
    FOR EACH ROW EXECUTE FUNCTION queue_image_object_deletion();

CREATE FUNCTION queue_user_picture_deletion() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF OLD.picture_id IS NOT NULL
        AND (TG_OP = 'DELETE' OR NEW.picture_id IS DISTINCT FROM OLD.picture_id) THEN
        INSERT INTO file_deletions (object_key) VALUES ('pictures/' || OLD.picture_id)
        ON CONFLICT DO NOTHING;
        DELETE FROM images WHERE id = OLD.picture_id;
    END IF;
    RETURN NULL;
END;
$$;

CREATE TRIGGER users_queue_picture_deletion
    AFTER UPDATE OF picture_id OR DELETE ON users
    FOR EACH ROW EXECUTE FUNCTION queue_user_picture_deletion();

-- #465: the website's contact links. See migration 2026_12_06_0001_contact_links.sql.
CREATE TABLE contact_links (
    id UUID PRIMARY KEY,
    kind VARCHAR(16) NOT NULL,
    value VARCHAR(2000) NOT NULL,
    label VARCHAR(60),
    position INT4 NOT NULL,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
    version INT4 DEFAULT 1 NOT NULL,
    CONSTRAINT contact_links_kind_check CHECK (
        kind IN ('telegram', 'zalo', 'whatsapp', 'instagram', 'facebook', 'phone', 'email', 'url')
    ),
    CONSTRAINT contact_links_position_check CHECK (position >= 0),
    CONSTRAINT contact_links_position_unique UNIQUE (position) DEFERRABLE INITIALLY DEFERRED,
    CONSTRAINT contact_links_version_check CHECK (version >= 1)
);

-- #466: the catalog. See migration 2026_12_07_0001_catalog.sql.
CREATE TABLE catalog_categories (
    id UUID PRIMARY KEY,
    slug VARCHAR(100) NOT NULL,
    name JSONB NOT NULL,
    position INT4 NOT NULL,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
    version INT4 DEFAULT 1 NOT NULL,
    CONSTRAINT catalog_categories_slug_unique UNIQUE (slug),
    CONSTRAINT catalog_categories_slug_check CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
    CONSTRAINT catalog_categories_name_check CHECK (jsonb_typeof(name) = 'object'),
    CONSTRAINT catalog_categories_position_check CHECK (position >= 0),
    CONSTRAINT catalog_categories_position_unique UNIQUE (position) DEFERRABLE INITIALLY DEFERRED,
    CONSTRAINT catalog_categories_version_check CHECK (version >= 1)
);

CREATE TABLE catalog_items (
    id UUID PRIMARY KEY,
    slug VARCHAR(100) NOT NULL,
    category_id UUID REFERENCES catalog_categories (id),
    name JSONB NOT NULL,
    description JSONB DEFAULT '{}' NOT NULL,
    material JSONB DEFAULT '{}' NOT NULL,
    fit JSONB DEFAULT '{}' NOT NULL,
    care JSONB DEFAULT '{}' NOT NULL,
    price INT8 NOT NULL,
    status VARCHAR(16) DEFAULT 'draft' NOT NULL,
    published_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
    version INT4 DEFAULT 1 NOT NULL,
    CONSTRAINT catalog_items_slug_unique UNIQUE (slug),
    CONSTRAINT catalog_items_slug_check CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
    CONSTRAINT catalog_items_texts_check CHECK (
        jsonb_typeof(name) = 'object' AND jsonb_typeof(description) = 'object'
        AND jsonb_typeof(material) = 'object' AND jsonb_typeof(fit) = 'object'
        AND jsonb_typeof(care) = 'object'
    ),
    CONSTRAINT catalog_items_price_check CHECK (price BETWEEN 0 AND 1000000000000),
    CONSTRAINT catalog_items_status_check CHECK (status IN ('draft', 'published', 'hidden')),
    CONSTRAINT catalog_items_published_check
        CHECK (status = 'draft' OR published_at IS NOT NULL),
    CONSTRAINT catalog_items_category_check
        CHECK (status <> 'published' OR category_id IS NOT NULL),
    CONSTRAINT catalog_items_version_check CHECK (version >= 1)
);

CREATE INDEX idx_catalog_items_category ON catalog_items (category_id);

CREATE TABLE catalog_item_colours (
    id UUID PRIMARY KEY,
    item_id UUID NOT NULL REFERENCES catalog_items (id) ON DELETE CASCADE,
    name JSONB NOT NULL,
    swatch VARCHAR(7) NOT NULL,
    position INT4 NOT NULL,
    CONSTRAINT catalog_item_colours_name_check CHECK (jsonb_typeof(name) = 'object'),
    CONSTRAINT catalog_item_colours_swatch_check CHECK (swatch ~ '^#[0-9a-f]{6}$'),
    CONSTRAINT catalog_item_colours_position_unique
        UNIQUE (item_id, position) DEFERRABLE INITIALLY DEFERRED
);

CREATE TABLE catalog_item_sizes (
    id UUID PRIMARY KEY,
    item_id UUID NOT NULL REFERENCES catalog_items (id) ON DELETE CASCADE,
    label VARCHAR(40) NOT NULL,
    position INT4 NOT NULL,
    -- The size chart (docs/catalog.md): the heights and weights the size fits, both ends kept.
    height_min_cm INT2,
    height_max_cm INT2,
    weight_min_kg INT2,
    weight_max_kg INT2,
    CONSTRAINT catalog_item_sizes_height_check CHECK (
        (height_min_cm IS NULL) = (height_max_cm IS NULL) AND height_min_cm <= height_max_cm
    ),
    CONSTRAINT catalog_item_sizes_weight_check CHECK (
        (weight_min_kg IS NULL) = (weight_max_kg IS NULL) AND weight_min_kg <= weight_max_kg
    ),
    CONSTRAINT catalog_item_sizes_position_unique
        UNIQUE (item_id, position) DEFERRABLE INITIALLY DEFERRED
);

CREATE TABLE catalog_sold_out (
    item_id UUID NOT NULL REFERENCES catalog_items (id) ON DELETE CASCADE,
    colour_id UUID REFERENCES catalog_item_colours (id) ON DELETE CASCADE,
    size_id UUID REFERENCES catalog_item_sizes (id) ON DELETE CASCADE,
    CONSTRAINT catalog_sold_out_unique UNIQUE NULLS NOT DISTINCT (item_id, colour_id, size_id)
);

CREATE TABLE catalog_photos (
    id UUID PRIMARY KEY REFERENCES images (id) ON DELETE CASCADE,
    item_id UUID NOT NULL REFERENCES catalog_items (id) ON DELETE CASCADE,
    colour_id UUID REFERENCES catalog_item_colours (id) ON DELETE SET NULL,
    alt JSONB DEFAULT '{}' NOT NULL,
    position INT4 NOT NULL,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT catalog_photos_alt_check CHECK (jsonb_typeof(alt) = 'object'),
    CONSTRAINT catalog_photos_position_unique
        UNIQUE (item_id, position) DEFERRABLE INITIALLY DEFERRED
);

CREATE INDEX idx_catalog_photos_colour ON catalog_photos (colour_id);

-- A removed photo, and every photo of a deleted item, takes its image along: the image's trigger
-- queues its original and its widths for the worker to delete from the store.
CREATE FUNCTION delete_catalog_photo_image() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    DELETE FROM images WHERE id = OLD.id;
    RETURN NULL;
END;
$$;

CREATE TRIGGER catalog_photos_delete_image
    AFTER DELETE ON catalog_photos
    FOR EACH ROW EXECUTE FUNCTION delete_catalog_photo_image();

-- #483: tracking links. An operator keeps the places they share catalog items in (a Facebook
-- group, a Zalo group, Instagram, friends) as sources; an item's admin page makes one short link
-- per source the first time "Copy link" is pressed. `/s/<code>` on the website sends the visitor
-- through Umami, which counts the click, to the item's page tagged with the source
-- (docs/catalog.md).
--
-- - A source's `slug` is the `utm_source` of its links. `position` orders the sources, 0 first;
--   the constraint is checked at commit, since a reorder moves every position in one statement.
-- - A link is unique per item and source, so a second press, or two at once, finds the first.
--   `code` is the short address part, random and public. `umami_link_id` is set once Umami holds
--   the link; until then the link sends visitors straight to the item.
-- - Deleting an item or a source deletes its links: their addresses then answer 404.
-- - The public demo's nightly wipe empties these tables and its seed writes sample sources
--   (docs/demo.md).
CREATE TABLE catalog_link_sources (
    id UUID PRIMARY KEY,
    slug VARCHAR(100) NOT NULL,
    name VARCHAR(60) NOT NULL,
    position INT4 NOT NULL,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
    version INT4 DEFAULT 1 NOT NULL,
    -- #484: how a written post for this source sounds; '' for no note.
    tone TEXT DEFAULT '' NOT NULL,
    CONSTRAINT catalog_link_sources_tone_check CHECK (char_length(tone) <= 1000),
    CONSTRAINT catalog_link_sources_slug_unique UNIQUE (slug),
    CONSTRAINT catalog_link_sources_slug_check CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
    CONSTRAINT catalog_link_sources_position_check CHECK (position >= 0),
    CONSTRAINT catalog_link_sources_position_unique UNIQUE (position) DEFERRABLE INITIALLY DEFERRED,
    CONSTRAINT catalog_link_sources_version_check CHECK (version >= 1)
);

CREATE TABLE catalog_tracking_links (
    id UUID PRIMARY KEY,
    item_id UUID NOT NULL REFERENCES catalog_items (id) ON DELETE CASCADE,
    source_id UUID NOT NULL REFERENCES catalog_link_sources (id) ON DELETE CASCADE,
    code VARCHAR(32) NOT NULL,
    umami_link_id UUID,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT catalog_tracking_links_item_source_unique UNIQUE (item_id, source_id),
    CONSTRAINT catalog_tracking_links_code_unique UNIQUE (code),
    CONSTRAINT catalog_tracking_links_code_check CHECK (code ~ '^[A-Za-z0-9_-]{8,32}$')
);

CREATE INDEX idx_catalog_tracking_links_source ON catalog_tracking_links (source_id);

-- The rows gone from a group (deleted, or moved to another group), so a device pulling the group's
-- changes after its cursor learns to remove them. Kind and id only, never the content.
CREATE TABLE group_change_tombstones (
    group_id UUID NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    entity_id UUID NOT NULL,
    change_sequence BIGINT NOT NULL,
    created_at TIMESTAMPTZ(3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
    PRIMARY KEY (group_id, kind, entity_id),
    CONSTRAINT group_change_tombstones_kind_check CHECK (length(kind) BETWEEN 1 AND 40),
    CONSTRAINT group_change_tombstones_change_sequence_check CHECK (change_sequence >= 1)
);

CREATE INDEX idx_group_change_tombstones_group_sequence
    ON group_change_tombstones (group_id, change_sequence);
CREATE INDEX idx_group_change_tombstones_created_at ON group_change_tombstones (created_at);

-- See migration 2026_12_15_0002_blog_sharing_channels.sql.
-- The places posts are shared in: a subreddit, a Telegram channel, a newsletter. Every live post
-- in one of `languages` that went live on or after `starts_at` (any, when NULL) lists the channel
-- on its sharing checklist, until the channel is archived. `utm_source` tags the links to the post.
CREATE TABLE blog_channels (
    id UUID PRIMARY KEY,
    name VARCHAR(100) NOT NULL,
    kind VARCHAR(16) NOT NULL,
    address VARCHAR(2000) NOT NULL,
    utm_source VARCHAR(60) NOT NULL,
    add_utm BOOLEAN DEFAULT true NOT NULL,
    languages TEXT[] NOT NULL,
    starts_at TIMESTAMPTZ,
    archived_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
    version INT4 DEFAULT 1 NOT NULL,
    auto_post BOOLEAN DEFAULT false NOT NULL,
    CONSTRAINT blog_channels_utm_source_unique UNIQUE (utm_source),
    CONSTRAINT blog_channels_kind_check CHECK (kind IN (
        'devto', 'telegram', 'mastodon', 'bluesky', 'hashnode', 'linkedin', 'youtube', 'x',
        'reddit', 'hackernews', 'newsletter', 'other'
    )),
    CONSTRAINT blog_channels_name_check CHECK (length(btrim(name)) >= 1),
    CONSTRAINT blog_channels_address_check CHECK (length(btrim(address)) >= 1),
    CONSTRAINT blog_channels_utm_source_check CHECK (utm_source ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
    CONSTRAINT blog_channels_languages_check CHECK (cardinality(languages) BETWEEN 1 AND 20),
    CONSTRAINT blog_channels_version_check CHECK (version >= 1)
);

CREATE UNIQUE INDEX blog_channels_name_unique ON blog_channels (lower(name));

-- What happened to one post on one channel. No row means "to do", the same as a `todo` row.
CREATE TABLE blog_post_shares (
    id UUID PRIMARY KEY,
    post_id UUID NOT NULL REFERENCES blog_posts(id) ON DELETE CASCADE,
    channel_id UUID NOT NULL REFERENCES blog_channels(id) ON DELETE RESTRICT,
    status VARCHAR(16) NOT NULL,
    url VARCHAR(2000),
    shared_at TIMESTAMPTZ,
    skip_reason VARCHAR(200),
    automatic BOOLEAN DEFAULT false NOT NULL,
    error VARCHAR(500),
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
    -- Why the results job's last read failed, and when; both NULL after a good read.
    read_error VARCHAR(500),
    read_failed_at TIMESTAMPTZ,
    post_attempted_at TIMESTAMPTZ,
    CONSTRAINT blog_post_shares_post_channel_unique UNIQUE (post_id, channel_id),
    CONSTRAINT blog_post_shares_status_check
        CHECK (status IN ('todo', 'suggested', 'posted', 'skipped')),
    CONSTRAINT blog_post_shares_url_check CHECK (url IS NULL OR url LIKE 'https://%'),
    CONSTRAINT blog_post_shares_skip_reason_check CHECK (skip_reason IS NULL OR status = 'skipped'),
    CONSTRAINT blog_post_shares_read_error_check
        CHECK ((read_error IS NULL) = (read_failed_at IS NULL))
);

CREATE INDEX idx_blog_post_shares_channel ON blog_post_shares (channel_id);

-- The numbers one shared copy got, as read at `read_at`: by the results job or typed by hand.
-- Counts only; NULL is a number the channel does not show.
CREATE TABLE blog_share_results (
    id UUID PRIMARY KEY,
    share_id UUID NOT NULL REFERENCES blog_post_shares(id) ON DELETE CASCADE,
    read_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
    source VARCHAR(8) NOT NULL,
    views INT4,
    reactions INT4,
    comments INT4,
    score INT4,
    CONSTRAINT blog_share_results_source_check CHECK (source IN ('job', 'hand')),
    CONSTRAINT blog_share_results_counts_check CHECK (
        (views IS NULL OR views >= 0) AND (reactions IS NULL OR reactions >= 0) AND
        (comments IS NULL OR comments >= 0) AND (score IS NULL OR score >= 0)
    ),
    CONSTRAINT blog_share_results_any_check CHECK (num_nonnulls(views, reactions, comments, score) >= 1)
);

CREATE INDEX idx_blog_share_results_share
    ON blog_share_results (share_id, read_at DESC);

-- #696: records brought in from a file (docs/imports.md); see the migration for the columns.
CREATE TABLE imports (
    id UUID PRIMARY KEY,
    group_id UUID NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    user_id INT4 NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind VARCHAR(64) NOT NULL,
    status INT2 NOT NULL,
    file_name VARCHAR(255) NOT NULL,
    file_size INT4 NOT NULL,
    file BYTEA,
    columns JSONB,
    sample JSONB,
    mapping JSONB,
    row_count INT4,
    saved_count INT4,
    error_count INT4,
    failure VARCHAR(500),
    created_at TIMESTAMPTZ(3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
    read_at TIMESTAMPTZ(3),
    failed_at TIMESTAMPTZ(3),
    commit_requested_at TIMESTAMPTZ(3),
    committed_at TIMESTAMPTZ(3),
    undone_at TIMESTAMPTZ(3),
    options JSONB,
    choices JSONB,
    skipped_count INT4,
    keep JSONB,
    input_reason VARCHAR(64),
    input_payload JSONB,
    CONSTRAINT imports_status_check CHECK (status BETWEEN 1 AND 7),
    CONSTRAINT imports_file_size_check CHECK (file_size >= 0),
    CONSTRAINT imports_failure_check CHECK ((failure IS NULL) = (failed_at IS NULL)),
    CONSTRAINT imports_input_check CHECK ((input_reason IS NOT NULL) = (status = 7))
);

-- A person's imports in a group, newest first; the cleanup's scan by age.
CREATE INDEX idx_imports_group_user_created ON imports (group_id, user_id, created_at DESC);
CREATE INDEX idx_imports_created ON imports (created_at) WHERE committed_at IS NULL;
CREATE INDEX idx_imports_user ON imports (user_id);

-- The records one saved import made, so undo removes that batch and nothing else. A join table
-- rather than a column on each aggregate: a kind adds no column to its own table, and the
-- records keep no trace of the import once its row is gone.
CREATE TABLE import_records (
    import_id UUID NOT NULL REFERENCES imports(id) ON DELETE CASCADE,
    record_id UUID NOT NULL,
    PRIMARY KEY (import_id, record_id)
);

-- spy4x/ringmaster#49: the old engine's state, mirrored one way from its SQLite file
-- (docs/engine-mirror.md). Every table is prefixed `engine_` and keeps the old table's keys,
-- columns and constraints; only the types change (ISO text to TIMESTAMPTZ, JSON text to JSONB,
-- 0/1 to BOOLEAN, the run's dollar budget to whole micro-dollars). `events` and `load_holds` have
-- no key in SQLite, so their rows are keyed by the SQLite rowid (`source_rowid`).
--
-- No foreign keys between these tables: the mirror deletes and upserts one table after another,
-- and the old file does not enforce its own references (`events.run_id`), so a key here could
-- refuse a row the source holds.

CREATE TABLE engine_runs (
    id UUID PRIMARY KEY,
    name TEXT NOT NULL,
    mode INT4 NOT NULL,
    model TEXT NOT NULL,
    effort TEXT NOT NULL,
    cwd TEXT NOT NULL,
    parent UUID,
    issue TEXT,
    deadline_sec INT4 NOT NULL,
    -- The old `budget_usd REAL`, in millionths of a dollar.
    budget_micros INT8 NOT NULL,
    max_turns INT4 NOT NULL,
    allow JSONB NOT NULL,
    started_at TIMESTAMPTZ(3) NOT NULL,
    ended_at TIMESTAMPTZ(3),
    status TEXT NOT NULL,
    activity TEXT,
    cost_micros INT8,
    turns INT4,
    result JSONB,
    events_offset INT8 NOT NULL DEFAULT 0,
    project TEXT,
    cause TEXT
);

CREATE TABLE engine_events (
    source_rowid INT8 PRIMARY KEY,
    run_id UUID NOT NULL,
    at TIMESTAMPTZ(3) NOT NULL,
    kind TEXT NOT NULL,
    detail TEXT NOT NULL
);

CREATE INDEX engine_events_by_run ON engine_events (run_id, at);

CREATE INDEX engine_events_continued ON engine_events (detail) WHERE kind = 'continued';

CREATE TABLE engine_queue (
    issue TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    source TEXT NOT NULL,
    rank INT4 NOT NULL,
    status TEXT NOT NULL,
    reason TEXT,
    attempts INT4 NOT NULL DEFAULT 0,
    lease_until TIMESTAMPTZ(3),
    run_id UUID,
    planned_at TIMESTAMPTZ(3) NOT NULL,
    updated_at TIMESTAMPTZ(3) NOT NULL,
    handoff TEXT,
    waits_on JSONB,
    exclusive BOOLEAN NOT NULL DEFAULT FALSE,
    merges JSONB,
    watches JSONB,
    merge_after BOOLEAN NOT NULL DEFAULT FALSE,
    merge_stopped BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE TABLE engine_projects (
    name TEXT PRIMARY KEY,
    repo TEXT NOT NULL,
    added_at TIMESTAMPTZ(3) NOT NULL,
    position INT4 NOT NULL
);

CREATE TABLE engine_project_limits (
    project TEXT PRIMARY KEY,
    max_leads INT4 NOT NULL CHECK (max_leads >= 0),
    updated_at TIMESTAMPTZ(3) NOT NULL
);

-- `focus_until` stays TEXT: the mirror keeps the old engine's text exactly.
CREATE TABLE engine_project_priorities (
    project TEXT PRIMARY KEY,
    weight INT4 NOT NULL CHECK (weight BETWEEN 0 AND 10),
    focus_until TEXT,
    updated_at TIMESTAMPTZ(3) NOT NULL
);

CREATE TABLE engine_limit_changes (
    id UUID PRIMARY KEY,
    project TEXT NOT NULL,
    old INT4 NOT NULL,
    new INT4 NOT NULL,
    at TIMESTAMPTZ(3) NOT NULL
);

-- `old` and `new` are the daily budget in whole dollars, integers in the old file too.
CREATE TABLE engine_budget_changes (
    id UUID PRIMARY KEY,
    old INT4 NOT NULL,
    new INT4 NOT NULL,
    at TIMESTAMPTZ(3) NOT NULL
);

CREATE TABLE engine_load_holds (
    source_rowid INT8 PRIMARY KEY,
    at TIMESTAMPTZ(3) NOT NULL,
    -- What held the tick: `cpu-pressure`, `ci-pending`, or `load` on rows from before the signals.
    signal TEXT NOT NULL,
    value FLOAT8 NOT NULL,
    -- The limit `value` passed; NULL on `load` rows.
    lim FLOAT8,
    -- The finishing runs the held tick still started, a JSON array of labels; NULL for none.
    let_through JSONB
);

CREATE TABLE engine_waiting (
    project TEXT NOT NULL,
    kind TEXT NOT NULL,
    title TEXT NOT NULL,
    url TEXT NOT NULL,
    reason TEXT NOT NULL,
    author TEXT NOT NULL,
    since TIMESTAMPTZ(3) NOT NULL,
    PRIMARY KEY (project, url)
);

CREATE TABLE engine_waiting_checks (
    repo TEXT PRIMARY KEY,
    checked_at TIMESTAMPTZ(3) NOT NULL,
    error TEXT
);

-- The unique triple is checked at commit, so one mirror run may move a question from one row to
-- another.
CREATE TABLE engine_asks (
    id UUID PRIMARY KEY,
    project TEXT NOT NULL,
    issue TEXT,
    run_id UUID,
    source TEXT NOT NULL,
    kind TEXT NOT NULL,
    question TEXT NOT NULL,
    options JSONB NOT NULL DEFAULT '[]',
    context TEXT NOT NULL DEFAULT '',
    url TEXT,
    created_at TIMESTAMPTZ(3) NOT NULL,
    answer TEXT,
    answered_at TIMESTAMPTZ(3),
    closed_at TIMESTAMPTZ(3),
    commented_at TIMESTAMPTZ(3),
    CONSTRAINT engine_asks_source_kind_question_key UNIQUE (source, kind, question)
        DEFERRABLE INITIALLY DEFERRED
);

CREATE INDEX engine_asks_open ON engine_asks (closed_at, created_at);

CREATE TABLE engine_issue_links (
    from_issue TEXT NOT NULL,
    to_issue TEXT NOT NULL,
    kind TEXT NOT NULL,
    open BOOLEAN,
    seen_at TIMESTAMPTZ(3) NOT NULL,
    title TEXT,
    PRIMARY KEY (from_issue, to_issue, kind)
);

CREATE TABLE engine_lessons (
    id UUID PRIMARY KEY,
    run_id UUID,
    at TIMESTAMPTZ(3) NOT NULL,
    kind TEXT NOT NULL,
    minutes FLOAT8,
    tokens INT8,
    detail TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open',
    closed_reason TEXT
);

CREATE TABLE engine_pushes (
    id UUID PRIMARY KEY,
    at TIMESTAMPTZ(3) NOT NULL,
    kind TEXT NOT NULL,
    title TEXT NOT NULL,
    run_id UUID
);
CREATE INDEX engine_pushes_run_id_at ON engine_pushes (run_id, at);

CREATE TABLE engine_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE engine_red_mains (
    repo TEXT PRIMARY KEY,
    pipeline INT4 NOT NULL,
    issue TEXT,
    alerted BOOLEAN NOT NULL DEFAULT FALSE
);

-- The unique source is checked at commit, so one mirror run may move a source from one row to
-- another.
CREATE TABLE engine_releases (
    id INT4 PRIMARY KEY,
    source TEXT NOT NULL,
    repo TEXT NOT NULL,
    issue TEXT NOT NULL,
    level TEXT NOT NULL,
    recipe JSONB NOT NULL,
    version TEXT,
    stage TEXT NOT NULL,
    pr TEXT,
    head TEXT,
    bump JSONB,
    merge_commit TEXT,
    tag TEXT,
    pipeline TEXT,
    since TIMESTAMPTZ(3),
    after TEXT,
    error TEXT,
    joined_to INT4,
    created_at TIMESTAMPTZ(3) NOT NULL,
    updated_at TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT engine_releases_source_key UNIQUE (source) DEFERRABLE INITIALLY DEFERRED
);

-- spy4x/ringmaster#50: the old engine's transcript tables, mirrored one way from its SQLite file
-- like the engine tables (docs/engine-mirror.md), and the dashboard's views rewritten for Postgres.
-- Ids stay TEXT: a subagent's session is `<transcript session>:<agent id>`, and messages and tool
-- calls carry the API's own ids. `tool_calls.input` stays TEXT holding JSON, byte for byte, because
-- `v_waste` counts repeated calls by their exact input. No foreign keys, as in 0004.

CREATE TABLE engine_sessions (
    id TEXT PRIMARY KEY,
    transcript_session TEXT NOT NULL,
    parent_id TEXT,
    is_subagent BOOLEAN NOT NULL,
    agent_type TEXT,
    description TEXT,
    spawn_tool_use_id TEXT,
    project TEXT NOT NULL,
    cwd TEXT,
    git_branch TEXT,
    entrypoint TEXT,
    title TEXT,
    started_at TIMESTAMPTZ(3),
    ended_at TIMESTAMPTZ(3)
);

CREATE INDEX engine_sessions_by_parent ON engine_sessions (parent_id);

CREATE TABLE engine_messages (
    uuid TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    at TIMESTAMPTZ(3) NOT NULL,
    role TEXT NOT NULL,
    message_id TEXT,
    model TEXT,
    text TEXT
);

CREATE INDEX engine_messages_by_session ON engine_messages (session_id, at);

-- Runs can expire before their first import. A UUID can reappear without a source session.
CREATE TABLE engine_expired_transcripts (
    id TEXT PRIMARY KEY
);

CREATE TABLE engine_expired_messages (
    uuid TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    at TIMESTAMPTZ(3) NOT NULL
);

CREATE INDEX engine_expired_messages_by_session ON engine_expired_messages (session_id, at);

CREATE VIEW engine_message_times AS
SELECT session_id, at FROM engine_messages
UNION ALL
SELECT session_id, at FROM engine_expired_messages;

CREATE TABLE engine_api_calls (
    message_id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    at TIMESTAMPTZ(3) NOT NULL,
    model TEXT NOT NULL,
    input_tokens INT8 NOT NULL,
    output_tokens INT8 NOT NULL,
    cache_read_tokens INT8 NOT NULL,
    cache_write_5m_tokens INT8 NOT NULL,
    cache_write_1h_tokens INT8 NOT NULL,
    cost_micros INT8
);

-- The old file also has `api_calls_by_session (session_id)`, which this one already covers.
CREATE INDEX engine_api_calls_by_session_at ON engine_api_calls (session_id, at);
CREATE INDEX engine_api_calls_at ON engine_api_calls (at);

-- spy4x/issuemill#1265: the calls and micros of each session per 15-minute bin of `at`, which the
-- overview's daily spend reads instead of every call of its 30 days. Every zone's offset is a
-- multiple of 15 minutes, so engine_local_day(bin) is the day of each of its calls. `calls` keeps
-- a bin whose calls are all unpriced; a bin goes when its calls reach 0. The triggers below keep it.
CREATE TABLE engine_api_call_bins (
    session_id TEXT NOT NULL,
    bin TIMESTAMPTZ NOT NULL,
    calls INT8 NOT NULL,
    micros INT8 NOT NULL,
    PRIMARY KEY (session_id, bin)
);

CREATE INDEX engine_api_call_bins_by_bin ON engine_api_call_bins (bin);

-- The 15-minute bin of a call at `at`, the one place that names the width.
CREATE FUNCTION engine_api_call_bin(at TIMESTAMPTZ) RETURNS TIMESTAMPTZ
LANGUAGE sql IMMUTABLE PARALLEL SAFE
RETURN date_bin('15 minutes', at, TIMESTAMPTZ '2000-01-01 00:00Z');

-- Keeps engine_api_call_bins equal to engine_api_calls for every writer, one grouped write per
-- trigger firing. Writers queue on engine_api_call_bins_lock, so no two hold bins at once. See
-- migrations t_2026_12_22_074650_engine_api_call_bins.sql and
-- t_2026_12_23_130219_engine_api_call_bins_lock.sql.
CREATE FUNCTION engine_api_call_bins_keep() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'TRUNCATE' THEN
        DELETE FROM engine_api_call_bins;
        RETURN NULL;
    ELSIF TG_OP = 'INSERT' THEN
        INSERT INTO engine_api_call_bins AS b (session_id, bin, calls, micros)
        SELECT session_id, engine_api_call_bin(at), COUNT(*), SUM(COALESCE(cost_micros, 0))
        FROM new_calls GROUP BY 1, 2 ORDER BY 1, 2
        ON CONFLICT (session_id, bin) DO UPDATE
        SET calls = b.calls + excluded.calls, micros = b.micros + excluded.micros;
        RETURN NULL;
    ELSIF TG_OP = 'UPDATE' THEN
        -- The old rows out and the new ones in; a bin the update leaves as it was is not written.
        INSERT INTO engine_api_call_bins AS b (session_id, bin, calls, micros)
        SELECT session_id, bin, SUM(calls), SUM(micros) FROM (
            SELECT session_id, engine_api_call_bin(at) AS bin, -1 AS calls,
                -COALESCE(cost_micros, 0) AS micros
            FROM old_calls
            UNION ALL
            SELECT session_id, engine_api_call_bin(at), 1, COALESCE(cost_micros, 0)
            FROM new_calls
        ) c
        GROUP BY 1, 2 HAVING SUM(calls) <> 0 OR SUM(micros) <> 0 ORDER BY 1, 2
        ON CONFLICT (session_id, bin) DO UPDATE
        SET calls = b.calls + excluded.calls, micros = b.micros + excluded.micros;
    ELSE
        INSERT INTO engine_api_call_bins AS b (session_id, bin, calls, micros)
        SELECT session_id, engine_api_call_bin(at), -COUNT(*), -SUM(COALESCE(cost_micros, 0))
        FROM old_calls GROUP BY 1, 2 ORDER BY 1, 2
        ON CONFLICT (session_id, bin) DO UPDATE
        SET calls = b.calls + excluded.calls, micros = b.micros + excluded.micros;
    END IF;
    -- Only a bin that lost calls can have none left.
    DELETE FROM engine_api_call_bins b
    USING (SELECT DISTINCT session_id, engine_api_call_bin(at) AS bin FROM old_calls) o
    WHERE b.session_id = o.session_id AND b.bin = o.bin AND b.calls = 0;
    RETURN NULL;
END;
$$;

CREATE TRIGGER engine_api_calls_bins_insert
    AFTER INSERT ON engine_api_calls REFERENCING NEW TABLE AS new_calls
    FOR EACH STATEMENT EXECUTE FUNCTION engine_api_call_bins_keep();

CREATE TRIGGER engine_api_calls_bins_update
    AFTER UPDATE ON engine_api_calls REFERENCING OLD TABLE AS old_calls NEW TABLE AS new_calls
    FOR EACH STATEMENT EXECUTE FUNCTION engine_api_call_bins_keep();

CREATE TRIGGER engine_api_calls_bins_delete
    AFTER DELETE ON engine_api_calls REFERENCING OLD TABLE AS old_calls
    FOR EACH STATEMENT EXECUTE FUNCTION engine_api_call_bins_keep();

CREATE TRIGGER engine_api_calls_bins_truncate
    AFTER TRUNCATE ON engine_api_calls
    FOR EACH STATEMENT EXECUTE FUNCTION engine_api_call_bins_keep();

-- Queues the writers of engine_api_calls on one lock, taken before the statement holds any row.
CREATE FUNCTION engine_api_call_bins_lock() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    PERFORM pg_advisory_xact_lock(
        hashtextextended('engine_api_call_bins:' || TG_TABLE_SCHEMA, 0));
    RETURN NULL;
END;
$$;

CREATE TRIGGER engine_api_calls_bins_lock
    BEFORE INSERT OR UPDATE OR DELETE ON engine_api_calls
    FOR EACH STATEMENT EXECUTE FUNCTION engine_api_call_bins_lock();

-- Recounts the rollup from the calls, holding off writers but not readers.
CREATE FUNCTION engine_api_call_bins_rebuild() RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
    LOCK TABLE engine_api_calls IN SHARE ROW EXCLUSIVE MODE;
    DELETE FROM engine_api_call_bins;
    INSERT INTO engine_api_call_bins (session_id, bin, calls, micros)
    SELECT session_id, engine_api_call_bin(at), COUNT(*), SUM(COALESCE(cost_micros, 0))
    FROM engine_api_calls GROUP BY 1, 2;
END;
$$;

CREATE TABLE engine_tool_calls (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    name TEXT NOT NULL,
    input TEXT NOT NULL,
    started_at TIMESTAMPTZ(3) NOT NULL,
    ended_at TIMESTAMPTZ(3),
    duration_ms INT8,
    is_error BOOLEAN,
    output TEXT,
    resumed_agent_id TEXT
);

CREATE INDEX engine_tool_calls_by_session ON engine_tool_calls (session_id);
CREATE INDEX engine_tool_calls_ci_waits ON engine_tool_calls (started_at)
  WHERE name = 'Bash' AND input ILIKE ANY (ARRAY['%gh pr checks%', '%gh run watch%', '%--watch%', '%woodpecker%']);
CREATE INDEX engine_tool_calls_timed ON engine_tool_calls (started_at)
  INCLUDE (duration_ms, session_id) WHERE duration_ms IS NOT NULL;

CREATE TABLE engine_transcript_files (
    path TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    "offset" INT8 NOT NULL,
    mtime_ms FLOAT8 NOT NULL
);

CREATE TABLE engine_pr_stats (
    url TEXT PRIMARY KEY,
    repo TEXT NOT NULL,
    number INT4 NOT NULL,
    state TEXT,
    merged_at TIMESTAMPTZ(3),
    additions INT4,
    deletions INT4,
    checked_at TIMESTAMPTZ(3) NOT NULL,
    title TEXT,
    merge_commit TEXT,
    main_ci TEXT
);

CREATE TABLE engine_session_prs (
    session_id TEXT NOT NULL,
    url TEXT NOT NULL,
    repo TEXT,
    number INT4,
    at TIMESTAMPTZ(3) NOT NULL,
    PRIMARY KEY (session_id, url)
);

CREATE INDEX engine_session_prs_root_idx ON engine_session_prs (split_part(session_id, ':', 1));

-- The dashboard's views, with the old names and columns, giving the same values as SQLite does on
-- the same rows (`deno task engine:compare` checks it). Where the two engines differ:
--   - SQLite's date(x, 'localtime') uses the machine's zone. `engine_local_day` uses the engine's,
--     ENGINE_TIME_ZONE as the `issuemill.time_zone` setting or else engine_time_zone holds it, so
--     every session gives one day.
--   - SQLite's LIKE ignores ASCII case, so these views use ILIKE.
--   - SQLite sorts NULL first, so a descending order here says NULLS LAST.
--   - julianday() and round() are reproduced bit for bit by `engine_julianday` and `engine_round`.

-- SQLite's julianday(): whole milliseconds since the Julian epoch, divided in double precision.
CREATE FUNCTION engine_julianday(at TIMESTAMPTZ) RETURNS FLOAT8
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
RETURN ((extract(epoch FROM at) * 1000)::INT8 + 210866760000000)::FLOAT8 / 86400000;

-- SQLite's round(): half away from zero, decided on the exact binary value of x, so round(1.65, 1)
-- is 1.6 because 1.65 is stored as 1.649999.... Postgres's own round(numeric) would see 1.65.
CREATE FUNCTION engine_round(x FLOAT8, digits INT4 DEFAULT 0) RETURNS FLOAT8
LANGUAGE plpgsql IMMUTABLE STRICT PARALLEL SAFE AS $$
DECLARE
  bits INT8 := ('x' || encode(float8send(abs(x)), 'hex'))::BIT(64)::INT8;
  biased INT4 := (bits >> 52)::INT4;
  mantissa NUMERIC := (bits & 4503599627370495)
    + CASE WHEN biased > 0 THEN 4503599627370496 ELSE 0 END;
  shift INT4 := 1075 - greatest(biased, 1);
BEGIN
  -- Already whole, or not finite: SQLite returns it as it is.
  IF abs(x) > 4503599627370496 OR biased = 2047 THEN RETURN x; END IF;
  IF digits <= 0 THEN RETURN sign(x) * trunc(abs(x) + 0.5::FLOAT8); END IF;
  IF shift <= 0 THEN RETURN x; END IF;
  -- abs(x) is mantissa / 2^shift exactly: round abs(x) * 10^digits half up, in whole numbers.
  RETURN sign(x) * (div(mantissa * 10::NUMERIC ^ digits * 2 + 2::NUMERIC ^ shift,
    2::NUMERIC ^ (shift + 1)) / 10::NUMERIC ^ digits)::FLOAT8;
END $$;

-- The last completed transcript pass, independent of the mirrored tables.
CREATE TABLE engine_import_completion (
    id BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (id),
    completed_at TIMESTAMPTZ(3) NOT NULL
);

-- ENGINE_TIME_ZONE, which the API stores at its start (`recordTimeZone`); one row at most. Its own
-- table, since the mirror replaces every row of engine_meta with the old engine's.
CREATE TABLE engine_time_zone (
    id BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (id),
    zone TEXT NOT NULL
);

-- engine_time_zone's zone, else UTC. A function of its own, so engine_local_day holds no subquery.
CREATE FUNCTION engine_stored_time_zone() RETURNS TEXT
LANGUAGE sql STABLE PARALLEL SAFE
RETURN COALESCE((SELECT zone FROM engine_time_zone), 'UTC');

-- SQLite's date(at, 'localtime'), in the engine's zone: the `issuemill.time_zone` setting, which
-- the API makes the database's default (`publishTimeZone`), else engine_stored_time_zone(), read
-- only when the setting is unset or empty. Neither STRICT nor a subquery, so Postgres folds it into
-- the query instead of calling it per row; a NULL time still gives NULL.
CREATE FUNCTION engine_local_day(at TIMESTAMPTZ) RETURNS TEXT
LANGUAGE sql STABLE PARALLEL SAFE
RETURN to_char(at AT TIME ZONE COALESCE(NULLIF(current_setting('issuemill.time_zone', true), ''),
  engine_stored_time_zone()), 'YYYY-MM-DD');

-- Replaced after `queue_projects` below by one that reads the new engine's `runs` too.
CREATE VIEW v_session_kind AS
SELECT s.id, COALESCE(s.parent_id, r.parent::TEXT) AS parent_id, r.id AS run_id,
  CASE WHEN s.is_subagent THEN 'subagent' WHEN r.id IS NOT NULL THEN 'headless'
    ELSE 'interactive' END AS kind
FROM engine_sessions s LEFT JOIN engine_runs r ON r.id::TEXT = s.id;

CREATE VIEW v_sessions AS
WITH
calls AS (
  SELECT session_id, SUM(input_tokens) AS input_tokens, SUM(output_tokens) AS output_tokens,
    SUM(cache_read_tokens) AS cache_read_tokens,
    SUM(cache_write_5m_tokens + cache_write_1h_tokens) AS cache_write_tokens,
    SUM(cost_micros) AS cost_micros, SUM((cost_micros IS NULL)::INT4) AS unpriced_calls,
    string_agg(DISTINCT model, ',' ORDER BY model) AS models
  FROM engine_api_calls GROUP BY session_id),
top_model AS (
  SELECT session_id, model,
    ROW_NUMBER() OVER (PARTITION BY session_id ORDER BY COUNT(*) DESC, model COLLATE "C") AS n
  FROM engine_api_calls GROUP BY session_id, model),
tools AS (
  SELECT session_id, COUNT(*) AS tool_calls, SUM(COALESCE(is_error::INT4, 0)) AS tool_errors,
    engine_round(SUM(CASE WHEN name = 'Bash' AND (input::json ->> 'command') ILIKE ANY (ARRAY[
      '%gh pr checks%', '%gh run watch%', '%--watch%', '%woodpecker%'])
      THEN COALESCE(duration_ms, 0) ELSE 0 END)::FLOAT8 / 1000, 1) AS ci_wait_sec,
    SUM((name = 'Agent' AND ltrim(COALESCE(output, ''), E' \t\n\r')
      ILIKE 'Agent terminated early due to an API error%'
      AND (input::json ->> 'subagent_type') = 'implementer-xhigh')::INT4) AS xhigh_restarts,
    SUM((name = 'Agent' AND ltrim(COALESCE(output, ''), E' \t\n\r')
      ILIKE 'Agent terminated early due to an API error%'
      AND (input::json ->> 'subagent_type') ILIKE 'implementer%'
      AND (input::json ->> 'subagent_type') != 'implementer-xhigh')::INT4) AS implementer_restarts
  FROM engine_tool_calls GROUP BY session_id),
resumed AS (
  SELECT t.session_id,
    SUM((a.agent_type IN ('reviewer', 'design-reviewer'))::INT4) AS reviewer_resumes,
    SUM((a.agent_type ILIKE 'implementer%')::INT4) AS implementer_resumes
  FROM engine_tool_calls t
  JOIN engine_sessions s ON s.id = t.session_id
  JOIN engine_sessions a ON a.id = s.transcript_session || ':' || t.resumed_agent_id
  WHERE t.name = 'SendMessage' AND t.resumed_agent_id IS NOT NULL
  GROUP BY t.session_id),
spawned AS (
  SELECT parent_id AS session_id,
    SUM((agent_type IN ('reviewer', 'design-reviewer'))::INT4) AS reviewer_spawns,
    SUM((agent_type = 'implementer-xhigh')::INT4) AS xhigh_spawns,
    SUM((agent_type ILIKE 'implementer%' AND agent_type != 'implementer-xhigh')::INT4)
      AS implementer_spawns
  FROM engine_sessions WHERE is_subagent GROUP BY parent_id),
prs AS (SELECT session_id, COUNT(DISTINCT url) AS prs FROM engine_session_prs GROUP BY session_id)
SELECT s.id, k.parent_id, k.run_id, k.kind, s.agent_type, s.project, s.cwd, s.started_at,
  s.ended_at,
  engine_round((engine_julianday(s.ended_at) - engine_julianday(s.started_at)) * 86400)
    AS wall_sec,
  m.model, COALESCE(c.input_tokens, 0) AS input_tokens,
  COALESCE(c.output_tokens, 0) AS output_tokens,
  COALESCE(c.cache_read_tokens, 0) AS cache_read_tokens,
  COALESCE(c.cache_write_tokens, 0) AS cache_write_tokens,
  CASE WHEN c.session_id IS NULL THEN 0 ELSE c.cost_micros::FLOAT8 / 1e6 END AS cost_usd,
  COALESCE(t.tool_calls, 0) AS tool_calls, COALESCE(t.tool_errors, 0) AS tool_errors,
  COALESCE(sp.reviewer_spawns, 0) + COALESCE(r.reviewer_resumes, 0) AS review_rounds,
  COALESCE(t.ci_wait_sec, 0) AS ci_wait_sec,
  CASE WHEN k.kind = 'headless'
    THEN GREATEST(COALESCE(sp.xhigh_spawns, 0) - COALESCE(t.xhigh_restarts, 0), 0)
      + GREATEST(COALESCE(sp.implementer_spawns, 0) - 1 - COALESCE(t.implementer_restarts, 0), 0)
    ELSE COALESCE(sp.xhigh_spawns, 0) END + COALESCE(r.implementer_resumes, 0) AS rework,
  COALESCE(t.xhigh_restarts, 0) + COALESCE(t.implementer_restarts, 0) AS restarts,
  COALESCE(p.prs, 0) AS prs,
  s.title, s.description, s.git_branch, s.entrypoint, c.models,
  COALESCE(c.unpriced_calls, 0) AS unpriced_calls
FROM engine_sessions s
JOIN v_session_kind k ON k.id = s.id
LEFT JOIN calls c ON c.session_id = s.id
LEFT JOIN top_model m ON m.session_id = s.id AND m.n = 1
LEFT JOIN tools t ON t.session_id = s.id
LEFT JOIN resumed r ON r.session_id = s.id
LEFT JOIN spawned sp ON sp.session_id = s.id
LEFT JOIN prs p ON p.session_id = s.id;

CREATE VIEW v_session_rollup AS
WITH RECURSIVE
own AS MATERIALIZED (SELECT id, cost_usd, wall_sec FROM v_sessions),
up(id, ancestor) AS (
  SELECT id, id FROM engine_sessions
  UNION
  SELECT up.id, k.parent_id FROM up JOIN v_session_kind k ON k.id = up.ancestor
  WHERE k.parent_id IS NOT NULL),
tree AS (
  SELECT up.ancestor AS id, SUM(o.cost_usd) AS tree_cost_usd, SUM(o.wall_sec) AS tree_wall_sec,
    COUNT(*) - 1 AS descendants
  FROM up JOIN own o ON o.id = up.id GROUP BY up.ancestor)
SELECT o.id, o.cost_usd, o.wall_sec, t.tree_cost_usd, t.tree_wall_sec, t.descendants
FROM own o JOIN tree t ON t.id = o.id;

CREATE VIEW v_daily_spend AS
SELECT engine_local_day(a.at) AS day, k.kind, COUNT(DISTINCT a.session_id) AS sessions,
  SUM(a.cost_micros)::FLOAT8 / 1e6 AS cost_usd
FROM engine_api_calls a JOIN v_session_kind k ON k.id = a.session_id
GROUP BY 1, 2 ORDER BY 1 DESC, 2;

CREATE VIEW v_tool_stats AS
SELECT name AS tool, COUNT(*) AS calls, SUM(COALESCE(is_error::INT4, 0)) AS errors,
  engine_round(SUM(duration_ms)::FLOAT8 / 1000, 1) AS total_sec,
  engine_round(SUM(duration_ms)::FLOAT8 / COUNT(duration_ms) / 1000, 1) AS avg_sec,
  engine_round(MAX(duration_ms)::FLOAT8 / 1000, 1) AS max_sec
FROM engine_tool_calls GROUP BY name ORDER BY total_sec DESC NULLS LAST;

CREATE VIEW v_slow_steps AS
SELECT t.session_id, t.started_at AS at, t.name AS tool, s.project, r.id AS run_id,
  r.issue AS run_issue,
  substr(COALESCE(t.input::json ->> 'description', t.input::json ->> 'command',
    t.input::json ->> 'file_path', t.input::json ->> 'pattern',
    t.input::json ->> 'query', t.input::json ->> 'url'), 1, 120) AS summary,
  engine_round(t.duration_ms::FLOAT8 / 1000, 1) AS sec, COALESCE(t.is_error::INT4, 0) AS is_error
FROM engine_tool_calls t JOIN engine_sessions s ON s.id = t.session_id
LEFT JOIN engine_runs r ON r.id::TEXT = s.transcript_session
WHERE t.duration_ms IS NOT NULL ORDER BY t.duration_ms DESC;

CREATE VIEW v_stalls AS
SELECT g.session_id, g.from_at, g.to_at, g.gap_sec, k.kind FROM (
  SELECT session_id, LAG(at) OVER w AS from_at, at AS to_at,
    engine_round((engine_julianday(at) - engine_julianday(LAG(at) OVER w)) * 86400) AS gap_sec
  FROM engine_message_times WINDOW w AS (PARTITION BY session_id ORDER BY at)) g
JOIN v_session_kind k ON k.id = g.session_id
WHERE g.gap_sec >= 600 ORDER BY g.gap_sec DESC;

CREATE VIEW v_ci_waits AS
WITH waits AS (
  SELECT t.session_id, k.kind, t.started_at AS at,
    COALESCE(t.duration_ms::FLOAT8,
      (engine_julianday(s.ended_at) - engine_julianday(t.started_at)) * 86400000) AS ms,
    (SELECT a.message_id FROM engine_api_calls a
      WHERE a.session_id = t.session_id AND a.at >= t.ended_at
      ORDER BY a.at LIMIT 1) AS next_call
  FROM engine_tool_calls t JOIN engine_sessions s ON s.id = t.session_id
  JOIN v_session_kind k ON k.id = t.session_id
  WHERE t.name = 'Bash' AND (t.input::json ->> 'command') ILIKE ANY (ARRAY[
    '%gh pr checks%', '%gh run watch%', '%--watch%', '%woodpecker%']))
SELECT w.session_id, w.kind, w.at, engine_round(w.ms / 1000, 1) AS sec,
  CASE WHEN w.next_call IS NULL THEN 0 ELSE a.cost_micros::FLOAT8 / 1e6 END AS cost_usd
FROM waits w LEFT JOIN engine_api_calls a ON a.message_id = w.next_call
WHERE w.ms > 0 ORDER BY w.ms DESC;

CREATE VIEW v_waste AS
WITH repeats AS (
  SELECT session_id, COUNT(*) - COUNT(DISTINCT (name, input)) AS repeated_calls
  FROM engine_tool_calls GROUP BY session_id)
SELECT s.id AS session_id, s.cost_usd, COALESCE(x.repeated_calls, 0) AS repeated_calls,
  s.tool_errors AS failed_calls, s.review_rounds, s.rework, s.restarts, s.ci_wait_sec,
  CASE WHEN s.prs > 0 THEN engine_round(s.cost_usd / s.prs, 2) END AS cost_per_pr,
  s.kind, s.started_at
FROM v_sessions s LEFT JOIN repeats x ON x.session_id = s.id
ORDER BY s.cost_usd DESC NULLS LAST;

-- Replaced after `queue_projects` below by one that counts the new engine's PRs too.
CREATE VIEW v_output AS
WITH
calls AS (
  SELECT engine_local_day(a.at) AS day,
    CASE WHEN r.id IS NULL THEN 'interactive' ELSE 'headless' END AS kind,
    a.session_id, a.at, a.message_id, a.cost_micros
  FROM engine_api_calls a
  LEFT JOIN engine_runs r ON r.id::TEXT = split_part(a.session_id, ':', 1)),
spend AS (SELECT day, kind, SUM(cost_micros)::FLOAT8 / 1e6 AS cost_usd FROM calls GROUP BY 1, 2),
starts AS (
  SELECT day, kind, SUM(cost_micros)::FLOAT8 / 1e6 AS start_cost_usd FROM (
    SELECT day, kind, cost_micros,
      ROW_NUMBER() OVER (PARTITION BY session_id ORDER BY at, message_id COLLATE "C") AS n
    FROM calls WHERE strpos(session_id, ':') = 0) first_calls
  WHERE n = 1 GROUP BY 1, 2),
creator AS (
  SELECT url, split_part(session_id, ':', 1) AS root,
    ROW_NUMBER() OVER (PARTITION BY url ORDER BY at, session_id COLLATE "C") AS n
  FROM engine_session_prs),
merged AS (
  SELECT engine_local_day(p.merged_at) AS day,
    CASE WHEN r.id IS NULL THEN 'interactive' ELSE 'headless' END AS kind,
    COUNT(*) AS merged_prs, SUM(p.additions + p.deletions) AS changed_lines
  FROM engine_pr_stats p JOIN creator c ON c.url = p.url AND c.n = 1
  LEFT JOIN engine_runs r ON r.id::TEXT = c.root
  WHERE p.state = 'MERGED' GROUP BY 1, 2),
features AS (
  SELECT engine_local_day(q.updated_at) AS day, 'headless' AS kind, COUNT(*) AS features_done
  FROM engine_queue q
  WHERE q.status = 'done'
    AND NOT EXISTS (
      SELECT 1 FROM engine_issue_links l JOIN engine_queue d ON d.issue = l.from_issue
      WHERE l.to_issue = q.issue AND l.kind = 'blocked_by' AND d.status != 'dropped')
  GROUP BY 1),
parts AS (
  SELECT day, 'headless' AS kind, SUM(step::INT4) AS steps_done,
    SUM((held AND NOT step)::INT4) AS dependencies_done
  FROM (
    SELECT engine_local_day(q.updated_at) AS day,
      EXISTS (SELECT 1 FROM engine_issue_links l
        WHERE l.kind = 'step_of' AND q.issue IN (l.from_issue, l.to_issue)) AS step,
      EXISTS (SELECT 1 FROM engine_issue_links l JOIN engine_queue d ON d.issue = l.from_issue
        WHERE l.to_issue = q.issue AND l.kind = 'blocked_by' AND d.status != 'dropped') AS held
    FROM engine_queue q WHERE q.status = 'done') done_items
  GROUP BY 1),
keys AS (
  SELECT day, kind FROM spend UNION SELECT day, kind FROM merged
  UNION SELECT day, kind FROM features UNION SELECT day, kind FROM parts)
SELECT k.day, k.kind, COALESCE(s.cost_usd, 0) AS cost_usd,
  COALESCE(m.merged_prs, 0) AS merged_prs, COALESCE(m.changed_lines, 0) AS changed_lines,
  CASE WHEN m.merged_prs > 0 THEN engine_round(COALESCE(s.cost_usd, 0) / m.merged_prs, 2)
    END AS cost_per_pr,
  CASE WHEN k.kind = 'headless' THEN COALESCE(f.features_done, 0) END AS features_done,
  COALESCE(st.start_cost_usd, 0) AS start_cost_usd,
  CASE WHEN k.kind = 'headless' THEN COALESCE(p.steps_done, 0) END AS steps_done,
  CASE WHEN k.kind = 'headless' THEN COALESCE(p.dependencies_done, 0) END AS dependencies_done
FROM keys k
LEFT JOIN spend s ON s.day = k.day AND s.kind = k.kind
LEFT JOIN merged m ON m.day = k.day AND m.kind = k.kind
LEFT JOIN features f ON f.day = k.day AND f.kind = k.kind
LEFT JOIN starts st ON st.day = k.day AND st.kind = k.kind
LEFT JOIN parts p ON p.day = k.day AND p.kind = k.kind
WHERE k.day IS NOT NULL
ORDER BY k.day DESC, k.kind;

-- `engine_pr_stats` under today's repository names, one row per repository and PR number, its URL
-- rebuilt from both, the latest check kept when one PR has rows under both names. A
-- `spy4x/ringmaster` row checked before the cutover is the prototype's: the last one was checked on
-- 2026-11-19 09:40 UTC and the first of the renamed repository on 2026-11-28 18:40 UTC. A
-- `spy4x/ringmaster-next` row is always the renamed repository's, even checked after the cutover.
CREATE VIEW v_pr_stats AS
SELECT DISTINCT ON (repo, number) 'https://github.com/' || repo || '/pull/' || number AS url,
  repo, number, state, merged_at, additions, deletions, checked_at, title, merge_commit, main_ci
FROM (
  SELECT CASE
      WHEN repo = 'spy4x/ringmaster-next' THEN 'spy4x/ringmaster'
      WHEN repo = 'spy4x/ringmaster' AND checked_at < '2026-11-28T00:00:00Z'
        THEN 'spy4x/ringmaster-prototype'
      ELSE repo END AS repo,
    number, state, merged_at, additions, deletions, checked_at, title, merge_commit, main_ci
  FROM engine_pr_stats) named
ORDER BY repo, number, checked_at DESC, merged_at DESC NULLS LAST;

CREATE VIEW v_red_main AS
SELECT engine_local_day(merged_at) AS day, repo, COUNT(*) AS red_merges,
  string_agg(url, ',' ORDER BY merged_at, url COLLATE "C") AS prs
FROM v_pr_stats
WHERE state = 'MERGED' AND main_ci IN ('failure', 'error') AND merged_at IS NOT NULL
GROUP BY 1, 2
ORDER BY day DESC, repo;

-- Replaced after `queue_projects` below by one that reads the new engine's tables too.
CREATE VIEW v_goal AS
WITH
done AS (
  SELECT engine_local_day(updated_at) AS day, COUNT(*) AS merged_issues
  FROM engine_queue WHERE status = 'done' GROUP BY 1),
spend AS (
  SELECT engine_local_day(started_at) AS day, SUM(cost_micros)::FLOAT8 / 1e6 AS cost_usd
  FROM engine_runs GROUP BY 1),
rounds AS (
  SELECT engine_local_day(started_at) AS day, SUM(review_rounds) AS rounds, SUM(prs) AS prs
  FROM v_sessions WHERE kind = 'headless' GROUP BY 1),
reverts AS (
  SELECT engine_local_day(merged_at) AS day, COUNT(*) AS reverts
  FROM engine_pr_stats WHERE state = 'MERGED' AND title ILIKE 'revert%' GROUP BY 1),
red AS (SELECT day, SUM(red_merges) AS red_main FROM v_red_main GROUP BY 1),
lead_runs AS (
  SELECT engine_local_day(started_at) AS day,
    CASE WHEN status = 'parked' AND CASE WHEN jsonb_typeof(result->'merge') = 'array'
        THEN jsonb_array_length(result->'merge') ELSE 0 END > 0
      THEN 'handed' ELSE status END AS outcome
  FROM engine_runs WHERE parent IS NULL AND mode = 3),
outcomes AS (
  SELECT day, COUNT(*) FILTER (WHERE outcome = 'done') AS runs_done,
    COUNT(*) FILTER (WHERE outcome = 'handed') AS runs_handed,
    COUNT(*) FILTER (WHERE outcome = 'parked') AS runs_parked,
    COUNT(*) FILTER (WHERE outcome = 'waiting') AS runs_waiting,
    COUNT(*) FILTER (WHERE outcome = 'blocked') AS runs_blocked
  FROM lead_runs GROUP BY 1),
days AS (
  SELECT day FROM done UNION SELECT day FROM spend UNION SELECT day FROM rounds
  UNION SELECT day FROM reverts UNION SELECT day FROM red
  UNION SELECT day FROM outcomes
  UNION SELECT day FROM v_output WHERE kind = 'headless')
SELECT days.day, COALESCE(done.merged_issues, 0) AS merged_issues,
  COALESCE(spend.cost_usd, 0) AS cost_usd,
  CASE WHEN spend.cost_usd > 0
    THEN engine_round(COALESCE(done.merged_issues, 0) / spend.cost_usd, 4)
    END AS issues_per_dollar,
  COALESCE(reverts.reverts, 0) AS reverts,
  CASE WHEN rounds.prs > 0 THEN engine_round(rounds.rounds::FLOAT8 / rounds.prs::FLOAT8, 2)
    END AS reviewer_rounds_per_pr,
  COALESCE(o.merged_prs, 0) AS merged_prs, COALESCE(o.changed_lines, 0) AS changed_lines,
  CASE WHEN o.merged_prs > 0 THEN engine_round(COALESCE(spend.cost_usd, 0) / o.merged_prs, 2)
    END AS cost_per_pr,
  COALESCE(o.features_done, 0) AS features_done, COALESCE(o.start_cost_usd, 0) AS start_cost_usd,
  COALESCE(red.red_main, 0) AS red_main,
  COALESCE(outcomes.runs_done, 0) AS runs_done, COALESCE(outcomes.runs_handed, 0) AS runs_handed,
  COALESCE(outcomes.runs_parked, 0) AS runs_parked,
  COALESCE(outcomes.runs_waiting, 0) AS runs_waiting,
  COALESCE(outcomes.runs_blocked, 0) AS runs_blocked
FROM days
LEFT JOIN done ON done.day = days.day
LEFT JOIN spend ON spend.day = days.day
LEFT JOIN rounds ON rounds.day = days.day
LEFT JOIN reverts ON reverts.day = days.day
LEFT JOIN red ON red.day = days.day
LEFT JOIN outcomes ON outcomes.day = days.day
LEFT JOIN v_output o ON o.day = days.day AND o.kind = 'headless'
WHERE days.day IS NOT NULL
ORDER BY days.day DESC;

-- The new engine's own runs (docs/engine-runs.md), apart from the engine_ mirror tables.
CREATE TABLE runs (
    id UUID PRIMARY KEY,
    name TEXT NOT NULL,
    -- 1 read, 2 write, 3 lead.
    mode INT2 NOT NULL,
    model TEXT NOT NULL,
    effort TEXT NOT NULL,
    cwd TEXT NOT NULL,
    deadline_sec INT4 NOT NULL,
    budget_micros INT8 NOT NULL,
    max_turns INT4 NOT NULL,
    allow TEXT[] NOT NULL DEFAULT '{}',
    started_at TIMESTAMPTZ(3) NOT NULL,
    ended_at TIMESTAMPTZ(3),
    -- 1 running, 2 done, 3 parked, 4 blocked, 5 waiting, 6 failed, 7 timeout, 8 budget,
    -- 9 turns, 10 stopped.
    status INT2 NOT NULL DEFAULT 1,
    -- The run's last words, at most 300 characters.
    activity TEXT,
    cost_micros INT8,
    turns INT4,
    -- The CLI's result event: the run's structured answer plus the event's `subtype`.
    result JSONB,
    -- How far into events.jsonl the engine has read, in bytes.
    events_offset INT8 NOT NULL DEFAULT 0,
    -- The cost so far at API prices, and the last calls it counted (docs/engine-runs.md).
    estimate_micros INT8 NOT NULL DEFAULT 0,
    estimate_recent JSONB NOT NULL DEFAULT '[]',
    -- The issue or pull request it works on, `owner/repo#n`: GitHub numbers both from one sequence.
    issue TEXT,
    -- Why the starter started a follow-up run (docs/engine-report.md); NULL for a fresh one.
    cause TEXT,
    -- A lead run that finishes work: it continues a parked run, or works a queue item that
    -- continues from a handoff or finishes a merge. A record only: nothing decides by it.
    finishing BOOLEAN NOT NULL DEFAULT false,
    -- The Claude account it signed in as (docs/engine-projects.md, "Set the account").
    account TEXT NOT NULL DEFAULT 'personal',
    -- The run whose Claude session this one continues (`claude --resume <it> --fork-session`):
    -- a chat follow-up's (docs/engine-runs.md, "Chat questions"); NULL for a fresh session.
    resume_id UUID REFERENCES runs (id),
    -- The coding agent it started: 1 Claude Code, 2 Codex, 3 Antigravity
    -- (docs/engine-providers.md).
    provider INT2 NOT NULL DEFAULT 1
        CONSTRAINT runs_provider_check CHECK (provider BETWEEN 1 AND 3),
    -- What the stream's reader carries from one batch to the next (docs/engine-runs.md); NULL
    -- before the first read and for Claude Code.
    stream_state JSONB,
    -- An ended run's closing steps still to be carried out (`ClosingStep`, docs/engine-runs.md).
    closing_steps INT2[] NOT NULL DEFAULT '{}',
    -- The machine a run belongs to; NULL is the engine's own host.
    worker_node UUID,
    -- Where the run executes: 1 local systemd unit, 2 cloud session.
    place INT2 NOT NULL DEFAULT 1
        CONSTRAINT runs_place_check CHECK (place IN (1, 2)),
    -- The branch a cloud run pushes to; NULL for local runs.
    cloud_branch TEXT,
    -- The cloud session id or identifier; NULL for local runs.
    cloud_session TEXT,
    CONSTRAINT runs_name_check CHECK (length(name) BETWEEN 1 AND 100),
    CONSTRAINT runs_mode_check CHECK (mode IN (1, 2, 3, 4)),
    CONSTRAINT runs_status_check CHECK (status BETWEEN 1 AND 11),
    CONSTRAINT runs_limits_check CHECK (deadline_sec > 0 AND budget_micros > 0 AND max_turns > 0),
    CONSTRAINT runs_ended_check CHECK ((status = 1) = (ended_at IS NULL)),
    CONSTRAINT runs_cause_check
        CHECK (cause IN ('merge', 'conflict', 'red-ci', 'merge-stopped', 'handoff'))
);

CREATE INDEX runs_running ON runs (started_at) WHERE status = 1;
CREATE INDEX runs_closing_due ON runs (ended_at) WHERE closing_steps <> '{}';
CREATE INDEX runs_by_start ON runs (started_at DESC);
CREATE UNIQUE INDEX runs_one_lead_per_issue ON runs (issue)
    WHERE status = 1 AND mode = 3 AND issue IS NOT NULL;
CREATE INDEX runs_lead_by_issue ON runs (lower(issue), started_at DESC) WHERE mode = 3;
CREATE INDEX runs_by_project
    ON runs (split_part(split_part(issue, '#', 1), '/', 2), started_at DESC)
    WHERE issue IS NOT NULL;

CREATE TABLE run_events (
    id UUID PRIMARY KEY,
    run_id UUID NOT NULL REFERENCES runs (id) ON DELETE CASCADE,
    at TIMESTAMPTZ(3) NOT NULL,
    -- 1 start, 2 error, 3 tool, 4 stop request, 5 stop, 6 end, 7 over the cost alert,
    -- 8 stop now request, 9 handoff nudge, 10 note, 11 deadline wrap-up, 12 message request,
    -- 13 message delivered.
    kind INT2 NOT NULL,
    detail TEXT NOT NULL,
    CONSTRAINT run_events_kind_check CHECK (kind BETWEEN 1 AND 15)
);

CREATE INDEX run_events_by_run ON run_events (run_id, kind, id);

-- The new engine's queue and tick decisions (docs/engine-queue.md), apart from the mirror.
CREATE TABLE queue_items (
    id UUID PRIMARY KEY,
    -- `owner/repo#n`.
    issue TEXT NOT NULL UNIQUE,
    -- The repository's name, `seed` for `spy4x/seed#3`: the project whose lead limit applies.
    project TEXT NOT NULL,
    title TEXT NOT NULL,
    -- What put it in the queue: `p1`, `p1-tooling`, `tooling`, `milestone:<title>`, `backlog` or
    -- `unblock:<owner/repo#n>` (an issue that item waits on, taken first).
    source TEXT NOT NULL,
    -- Lowest first; 0 for an unblock item.
    rank INT4 NOT NULL,
    -- 1 queued, 2 waiting, 3 dropped, 4 claimed, 5 blocked, 6 done.
    status INT2 NOT NULL DEFAULT 1,
    reason TEXT,
    -- What a waiting item or a parked run's queued item waits on: `owner/repo#n` each, and on a
    -- waiting item also `jsr:@scope/name@1.2.3`. Empty in every other status.
    waits_on TEXT[] NOT NULL DEFAULT '{}',
    -- The issue has the `exclusive` label: it runs alone in its project (spy4x/ringmaster#45).
    exclusive BOOLEAN NOT NULL DEFAULT FALSE,
    planned_at TIMESTAMPTZ(3) NOT NULL,
    updated_at TIMESTAMPTZ(3) NOT NULL,
    -- The lead run that holds a claimed item, kept on a waiting or blocked item that run left.
    run_id UUID,
    -- When the claim may end; set only while claimed.
    lease_until TIMESTAMPTZ(3),
    -- What the last run left for the next one.
    handoff TEXT,
    -- Failed runs on this item; the second blocks it.
    attempts INT2 NOT NULL DEFAULT 0,
    -- The pull requests a parked run asks to merge: `pr`, `head`, and optional `after`, `release`.
    merges JSONB,
    -- The `runs.status` of the last run that ended on this item.
    last_run_status INT2,
    -- The Woodpecker pipelines a parked run waits on (spy4x/ringmaster-next#223): a JSON list of
    -- `{ pipeline, after, pendingSince }`, cleared once they settle; NULL for none.
    watches JSONB,
    -- The reason of the item's `skipped` decision in the last pass, or of that pass's stop when it
    -- ended before reaching the item. NULL when the pass did not skip it.
    skip_reason TEXT,
    -- When the block began, which "Needs you" dates the row by (spy4x/issuemill#2272): NULL while
    -- the item is not blocked. Only the trigger below writes it.
    blocked_at TIMESTAMPTZ(3),
    -- The releases this item waits on: a JSON list of `{ source, level, after }`. The merged PR
    -- names the queue_releases row. Each item keeps its requested level (absent on older entries)
    -- and its own step after the release. Read only while
    -- `reason` says the tick cuts its release; NULL once that landing is written.
    releases JSONB,
    -- When the item began to wait on what `waits_on` holds (spy4x/issuemill#2584): NULL while it does
    -- not wait. Only the trigger below writes it.
    waiting_since TIMESTAMPTZ(3),
    CONSTRAINT queue_items_issue_check CHECK (issue ~ '^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+#[0-9]+$'),
    CONSTRAINT queue_items_status_check CHECK (status BETWEEN 1 AND 6),
    CONSTRAINT queue_items_claim_check CHECK (status <> 4 OR (run_id IS NOT NULL AND lease_until IS NOT NULL)),
    CONSTRAINT queue_items_rank_check CHECK (rank >= 0)
);

CREATE INDEX queue_items_by_rank ON queue_items (status, rank, issue);

-- Sets blocked_at for every writer, whatever the statement passed for it. A new block is an item
-- that becomes blocked, or a later write that gives a blocked one another reason. A reason changed
-- at the same updated_at (a refused approval asked again) stays the same block.
CREATE FUNCTION queue_items_blocked_at_keep() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.status <> 5 THEN
        NEW.blocked_at := NULL;
    ELSIF TG_OP = 'INSERT' OR OLD.status <> 5 THEN
        NEW.blocked_at := NEW.updated_at;
    ELSIF NEW.reason IS DISTINCT FROM OLD.reason AND NEW.updated_at <> OLD.updated_at THEN
        NEW.blocked_at := NEW.updated_at;
    ELSE
        NEW.blocked_at := OLD.blocked_at;
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER queue_items_blocked_at
    BEFORE INSERT OR UPDATE ON queue_items
    FOR EACH ROW EXECUTE FUNCTION queue_items_blocked_at_keep();

-- Sets waiting_since for every writer, whatever the statement passed for it. A new wait is an item
-- that starts to wait, or a waiting one that waits on something else.
CREATE FUNCTION queue_items_waiting_since_keep() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.status <> 2 THEN
        NEW.waiting_since := NULL;
    ELSIF TG_OP = 'INSERT' OR OLD.status <> 2 OR NEW.waits_on IS DISTINCT FROM OLD.waits_on THEN
        NEW.waiting_since := NEW.updated_at;
    ELSE
        NEW.waiting_since := OLD.waiting_since;
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER queue_items_waiting_since
    BEFORE INSERT OR UPDATE ON queue_items
    FOR EACH ROW EXECUTE FUNCTION queue_items_waiting_since_keep();

-- One row per merged PR that asked for a release (spy4x/ringmaster-next#273). `source` is that PR
-- (`owner/repo#n`), so recording it twice keeps one row. `issue` is the queue item, `recipe` the
-- repository's `.ringmaster/release.json` as read at the merge, `after` the merge entry's step
-- after it. `version`, `pr`, `head`, `bump`, `merge_commit`, `tag`, `pipeline`, `since`, `error`
-- and `joined_to` (the id of the release that ships this row's change) are filled by the steps
-- that cut the release. `stage` starts `queued`; `done`, `failed` and `resolved` end it.
CREATE TABLE queue_releases (
    id UUID PRIMARY KEY,
    source TEXT NOT NULL UNIQUE,
    repo TEXT NOT NULL,
    issue TEXT NOT NULL,
    level TEXT NOT NULL,
    recipe JSONB NOT NULL,
    version TEXT,
    stage TEXT NOT NULL,
    pr TEXT,
    head TEXT,
    bump JSONB,
    merge_commit TEXT,
    tag TEXT,
    pipeline TEXT,
    since TIMESTAMPTZ(3),
    after TEXT,
    error TEXT,
    joined_to UUID,
    created_at TIMESTAMPTZ(3) NOT NULL,
    updated_at TIMESTAMPTZ(3) NOT NULL,
    -- The retryable stops of its current stage; at three it fails (docs/engine-queue.md, "A
    -- stopped release").
    attempts INTEGER NOT NULL DEFAULT 0,
    -- When the tag's lost push webhook was last asked for again (docs/queue-checks.md, "A release
    -- tag with no build").
    resend_tried_at TIMESTAMPTZ(3)
);

-- One row per decision of a tick: what it would start, skipped, found waiting or dropped, or why
-- it stopped. A live project's skipped item is no row, except a planning refusal; kept 30 days.
CREATE TABLE tick_decisions (
    id UUID PRIMARY KEY,
    -- Every row of one tick shares it.
    tick_id UUID NOT NULL,
    at TIMESTAMPTZ(3) NOT NULL,
    -- NULL for a stop that holds every project.
    project TEXT,
    issue TEXT,
    -- 1 would_start, 2 skipped, 3 waiting, 4 dropped, 5 stopped, 6 would_continue, 7 would_plan,
    -- 8 would_hold_merge, 9 would_file_fix, 10 would_alert, 11 would_release,
    -- 12 would_hold_release, 13 would_release_step, 14 start, 15 continue, 16 plan.
    kind INT2 NOT NULL,
    reason TEXT NOT NULL,
    rank INT4,
    -- The issues a `waiting` decision waits on.
    waits_on TEXT[] NOT NULL DEFAULT '{}',
    CONSTRAINT tick_decisions_kind_check CHECK (kind BETWEEN 1 AND 16)
);

CREATE INDEX tick_decisions_by_tick ON tick_decisions (tick_id, id);
CREATE INDEX tick_decisions_by_at ON tick_decisions (at DESC);
-- The planning refusal lookup (`unrecordedRefusals`, store.ts) reads only these rows.
CREATE INDEX tick_decisions_refusals ON tick_decisions (reason, project)
    WHERE kind = 2 AND issue IS NULL;

-- Per project: whether its tick only records what it would start. A project without a row is in
-- shadow mode. Off starts nothing either until the handover (spy4x/ringmaster#60).
CREATE TABLE queue_projects (
    project TEXT PRIMARY KEY,
    shadow BOOLEAN NOT NULL DEFAULT TRUE,
    updated_at TIMESTAMPTZ(3) NOT NULL,
    -- When the tick carried the project's old queue holds into `queue_items`; NULL before.
    holds_carried_at TIMESTAMPTZ(3),
    -- The checks a PR's head must have green by name before merge on green merges it.
    required_checks TEXT[] NOT NULL DEFAULT '{}',
    -- Whether a head with no checks at all may merge: the project has no CI.
    merge_without_ci BOOLEAN NOT NULL DEFAULT FALSE,
    -- Whether merge on green merges the project's green PRs at all; off on a new project.
    merge_on_green BOOLEAN NOT NULL DEFAULT FALSE,
    -- The repository's GitHub id, which a rename keeps; NULL until the tick reads it.
    repo_id BIGINT,
    -- Merge every ready PR while the last completed main build is green.
    merge_all BOOLEAN NOT NULL DEFAULT FALSE,
    -- Workers may open PRs but only a person can merge them.
    manual_only BOOLEAN NOT NULL DEFAULT FALSE,
    -- The repository's current `owner/name` as GitHub last answered it for `repo_id`; NULL until read.
    repo_name TEXT,
    -- Restart a failed main push build once on a known passing fault before filing a fix.
    restart_main BOOLEAN NOT NULL DEFAULT FALSE,
    -- The checks that stay red until a named person approves a PR's head.
    approval_checks TEXT[] NOT NULL DEFAULT '{}',
    -- The deno task name for local trunk-based landings; NULL when disabled.
    trunk_check TEXT,
    -- Whether leads in this project may run in cloud sessions.
    cloud_enabled BOOLEAN NOT NULL DEFAULT FALSE,
    -- Whether leads reserve files they plan to change and see overlapping reservations.
    reserve_files BOOLEAN NOT NULL DEFAULT FALSE
);

-- Files running leads reserved before editing (and later landed unreserved rows).
CREATE TABLE file_reservations (
    id UUID PRIMARY KEY,
    run_id UUID NOT NULL,
    project TEXT NOT NULL,
    branch TEXT NOT NULL,
    path TEXT NOT NULL,
    reserved_at TIMESTAMPTZ(3),
    expires_at TIMESTAMPTZ(3),
    warned_of UUID,
    landed_commit TEXT,
    first_changed_at TIMESTAMPTZ(3),
    conflicted BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE UNIQUE INDEX file_reservations_open ON file_reservations (run_id, path)
    WHERE landed_commit IS NULL;

CREATE INDEX file_reservations_project_path ON file_reservations (project, path)
    WHERE landed_commit IS NULL;

-- The mirror views that read the new engine's tables too (migrations
-- 2026_12_16_0048_goal_own_tables.sql and t_2026_11_28_012156_goal_new_engine_prs.sql), here
-- because they need `runs`, `queue_items` and `queue_projects`.

-- A completed run's reporting facts, without its name, activity, result or transcript.
CREATE TABLE retained_runs (
    id UUID PRIMARY KEY,
    issue TEXT,
    cwd TEXT NOT NULL,
    account TEXT NOT NULL,
    mode INT2 NOT NULL,
    status INT2 NOT NULL,
    provider INT2 NOT NULL,
    started_at TIMESTAMPTZ(3) NOT NULL,
    ended_at TIMESTAMPTZ(3) NOT NULL,
    cost_micros INT8,
    estimate_micros INT8 NOT NULL,
    cause TEXT,
    is_chat BOOLEAN NOT NULL,
    has_merge BOOLEAN NOT NULL
);

CREATE TABLE retained_run_prs (
    run_id UUID NOT NULL REFERENCES retained_runs (id) ON DELETE CASCADE,
    repo TEXT NOT NULL,
    number INT4 NOT NULL,
    PRIMARY KEY (run_id, repo, number)
);

-- Live data wins during the handover. A parked run with any nonempty merge array was handed
-- off even when the array names no valid PR.
CREATE VIEW v_run_reports AS
SELECT id, issue, cwd, account, mode, status, provider, started_at, ended_at, cost_micros,
  estimate_micros, cause, name = 'chat' AS is_chat,
  CASE WHEN jsonb_typeof(result->'merge') = 'array'
    THEN jsonb_array_length(result->'merge') > 0 ELSE false END AS has_merge
FROM runs
UNION ALL
SELECT h.* FROM retained_runs h WHERE NOT EXISTS (SELECT 1 FROM runs r WHERE r.id = h.id);

-- A session is a headless run of either engine: the mirror's `engine_runs` or the new engine's
-- `runs`, which has no parent column.
CREATE OR REPLACE VIEW v_session_kind AS
SELECT s.id, COALESCE(s.parent_id, r.parent::TEXT) AS parent_id, COALESCE(o.id, r.id) AS run_id,
  CASE WHEN s.is_subagent THEN 'subagent' WHEN COALESCE(o.id, r.id) IS NOT NULL THEN 'headless'
    ELSE 'interactive' END AS kind
FROM engine_sessions s LEFT JOIN engine_runs r ON r.id::TEXT = s.id
LEFT JOIN v_run_reports o ON o.id::TEXT = s.id;

-- One row per new-engine run and pull request it names, in `result.prs` (strings) or
-- `result.merge` (objects with `pr`), whatever the run's status, so Limits counts the merged PRs
-- of parked runs too (spy4x/issuemill#2382). Only `https://github.com/owner/repo/pull/n` and
-- `owner/repo#n` count. The text is a run's, so it is untrusted: at most 250 characters, so a
-- repository fits an index key, and a number of at most 9 digits, so it fits INT4.
CREATE OR REPLACE VIEW v_run_prs AS
SELECT run_id, account, ended_at, COALESCE(part[1], part[2]) AS repo, part[3]::INT4 AS number
FROM (
  SELECT o.id AS run_id, o.account, o.ended_at, e #>> '{}' AS pr FROM runs o
  CROSS JOIN jsonb_array_elements(CASE WHEN jsonb_typeof(o.result->'prs') = 'array'
    THEN o.result->'prs' ELSE '[]' END) e
  WHERE jsonb_typeof(e) = 'string'
  UNION ALL
  SELECT o.id, o.account, o.ended_at, m->>'pr' FROM runs o
  CROSS JOIN jsonb_array_elements(CASE WHEN jsonb_typeof(o.result->'merge') = 'array'
    THEN o.result->'merge' ELSE '[]' END) m) named
CROSS JOIN LATERAL regexp_match(trim(pr), '^(?:https://github\.com/([^/#[:space:]]+/[^/#[:space:]]+)/pull/|([^/#[:space:]]+/[^/#[:space:]]+)#)([0-9]{1,9})$', 'i') AS found(part)
WHERE length(pr) <= 250 AND part IS NOT NULL
UNION ALL
SELECT p.run_id, h.account, h.ended_at, p.repo, p.number
FROM retained_run_prs p JOIN retained_runs h ON h.id = p.run_id
WHERE NOT EXISTS (SELECT 1 FROM runs r WHERE r.id = h.id);

-- The caller locks the completed run and deletes it in the same transaction. No expiry job
-- runs here. Repeating the copy, even after the run is gone, adds nothing.
CREATE FUNCTION retain_run_report(target UUID) RETURNS void LANGUAGE SQL AS $$
  INSERT INTO retained_runs
  SELECT * FROM v_run_reports WHERE id = target AND ended_at IS NOT NULL
  ON CONFLICT DO NOTHING;

  INSERT INTO retained_run_prs
  SELECT DISTINCT ON (lower(repo), number) run_id, repo, number FROM v_run_prs
  WHERE run_id = target AND ended_at IS NOT NULL
    AND repo COLLATE "C" ~ '^\w[\w.-]*/[\w.-]+$' AND number > 0
  ORDER BY lower(repo), number, repo COLLATE "C"
  ON CONFLICT DO NOTHING;
$$;

CREATE OR REPLACE VIEW v_own_prs AS
SELECT lower(r.issue) AS issue, 'https://github.com/' || lower(p.repo) || '/pull/' || p.number AS url
FROM v_run_prs p JOIN v_run_reports r ON r.id = p.run_id
UNION
SELECT lower(q.issue), lower(regexp_replace(trim(m->>'pr'), '^([^/#[:space:]]+/[^/#[:space:]]+)#([0-9]+)$',
  'https://github.com/\1/pull/\2'))
FROM queue_items q
CROSS JOIN jsonb_array_elements(CASE WHEN jsonb_typeof(q.merges) = 'array'
  THEN q.merges ELSE '[]' END) m
WHERE m->>'pr' IS NOT NULL;

-- An issue or a run in both engines counts once, as the mirror's. A new-engine issue is merged
-- when a run of its own ended on it (`last_run_status`, NULL on a carried-over row) in a live
-- project and it is done, or dropped as closed after its last run ended done or with a parked
-- run's merges still on it: the run finished or the tick merged, and GitHub closed the issue. It
-- lands on the day the last merged PR the new engine names for it merged, or on the day its row
-- was last updated when it names none. A PR it names matches `v_pr_stats` by repository and
-- number, `spy4x/ringmaster-next` read as `spy4x/ringmaster`. Its own PRs are joined once, not
-- looked up per queue item (spy4x/ringmaster#875).
CREATE VIEW v_goal_merged_issues AS
WITH
own AS (
  SELECT x.issue, max(p.merged_at) AS merged_at
  FROM v_own_prs x JOIN v_pr_stats p
    ON lower(p.url) = regexp_replace(x.url,
      '^https://github\.com/spy4x/ringmaster-next/pull/([0-9]+)$',
      'https://github.com/spy4x/ringmaster/pull/\1')
  WHERE p.state = 'MERGED'
  GROUP BY 1),
own_done AS MATERIALIZED (
  SELECT q.issue, COALESCE(own.merged_at, q.updated_at) AS at
  FROM queue_items q LEFT JOIN own ON own.issue = lower(q.issue)
  WHERE q.last_run_status IS NOT NULL
    AND q.project IN (SELECT project FROM queue_projects WHERE NOT shadow)
    AND (q.status = 6 OR (q.status = 3 AND q.reason = 'closed'
      AND (q.merges IS NOT NULL OR q.last_run_status = 2))))
SELECT d.issue, engine_local_day(d.at) AS day, d.at FROM (
  SELECT q.issue, q.updated_at AS at FROM engine_queue q WHERE q.status = 'done'
    AND NOT EXISTS (SELECT 1 FROM own_done o WHERE lower(o.issue) = lower(q.issue))
  UNION ALL
  SELECT issue, at FROM own_done) d;

CREATE VIEW v_goal_merged AS
SELECT day, COUNT(*) AS merged_issues FROM v_goal_merged_issues GROUP BY 1;

-- The links between issues the new engine made on GitHub, apart from the mirror's
-- engine_issue_links, and the `related` relations a planning run recorded here only. GitHub
-- ignores letter case in a repository's name, so the index does too.
CREATE TABLE issue_links (
    from_issue TEXT NOT NULL,
    to_issue TEXT NOT NULL,
    kind TEXT NOT NULL,
    open BOOLEAN NOT NULL,
    title TEXT,
    at TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT issue_links_kind_check CHECK (kind IN ('blocked_by', 'related'))
);

CREATE UNIQUE INDEX issue_links_one_per_pair ON issue_links (lower(from_issue), lower(to_issue), kind);

-- A run is one of either engine (`engine_runs` or `runs`, a run in both once): a call whose
-- session root is one is headless. A merged PR counts once by its merge commit (without one, its
-- repository in any letter case) and its number, as `readAccountMerged` does, so one stored under
-- a repository's old and new name adds its lines once, and two PRs merged in one commit count
-- twice. It is headless when any of its rows is: a run opened it, or the new engine names it;
-- interactive when only an interactive session opened it. A PR neither opened by a session nor
-- named by the new engine is not counted. Features, steps and dependencies are counted over
-- `v_goal_merged_issues`: an issue is held when an issue of either queue that is not dropped is
-- blocked by it, and a step when a `step_of` link of `engine_issue_links` names it. Issue names
-- are compared in any letter case.
-- The engine prices Codex and Antigravity runs from token use. Ignore calls under those runs,
-- so each run contributes once and only call-level providers contribute to start costs.
CREATE OR REPLACE VIEW v_output AS
WITH
either_runs AS (SELECT id::TEXT AS id FROM engine_runs UNION SELECT id::TEXT FROM v_run_reports),
run_costs AS (
  SELECT id::TEXT AS id, engine_local_day(started_at) AS day,
    COALESCE(cost_micros, estimate_micros) AS cost_micros
  FROM v_run_reports WHERE provider IN (2, 3)),
calls AS (
  SELECT engine_local_day(a.at) AS day,
    CASE WHEN r.id IS NULL THEN 'interactive' ELSE 'headless' END AS kind,
    a.session_id, a.at, a.message_id, a.cost_micros
  FROM engine_api_calls a
  LEFT JOIN either_runs r ON r.id = split_part(a.session_id, ':', 1)
  WHERE NOT EXISTS (SELECT 1 FROM run_costs c WHERE c.id = r.id)),
spend AS (
  SELECT day, kind, SUM(cost_micros)::FLOAT8 / 1e6 AS cost_usd FROM (
    SELECT day, kind, cost_micros FROM calls
    UNION ALL
    SELECT day, 'headless', cost_micros FROM run_costs) costs
  GROUP BY 1, 2),
starts AS (
  SELECT day, kind, SUM(cost_micros)::FLOAT8 / 1e6 AS start_cost_usd FROM (
    SELECT day, kind, cost_micros,
      ROW_NUMBER() OVER (PARTITION BY session_id ORDER BY at, message_id COLLATE "C") AS n
    FROM calls WHERE strpos(session_id, ':') = 0) first_calls
  WHERE n = 1 GROUP BY 1, 2),
creator AS (
  SELECT url, split_part(session_id, ':', 1) AS root,
    ROW_NUMBER() OVER (PARTITION BY url ORDER BY at, session_id COLLATE "C") AS n
  FROM engine_session_prs),
prs AS (
  SELECT min(p.merged_at) AS merged_at, max(p.additions + p.deletions) AS changed_lines,
    bool_or(r.id IS NOT NULL OR x.url IS NOT NULL) AS headless
  FROM engine_pr_stats p LEFT JOIN creator c ON c.url = p.url AND c.n = 1
  LEFT JOIN either_runs r ON r.id = c.root
  LEFT JOIN (SELECT DISTINCT url FROM v_own_prs) x ON x.url = lower(p.url)
  WHERE p.state = 'MERGED' AND (c.url IS NOT NULL OR x.url IS NOT NULL)
  GROUP BY COALESCE(p.merge_commit, lower(p.repo)), p.number),
merged AS (
  SELECT engine_local_day(merged_at) AS day,
    CASE WHEN headless THEN 'headless' ELSE 'interactive' END AS kind,
    COUNT(*) AS merged_prs, SUM(changed_lines) AS changed_lines
  FROM prs GROUP BY 1, 2),
held AS MATERIALIZED (
  SELECT lower(l.to_issue) AS issue
  FROM engine_issue_links l JOIN engine_queue d ON lower(d.issue) = lower(l.from_issue)
  WHERE l.kind = 'blocked_by' AND d.status <> 'dropped'
  UNION
  SELECT lower(l.to_issue)
  FROM issue_links l JOIN queue_items d ON lower(d.issue) = lower(l.from_issue)
  WHERE l.kind = 'blocked_by' AND d.status <> 3),
steps AS MATERIALIZED (
  SELECT lower(from_issue) AS issue FROM engine_issue_links WHERE kind = 'step_of'
  UNION SELECT lower(to_issue) FROM engine_issue_links WHERE kind = 'step_of'),
done AS (
  SELECT m.day, h.issue IS NOT NULL AS held, s.issue IS NOT NULL AS step
  FROM v_goal_merged_issues m
  LEFT JOIN held h ON h.issue = lower(m.issue)
  LEFT JOIN steps s ON s.issue = lower(m.issue)),
parts AS (
  SELECT day, 'headless' AS kind, COUNT(*) FILTER (WHERE NOT held) AS features_done,
    SUM(step::INT4) AS steps_done, SUM((held AND NOT step)::INT4) AS dependencies_done
  FROM done GROUP BY 1),
keys AS (
  SELECT day, kind FROM spend UNION SELECT day, kind FROM merged
  UNION SELECT day, kind FROM parts)
SELECT k.day, k.kind, COALESCE(s.cost_usd, 0) AS cost_usd,
  COALESCE(m.merged_prs, 0) AS merged_prs, COALESCE(m.changed_lines, 0) AS changed_lines,
  CASE WHEN m.merged_prs > 0 THEN engine_round(COALESCE(s.cost_usd, 0) / m.merged_prs, 2)
    END AS cost_per_pr,
  CASE WHEN k.kind = 'headless' THEN COALESCE(p.features_done, 0) END AS features_done,
  COALESCE(st.start_cost_usd, 0) AS start_cost_usd,
  CASE WHEN k.kind = 'headless' THEN COALESCE(p.steps_done, 0) END AS steps_done,
  CASE WHEN k.kind = 'headless' THEN COALESCE(p.dependencies_done, 0) END AS dependencies_done
FROM keys k
LEFT JOIN spend s ON s.day = k.day AND s.kind = k.kind
LEFT JOIN merged m ON m.day = k.day AND m.kind = k.kind
LEFT JOIN starts st ON st.day = k.day AND st.kind = k.kind
LEFT JOIN parts p ON p.day = k.day AND p.kind = k.kind
WHERE k.day IS NOT NULL
ORDER BY k.day DESC, k.kind;

COMMENT ON COLUMN v_output.start_cost_usd IS
  'First call of each top-level session. Codex and Antigravity have no per-call cost and are excluded.';

-- `merged_issues` comes from `v_goal_merged`. A new-engine run costs its `estimate_micros` until
-- its `cost_micros` is known. `red_main` counts red periods per repository of `v_pr_stats`: a
-- settled merge (`success`, `failure` or `error` on main) that is red after a green one, or the
-- first settled merge, starts one on its day; any other `main_ci` is skipped.
CREATE OR REPLACE VIEW v_goal AS
WITH
done AS (SELECT day, merged_issues FROM v_goal_merged),
own_runs AS (
  SELECT o.* FROM v_run_reports o WHERE NOT EXISTS (SELECT 1 FROM engine_runs r WHERE r.id = o.id)),
spend AS (
  SELECT engine_local_day(started_at) AS day, SUM(cost_micros)::FLOAT8 / 1e6 AS cost_usd FROM (
    SELECT started_at, cost_micros FROM engine_runs
    UNION ALL
    SELECT started_at, COALESCE(cost_micros, estimate_micros) FROM own_runs) u
  GROUP BY 1),
rounds AS (
  SELECT engine_local_day(started_at) AS day, SUM(review_rounds) AS rounds, SUM(prs) AS prs
  FROM v_sessions WHERE kind = 'headless' GROUP BY 1),
reverts AS (
  SELECT engine_local_day(merged_at) AS day, COUNT(*) AS reverts
  FROM engine_pr_stats WHERE state = 'MERGED' AND title ILIKE 'revert%' GROUP BY 1),
red AS (
  SELECT engine_local_day(merged_at) AS day, COUNT(*)::NUMERIC AS red_main FROM (
    SELECT merged_at, main_ci,
      LAG(main_ci) OVER (PARTITION BY repo ORDER BY merged_at, url COLLATE "C") AS before
    FROM v_pr_stats
    WHERE state = 'MERGED' AND merged_at IS NOT NULL
      AND main_ci IN ('success', 'failure', 'error')) settled
  WHERE main_ci IN ('failure', 'error') AND (before IS NULL OR before = 'success')
  GROUP BY 1),
lead_runs AS (
  SELECT engine_local_day(started_at) AS day,
    CASE WHEN status = 'parked' AND has_merge
      THEN 'handed' ELSE status END AS outcome
  FROM (
    SELECT started_at, status, CASE WHEN jsonb_typeof(result->'merge') = 'array'
      THEN jsonb_array_length(result->'merge') > 0 ELSE false END AS has_merge
    FROM engine_runs WHERE parent IS NULL AND mode = 3
    UNION ALL
    -- `runs.status` by its code, as `STATUS_NAMES` in libs/server/engine-runs/run.ts names it.
    SELECT started_at, (ARRAY['running', 'done', 'parked', 'blocked', 'waiting', 'failed',
      'timeout', 'budget', 'turns', 'stopped'])[status], has_merge
    FROM own_runs WHERE mode = 3) u),
outcomes AS (
  SELECT day, COUNT(*) FILTER (WHERE outcome = 'done') AS runs_done,
    COUNT(*) FILTER (WHERE outcome = 'handed') AS runs_handed,
    COUNT(*) FILTER (WHERE outcome = 'parked') AS runs_parked,
    COUNT(*) FILTER (WHERE outcome = 'waiting') AS runs_waiting,
    COUNT(*) FILTER (WHERE outcome = 'blocked') AS runs_blocked
  FROM lead_runs GROUP BY 1),
days AS (
  SELECT day FROM done UNION SELECT day FROM spend UNION SELECT day FROM rounds
  UNION SELECT day FROM reverts UNION SELECT day FROM red
  UNION SELECT day FROM outcomes
  UNION SELECT day FROM v_output WHERE kind = 'headless')
SELECT days.day, COALESCE(done.merged_issues, 0) AS merged_issues,
  COALESCE(spend.cost_usd, 0) AS cost_usd,
  CASE WHEN spend.cost_usd > 0
    THEN engine_round(COALESCE(done.merged_issues, 0) / spend.cost_usd, 4)
    END AS issues_per_dollar,
  COALESCE(reverts.reverts, 0) AS reverts,
  CASE WHEN rounds.prs > 0 THEN engine_round(rounds.rounds::FLOAT8 / rounds.prs::FLOAT8, 2)
    END AS reviewer_rounds_per_pr,
  COALESCE(o.merged_prs, 0) AS merged_prs, COALESCE(o.changed_lines, 0) AS changed_lines,
  CASE WHEN o.merged_prs > 0 THEN engine_round(COALESCE(spend.cost_usd, 0) / o.merged_prs, 2)
    END AS cost_per_pr,
  COALESCE(o.features_done, 0) AS features_done, COALESCE(o.start_cost_usd, 0) AS start_cost_usd,
  COALESCE(red.red_main, 0) AS red_main,
  COALESCE(outcomes.runs_done, 0) AS runs_done, COALESCE(outcomes.runs_handed, 0) AS runs_handed,
  COALESCE(outcomes.runs_parked, 0) AS runs_parked,
  COALESCE(outcomes.runs_waiting, 0) AS runs_waiting,
  COALESCE(outcomes.runs_blocked, 0) AS runs_blocked
FROM days
LEFT JOIN done ON done.day = days.day
LEFT JOIN spend ON spend.day = days.day
LEFT JOIN rounds ON rounds.day = days.day
LEFT JOIN reverts ON reverts.day = days.day
LEFT JOIN red ON red.day = days.day
LEFT JOIN outcomes ON outcomes.day = days.day
LEFT JOIN v_output o ON o.day = days.day AND o.kind = 'headless'
WHERE days.day IS NOT NULL
ORDER BY days.day DESC;

-- The last plan of the queue: what it was made from, as the old engine's hashes, and when. The tick
-- plans again only when one of them changed, the queue has no queued item or the plan is 7 days
-- old (libs/server/engine-queue/plan.ts, `replanReason`). One row, or none before the first plan.
CREATE TABLE queue_plan (
    id INT2 PRIMARY KEY DEFAULT 1,
    -- The focus repositories, in order.
    focus_hash TEXT NOT NULL,
    -- Each focus repository's current milestone and its open issues.
    milestone_hash TEXT NOT NULL,
    -- The p1-critical, p1-tooling and p2-high tooling candidates.
    urgent_hash TEXT NOT NULL,
    planned_at TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT queue_plan_one_row CHECK (id = 1)
);

-- The new engine's pushes (docs/engine-pushes.md): one row per push ntfy took.
CREATE TABLE pushes (
    id UUID PRIMARY KEY,
    at TIMESTAMPTZ(3) NOT NULL,
    -- 1 urgent, 2 good, 3 ask, 4 digest, 5 test, 6 notice.
    kind INT2 NOT NULL,
    -- The title sent: `Push held back` when the secret scan held the text back.
    title TEXT NOT NULL,
    -- The run the push is about; NULL for one sent from outside a run.
    run_id UUID REFERENCES runs (id) ON DELETE SET NULL,
    -- Sent to the live topic after the handover; FALSE while it is the test topic.
    live BOOLEAN NOT NULL,
    notice_title_hash TEXT,
    CONSTRAINT pushes_kind_check CHECK (kind BETWEEN 1 AND 6)
);

CREATE INDEX pushes_by_kind ON pushes (kind, at);

-- The new engine's daily digests (docs/engine-report.md): one row per `engine:report --ntfy` run,
-- shadow mode included.
CREATE TABLE digests (
    id UUID PRIMARY KEY,
    -- When it was made: the window's end.
    at TIMESTAMPTZ(3) NOT NULL,
    -- The window's start.
    since TIMESTAMPTZ(3) NOT NULL,
    -- The whole report as printed, never the push's cut body.
    text TEXT NOT NULL,
    -- The facts the text was made from: the `Digest` object of libs/server/engine-report/digest.ts.
    facts JSONB NOT NULL,
    -- The model's few sentences on top (libs/server/engine-report/summary.ts); NULL for none.
    summary TEXT
);

CREATE INDEX digests_by_at ON digests (at DESC);

-- The new engine's asks (docs/engine-asks.md): everything that waits on the owner, one row per
-- source, kind and question.
CREATE TABLE asks (
    id UUID PRIMARY KEY,
    project TEXT NOT NULL,
    issue TEXT,
    run_id UUID REFERENCES runs (id) ON DELETE SET NULL,
    source TEXT NOT NULL,
    kind TEXT NOT NULL,
    question TEXT NOT NULL,
    options JSONB NOT NULL DEFAULT '[]',
    context TEXT NOT NULL DEFAULT '',
    url TEXT,
    created_at TIMESTAMPTZ(3) NOT NULL,
    answer TEXT,
    answered_at TIMESTAMPTZ(3),
    closed_at TIMESTAMPTZ(3),
    commented_at TIMESTAMPTZ(3),
    -- When a decision's push is next tried; NULL means no push is owed.
    push_due_at TIMESTAMPTZ(3),
    CONSTRAINT asks_source_kind_question_key UNIQUE (source, kind, question)
);

CREATE INDEX asks_open ON asks (closed_at, created_at);

-- Host-only dispositions of exact inbox requests (docs/engine-asks.md). Never owner answers.
CREATE TABLE waiting_triage (
    project TEXT NOT NULL,
    row_key TEXT NOT NULL,
    request JSONB NOT NULL,
    disposition TEXT NOT NULL CHECK (disposition IN ('agent', 'repeated', 'deferred', 'completed')),
    while_stopped BOOLEAN NOT NULL DEFAULT FALSE CHECK (NOT while_stopped OR disposition = 'deferred'),
    reason TEXT NOT NULL DEFAULT '',
    -- The URL of the manual issue a repeated request is hidden behind.
    prerequisite TEXT,
    PRIMARY KEY (project, row_key)
);

-- What waits on the owner on GitHub (docs/engine-waiting.md), mirrored into `asks` by the tick.
CREATE TABLE waiting (
    project TEXT NOT NULL,
    kind TEXT NOT NULL,
    title TEXT NOT NULL,
    url TEXT NOT NULL,
    reason TEXT NOT NULL,
    author TEXT NOT NULL,
    since TIMESTAMPTZ(3) NOT NULL,
    PRIMARY KEY (project, url),
    CONSTRAINT waiting_kind_check
        CHECK (kind IN ('manual', 'question', 'gate-failed', 'no-green-check', 'outside'))
);

CREATE TABLE waiting_checks (
    repo TEXT PRIMARY KEY,
    checked_at TIMESTAMPTZ(3) NOT NULL,
    error TEXT
);

-- The new engine's lessons (docs/engine-lessons.md): what a run or the owner learned about the
-- flow, the retro's input.
CREATE TABLE lessons (
    id UUID PRIMARY KEY,
    run_id UUID REFERENCES runs (id) ON DELETE SET NULL,
    at TIMESTAMPTZ(3) NOT NULL,
    kind TEXT NOT NULL,
    minutes FLOAT8,
    tokens INT8,
    detail TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open',
    closed_reason TEXT,
    CONSTRAINT lessons_status_check CHECK (status IN ('open', 'closed'))
);

CREATE INDEX lessons_by_kind ON lessons (kind, status, at);

-- Projects registered here and those imported from the old engine.
CREATE TABLE projects_added (
    name TEXT PRIMARY KEY,
    repo TEXT NOT NULL,
    added_by INT4,
    added_at TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
    position INT4, -- Imported order, NULL for projects added here.
    -- `<owner>/<name>`, for the one owner ENGINE_OWNER names (spy4x/ringmaster#647).
    CONSTRAINT projects_added_repo_check
        CHECK (repo ~ '^[A-Za-z0-9-]+/[^/]+$' AND repo = split_part(repo, '/', 1) || '/' || name)
);

-- The checkouts the mirror saw on the host in its last pass (docs/engine-mirror.md).
CREATE TABLE engine_checkouts (
    name TEXT PRIMARY KEY,
    seen_at TIMESTAMPTZ(3) NOT NULL
);

-- Answers to Now's "Needs you" rows (docs/engine-asks.md), beside the mirrored `engine_asks` and
-- `engine_queue`, which they never reference.
CREATE TABLE ask_answers (
    id UUID PRIMARY KEY,
    ask_id UUID,
    issue TEXT,
    blocked_since TIMESTAMPTZ(3),
    kind TEXT NOT NULL,
    option_index INT4,
    option_label TEXT,
    note TEXT,
    answered_by INT4 NOT NULL,
    answered_at TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
    undone_at TIMESTAMPTZ(3),
    commented_at TIMESTAMPTZ(3),
    applied_at TIMESTAMPTZ(3),
    -- The raw `reason` of the blocked item the owner saw, not the screen's fallback text; NULL for
    -- an ask's answer and for an item that had no reason.
    blocked_reason TEXT,
    pending_decision_issue TEXT,
    CONSTRAINT ask_answers_row_check CHECK (
        (ask_id IS NOT NULL AND issue IS NULL AND blocked_since IS NULL)
        OR (ask_id IS NULL AND issue IS NOT NULL AND blocked_since IS NOT NULL)
    ),
    CONSTRAINT ask_answers_kind_check CHECK (kind IN ('answer', 'done')),
    CONSTRAINT ask_answers_option_check CHECK (
        (option_index IS NULL) = (option_label IS NULL) AND (kind = 'answer' OR option_index IS NULL)
    ),
    CONSTRAINT ask_answers_note_check CHECK (char_length(note) BETWEEN 1 AND 2000)
);

CREATE UNIQUE INDEX ask_answers_live_ask ON ask_answers (ask_id)
    WHERE undone_at IS NULL AND ask_id IS NOT NULL;
CREATE UNIQUE INDEX ask_answers_live_blocked ON ask_answers (issue, blocked_since)
    WHERE undone_at IS NULL AND issue IS NOT NULL;

-- Lead limits (docs/engine-projects.md).
CREATE TABLE project_lead_limits (
    project TEXT PRIMARY KEY,
    max_leads INT4 NOT NULL CHECK (max_leads BETWEEN 0 AND 10),
    updated_by INT4, -- NULL for imported limits.
    updated_at TIMESTAMPTZ(3) NOT NULL DEFAULT now()
);

CREATE VIEW v_lead_limits AS
SELECT project, max_leads FROM project_lead_limits;

-- The new engine's own pause (docs/engine-pause.md): a row means paused until `until`, or with no
-- end when it is NULL. One row at most.
CREATE TABLE engine_pause (
    id BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (id),
    reason TEXT NOT NULL CHECK (reason <> ''),
    updated_at TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
    until TIMESTAMPTZ(3)
);

-- The new engine's own usage readings, in percent (docs/engine-queue.md): one per Claude account,
-- with each window's reset time, NULL when not known.
CREATE TABLE engine_usage (
    session INT4 NOT NULL,
    weekly INT4 NOT NULL,
    read_at TIMESTAMPTZ(3) NOT NULL,
    account TEXT PRIMARY KEY,
    session_resets_at TIMESTAMPTZ(3),
    weekly_resets_at TIMESTAMPTZ(3),
    weekly_read_at TIMESTAMPTZ(3)
);

-- The new engine's own lead ceiling (docs/engine-projects.md): 0 is no ceiling. One row at most;
-- without one there is no ceiling.
CREATE TABLE engine_ceiling (
    id BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (id),
    max_leads INT4 NOT NULL CHECK (max_leads BETWEEN 0 AND 99),
    updated_by INT4,
    updated_at TIMESTAMPTZ(3) NOT NULL DEFAULT now()
);

-- Whether the engine's pushes are on, as the dispatcher saw it on its last poll
-- (docs/engine-pushes.md, "Push state and test pushes"). One row at most. On: the ntfy server's host,
-- never the URL or the token, and the topic. Off: the guard's reason.
CREATE TABLE engine_push_state (
    id BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (id),
    enabled BOOLEAN NOT NULL,
    host TEXT,
    topic TEXT,
    live BOOLEAN NOT NULL,
    reason TEXT,
    recorded_at TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT engine_push_state_shape CHECK (
        (enabled AND host IS NOT NULL AND topic IS NOT NULL AND reason IS NULL)
        OR (NOT enabled AND host IS NULL AND topic IS NULL AND reason IS NOT NULL AND NOT live)
    )
);

-- One row per test push asked for. `done_at` is set when a dispatcher claims it; `sent` and
-- `detail` are what came of it, NULL until recorded. At most one waits.
CREATE TABLE engine_push_tests (
    id UUID PRIMARY KEY,
    requested_at TIMESTAMPTZ(3) NOT NULL,
    requested_by INT4,
    done_at TIMESTAMPTZ(3),
    sent BOOLEAN,
    detail TEXT,
    CONSTRAINT engine_push_tests_detail_check CHECK (char_length(detail) <= 500)
);

CREATE UNIQUE INDEX engine_push_tests_one_pending ON engine_push_tests ((TRUE)) WHERE done_at IS NULL;
CREATE INDEX engine_push_tests_by_time ON engine_push_tests (requested_at);

-- Each project stopped from the API (docs/engine-projects.md, "Stop a project"), with why: a pass
-- with a live project starts no run there. Clearing the stop deletes the row.
CREATE TABLE project_stops (
    project TEXT PRIMARY KEY,
    reason TEXT NOT NULL,
    updated_by INT4 NOT NULL,
    updated_at TIMESTAMPTZ(3) NOT NULL DEFAULT now()
);

-- The projects whose daily review is on (docs/engine-review.md).
CREATE TABLE project_reviews (
    project TEXT PRIMARY KEY,
    updated_by INT4 NOT NULL,
    updated_at TIMESTAMPTZ(3) NOT NULL DEFAULT now()
);

-- The nightly docs job (docs/engine-docs.md): one row for each run it started and for each night it
-- found nothing to check, per project. Its newest finished check says where the next one starts.
CREATE TABLE docs_runs (
    -- The run's id (`runs.id`); a night without a run has an id of its own.
    id UUID PRIMARY KEY,
    project TEXT NOT NULL,
    -- 1 checks merged pull requests, 2 corrects what a review found, 3 reviews.
    kind INT2 NOT NULL CONSTRAINT docs_runs_kind_check CHECK (kind BETWEEN 1 AND 3),
    -- 1 running, 2 done, 3 failed.
    state INT2 NOT NULL CONSTRAINT docs_runs_state_check CHECK (state BETWEEN 1 AND 3),
    -- The commit the run's folder was copied from: `main`, or the head of the open pull request.
    tree TEXT,
    -- Pull requests merged up to this moment are covered once the row is done.
    merged_until TIMESTAMPTZ(3) NOT NULL,
    -- How many merged pull requests were left for the next run.
    rest INT4 NOT NULL DEFAULT 0,
    -- The project's open documentation pull request, when it has one.
    pull INT4,
    -- A review's verdict; NULL for the other kinds and until the review ends.
    passed BOOLEAN,
    -- What was done, or why it failed: the next run reads it.
    detail TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ(3) NOT NULL,
    ended_at TIMESTAMPTZ(3),
    -- Lines checked at the millisecond immediately after merged_until, in pull request number order.
    line_offset INT4 NOT NULL DEFAULT 0 CHECK (line_offset >= 0),
    CONSTRAINT docs_runs_ended_check CHECK ((state = 1) = (ended_at IS NULL))
);

-- At most one unfinished run per project.
CREATE UNIQUE INDEX docs_runs_one_running ON docs_runs (project) WHERE state = 1;
CREATE INDEX docs_runs_by_project ON docs_runs (project, created_at DESC);

-- The group each Claude account belongs to (docs/engine-projects.md, "Groups"); an account with no
-- row belongs to no group and is offered to no project.
CREATE TABLE account_groups (
    account TEXT PRIMARY KEY CHECK (account ~ '^[a-z0-9][a-z0-9-]{0,39}$'),
    group_id UUID NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    updated_by INT4 NOT NULL,
    updated_at TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
    weight SMALLINT NOT NULL DEFAULT 1 CHECK (weight BETWEEN 0 AND 10),
    UNIQUE (account, group_id)
);
CREATE INDEX idx_account_groups_group ON account_groups (group_id);

-- The Claude account and group of each project (docs/engine-projects.md, "Set the account"); a
-- project without a row belongs to no group and runs nothing. The engine places its runs by the
-- group alone; the account, when there is one, is one of its group's.
CREATE TABLE project_accounts (
    project TEXT PRIMARY KEY,
    account TEXT CHECK (account ~ '^[a-z0-9][a-z0-9-]{0,39}$'),
    updated_by INT4 NOT NULL,
    updated_at TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
    group_id UUID NOT NULL,
    CONSTRAINT project_accounts_account_group_fkey FOREIGN KEY (account, group_id)
        REFERENCES account_groups (account, group_id) ON DELETE CASCADE,
    CONSTRAINT project_accounts_group_id_fkey FOREIGN KEY (group_id)
        REFERENCES groups (id) ON DELETE CASCADE
);
CREATE INDEX idx_project_accounts_group ON project_accounts (group_id);

-- Each group's daily limit in whole dollars (docs/engine-budget.md, "A group's daily limit"): its
-- projects start no new run once today's runs of them cost it. A group with no row has 0.
CREATE TABLE group_daily_limits (
    group_id UUID PRIMARY KEY REFERENCES groups(id) ON DELETE CASCADE,
    usd INT4 NOT NULL CHECK (usd >= 0),
    updated_by INT4 NOT NULL,
    updated_at TIMESTAMPTZ(3) NOT NULL DEFAULT now()
);

-- The accounts on offer: the profiles whose token file the dispatcher last found non-empty.
CREATE TABLE engine_accounts (
    account TEXT PRIMARY KEY CHECK (account ~ '^[a-z0-9][a-z0-9-]{0,39}$'),
    seen_at TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
    -- The coding agent its sign-in is for: 1 Claude Code, 2 Codex, 3 Antigravity
    -- (docs/engine-providers.md).
    provider INT2 NOT NULL DEFAULT 1
        CONSTRAINT engine_accounts_provider_check CHECK (provider BETWEEN 1 AND 3),
    -- The name whose quota this account shares, such as the login an alias points at; NULL is
    -- its own.
    quota_primary TEXT CHECK (quota_primary ~ '^[a-z0-9][a-z0-9-]{0,39}$')
);

-- Seven days of weekly quota readings per subscription (the primary's name) and model pool
-- (docs/queue-dispatch.md, "Quota history"). A row is one stretch of equal readings: first seen at
-- first_at, fresh as of last_at.
CREATE TABLE engine_quota_history (
    provider INT2 NOT NULL CHECK (provider BETWEEN 1 AND 3),
    subscription TEXT NOT NULL,
    pool TEXT NOT NULL,
    first_at TIMESTAMPTZ(3) NOT NULL,
    last_at TIMESTAMPTZ(3) NOT NULL,
    percent FLOAT8 NOT NULL CHECK (percent >= 0 AND percent < 'Infinity'::FLOAT8),
    resets_at TIMESTAMPTZ(3),
    source INT2 NOT NULL,
    refill BOOLEAN NOT NULL DEFAULT FALSE,
    tie_order INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (provider, subscription, pool, first_at, tie_order),
    CHECK (last_at >= first_at)
);

-- The command the usage ping runs as a Claude Code account, such as `claude-as personal`; runs do
-- not use it. An account without a row is pinged as plain `claude` with its token.
CREATE TABLE account_commands (
    account TEXT PRIMARY KEY CHECK (account ~ '^[a-z0-9][a-z0-9-]{0,39}$'),
    -- Split on spaces into the program and its arguments, never run by a shell.
    command TEXT NOT NULL CHECK (
        char_length(command) <= 200 AND btrim(command) <> '' AND command !~ '[[:cntrl:]]'
    ),
    updated_by INT4 NOT NULL,
    updated_at TIMESTAMPTZ(3) NOT NULL DEFAULT now()
);

-- The last hold of each account: no run of it starts before `until`. `failures_wait_ms` NULL: a
-- limit refusal's hold; set: a hold after two failed lead runs, of that many milliseconds.
-- `sign_in`: the provider refused the account's sign-in, not its usage limit.
CREATE TABLE engine_account_holds (
    account TEXT PRIMARY KEY CHECK (account ~ '^[a-z0-9][a-z0-9-]{0,39}$'),
    until TIMESTAMPTZ(3) NOT NULL,
    run_id UUID NOT NULL,
    created_at TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
    failures_wait_ms INTEGER CHECK (failures_wait_ms > 0),
    sign_in BOOLEAN NOT NULL DEFAULT false
);

-- The owner's pause of one account (docs/engine-pause.md, "Pause one account"): no run of it starts
-- before `until`, or before it is resumed when `until` is NULL. The engine's own holds never write
-- here.
CREATE TABLE engine_account_pauses (
    account TEXT PRIMARY KEY CHECK (account ~ '^[a-z0-9][a-z0-9-]{0,39}$'),
    reason TEXT NOT NULL CHECK (reason <> ''),
    until TIMESTAMPTZ(3),
    updated_by INT4 NOT NULL,
    updated_at TIMESTAMPTZ(3) NOT NULL DEFAULT now()
);

-- The owner's pause of one group (docs/engine-pause.md, "Pause a group"): no run of its projects or
-- accounts starts before `until`, or before it is resumed when `until` is NULL.
CREATE TABLE engine_group_pauses (
    group_id UUID PRIMARY KEY REFERENCES groups(id) ON DELETE CASCADE,
    reason TEXT NOT NULL CHECK (reason <> ''),
    until TIMESTAMPTZ(3),
    updated_by INT4 NOT NULL,
    updated_at TIMESTAMPTZ(3) NOT NULL DEFAULT now()
);

-- The CPU limit that holds new work (docs/engine-queue.md, "Set the CPU limit"): 0 turns it off.
-- One row at most; without one the default limit holds.
CREATE TABLE engine_load_limits (
    id BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (id),
    pressure INT4 NOT NULL CHECK (pressure BETWEEN 0 AND 100),
    updated_by INT4,
    updated_at TIMESTAMPTZ(3) NOT NULL DEFAULT now()
);

-- One policy for all groups. The engine may record an applied budget before the first edit.
CREATE TABLE engine_workstation_cpu (
    id BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (id),
    selection TEXT NOT NULL DEFAULT 'automatic' CHECK (selection IN ('automatic', 'focus', 'normal', 'away')),
    focus FLOAT8 NOT NULL DEFAULT 100 CHECK (focus > 0 AND focus <= 100),
    normal FLOAT8 NOT NULL DEFAULT 100 CHECK (normal > 0 AND normal <= 100),
    away FLOAT8 NOT NULL DEFAULT 100 CHECK (away > 0 AND away <= 100),
    last_percent FLOAT8 CHECK (last_percent > 0 AND last_percent <= 100),
    updated_by INT4,
    updated_at TIMESTAMPTZ(3) NOT NULL DEFAULT now()
);

-- What the dispatcher's last check of the shared CPU budget found (docs/engine-runs.md, "Shared CPU
-- budget"). One row at most.
CREATE TABLE engine_workstation_cpu_status (
    id BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (id),
    mode TEXT CHECK (mode IN ('focus', 'normal', 'away')),
    reason TEXT NOT NULL CHECK (reason IN
      ('unconfigured', 'manual', 'unlocked', 'locked', 'logged-out', 'unreadable', 'paused')),
    online_cpus INT4 CHECK (online_cpus > 0),
    target_percent FLOAT8 CHECK (target_percent > 0 AND target_percent <= 100),
    actual_cpus FLOAT8 CHECK (actual_cpus >= 0),
    error TEXT,
    checked_at TIMESTAMPTZ(3) NOT NULL
);

-- The new engine's own project priorities (docs/engine-queue.md, "Set the priorities"): each
-- project's place and weight, and the longest wait.
-- The policy row exists once they are set here; without it projects keep their registration order.
CREATE TABLE project_priorities (
    project TEXT PRIMARY KEY,
    position INT4 NOT NULL CHECK (position >= 0),
    weight INT4 NOT NULL CHECK (weight BETWEEN 0 AND 10),
    updated_by INT4,
    updated_at TIMESTAMPTZ(3) NOT NULL DEFAULT now()
);

-- The retro reads current settings without stop reasons, actors or audit details.
CREATE VIEW v_retro_projects WITH (security_barrier) AS
SELECT project, p.project IS NOT NULL AS registered, q.shadow IS FALSE AS live,
    l.max_leads, l.updated_at AS limit_updated_at,
    w.weight, w.updated_at AS weight_updated_at,
    s.project IS NOT NULL AS paused, COALESCE(s.updated_at, r.resumed_at) AS pause_updated_at
FROM (SELECT name AS project FROM projects_added) p
FULL JOIN queue_projects q USING (project)
FULL JOIN project_lead_limits l USING (project)
FULL JOIN project_priorities w USING (project)
FULL JOIN project_stops s USING (project)
LEFT JOIN (
    -- Resuming removes the stop row. Only a recorded resume supplies a time in its absence.
    SELECT details->>'project' AS project, max(created_at) AS resumed_at
    FROM audit_events
    WHERE event_kind = 'project.stop_set' AND details->'new' = 'null'::jsonb
    GROUP BY details->>'project'
) r USING (project);

CREATE TABLE engine_priority_policy (
    id BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (id),
    wait_hours INT4 NOT NULL CHECK (wait_hours BETWEEN 0 AND 48),
    updated_by INT4 NOT NULL,
    updated_at TIMESTAMPTZ(3) NOT NULL DEFAULT now()
);

-- One dispatcher sweep per three hours and one diagnosis per failed run or PR head.
CREATE TABLE recovery_claims (
    key TEXT PRIMARY KEY,
    at TIMESTAMPTZ(3) NOT NULL,
    pending_run_id UUID
);

CREATE INDEX recovery_pending ON recovery_claims (pending_run_id) WHERE pending_run_id IS NOT NULL;

-- The tick's gate sweep (docs/engine-queue.md): when the last sweep started, one row at most, and
-- each PR head it adopted.
CREATE TABLE gate_sweep (
    id BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (id),
    swept_at TIMESTAMPTZ(3) NOT NULL,
    -- The repositories whose own gate search is due (docs/queue-tables.md).
    owed TEXT[] NOT NULL DEFAULT '{}'
);

CREATE TABLE gate_adoptions (
    pr TEXT NOT NULL,
    head TEXT NOT NULL,
    adopted_at TIMESTAMPTZ(3) NOT NULL,
    PRIMARY KEY (pr, head)
);

-- One row per tick pass the load hold held (docs/engine-queue.md). `let_through` is a JSON array of
-- the finishing runs and red-main fixes it let through, NULL for none.
CREATE TABLE tick_load_holds (
    tick_id UUID PRIMARY KEY,
    at TIMESTAMPTZ(3) NOT NULL,
    signal TEXT NOT NULL,
    value FLOAT8 NOT NULL,
    lim FLOAT8 NOT NULL,
    let_through JSONB
);

-- One row per tick pass (docs/engine-queue.md, "One pass"): its start, its duration in
-- milliseconds, its decisions counted by kind (`{"2": 760}`, skipped ones included) and why it
-- stopped or held, NULL when it ran to the end. `ci_pending` is the CI backlog the pass read (NULL
-- when it did not read it or the read failed) and `ci_pending_by_repo` its split by repository,
-- `{"owner/repo": n}` (NULL beside it, or when the queue answer had no pending list; `{}` for an
-- empty one), which can sum to less than the total. The tick deletes rows older than 30 days.
CREATE TABLE tick_passes (
    tick_id UUID PRIMARY KEY,
    started_at TIMESTAMPTZ(3) NOT NULL,
    duration_ms INTEGER NOT NULL,
    counts JSONB NOT NULL,
    stop TEXT,
    ci_pending INTEGER,
    ci_pending_by_repo JSONB,
    skip_counts JSONB,
    idle_reason TEXT,
    merge_waits JSONB
);

-- The red streaks the shadow tick has decided (docs/engine-queue.md). `issue` is the streak's fix
-- issue, `owner/repo#n`, NULL until the mirror shows one. `since` is when the streak began.
CREATE TABLE tick_red_mains (
    repo TEXT PRIMARY KEY,
    pipeline INT4 NOT NULL,
    issue TEXT,
    since TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
    failed JSONB NOT NULL DEFAULT '[]',
    live BOOLEAN NOT NULL DEFAULT FALSE
);

-- What the dispatcher's trouble pushes sent (docs/engine-queue.md, "Trouble pushes"): one key per
-- push, written once it was sent.
CREATE TABLE tick_push_marks (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

-- The release stages the shadow tick has decided (docs/engine-queue.md), one row per release and
-- stage.
CREATE TABLE tick_release_steps (
    release_id INT4 NOT NULL,
    stage TEXT NOT NULL,
    PRIMARY KEY (release_id, stage)
);

-- What the new engine did with a parked lead run of the old engine on a live project. Not
-- `engine_events`: the mirror deletes every row the old engine's file lacks.
CREATE TABLE tick_parked_events (
    id UUID PRIMARY KEY,
    -- The parked run in `engine_runs`, or in `runs` when the new engine started it to continue
    -- another. No foreign key: the mirror rewrites `engine_runs`.
    parked_id UUID NOT NULL,
    -- 1 continued (`detail` is the new run's id), 2 refused (`detail` is why), 3 issue closed
    -- (`detail` is the issue), 4 chain ended (`detail` is why).
    kind INT2 NOT NULL,
    detail TEXT NOT NULL,
    at TIMESTAMPTZ(3) NOT NULL,
    pending_run_id UUID,
    CONSTRAINT tick_parked_events_kind_check CHECK (kind BETWEEN 1 AND 4)
);

CREATE INDEX tick_parked_pending ON tick_parked_events (pending_run_id) WHERE pending_run_id IS NOT NULL;

CREATE UNIQUE INDEX tick_parked_events_one_end ON tick_parked_events (parked_id)
    WHERE kind IN (1, 3);

-- Imported planning orders and inputs can exist independently.
CREATE TABLE initial_planning (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

-- Per focus repository: the candidates the engine's last planning run was given, and when the
-- starter claimed that start. Not `engine_meta`: that belongs to the mirror. `order_refs`: the
-- order that run's answer gave, NULL until one ended with an order.
CREATE TABLE tick_plan_inputs (
    repo TEXT PRIMARY KEY,
    refs TEXT[] NOT NULL,
    at TIMESTAMPTZ(3) NOT NULL,
    order_refs TEXT[]
);

-- What merge on green did about a gate-passed PR: 1 restarted, 2 lead run, 3 restart refused, 4 lead
-- run retaken, 5 conflict lead run, 6 webhook redelivered, 7 checks held it since `at`, 8 merge
-- failed, 9 stuck lead run, 10 pipeline triggered by a body edit, 11 main merged into the PR, once
-- per PR under head ''. One row per act and head; `count` says how often its act was recorded.
CREATE TABLE ci_red_heads (
    pr TEXT NOT NULL,
    head TEXT NOT NULL,
    act INT2 NOT NULL,
    at TIMESTAMPTZ(3) NOT NULL,
    count INT4 NOT NULL DEFAULT 1,
    -- The queue item the act was claimed for, so a red-CI run's action without a queue row closes
    -- once that item's PRs left the open list (docs/engine-waiting.md). Null on older rows.
    item TEXT,
    -- On an act 1 row: when the restarted head's checks were first seen finished, and whether they
    -- were green. Null while the engine has seen no end.
    ended_at TIMESTAMPTZ(3),
    green BOOLEAN,
    -- CI restart progress by repository id/pipeline number or Actions run. Null is spent on act 1.
    restarts JSONB,
    PRIMARY KEY (pr, head, act),
    CONSTRAINT ci_red_heads_act_check CHECK (act BETWEEN 1 AND 16)
);

-- How each restarted head ended, for the retro (docs/engine-lessons.md), without refused restarts.
-- The retro's role reads this view, not the table, so it shows no other column or act.
CREATE VIEW v_restarted_heads WITH (security_barrier) AS
SELECT pr, head, at AS restarted_at, ended_at, green FROM ci_red_heads h
WHERE act = 1 AND NOT EXISTS (
    SELECT 1 FROM ci_red_heads refused
    WHERE refused.pr = h.pr AND refused.head = h.head AND refused.act = 3
);

-- spy4x/issuemill#1806: merge on green's "awaits diagnosis" answers, so a restart of the dispatcher
-- does not judge every red head again (docs/engine-queue.md).
CREATE TABLE red_diagnoses (
    pr TEXT PRIMARY KEY,
    -- The head and its sorted failed check addresses.
    key TEXT NOT NULL,
    at TIMESTAMPTZ(3) NOT NULL
);

-- spy4x/issuemill#2586: what a merge pass knew of each pull request, what merge on green did and what
-- the one decision function answers (docs/engine-queue.md, "One decision per pull request"). Equal
-- passes in a row are one row, `at` to `last_at`. Rows no pass repeated for 21 days are deleted.
CREATE TABLE pull_steps (
    id UUID PRIMARY KEY,
    -- `owner/repo#n`.
    pr TEXT NOT NULL,
    -- The commit its gate passed on.
    head TEXT NOT NULL,
    -- `PullFacts` of next-step.ts: states and counts only.
    facts JSONB NOT NULL,
    -- What `nextStep` answered: `Step`, and for a wait `WaitFor`.
    next_step INT2 NOT NULL,
    next_wait INT2,
    -- What merge on green did, in the same terms; NULL when its line names no known step.
    did_step INT2,
    did_wait INT2,
    at TIMESTAMPTZ(3) NOT NULL,
    last_at TIMESTAMPTZ(3) NOT NULL,
    passes INT4 NOT NULL DEFAULT 1
);

CREATE INDEX pull_steps_newest ON pull_steps (pr, last_at DESC, id DESC);

-- The owner's chat questions (docs/engine-runs.md, "Chat questions"); a read run answers each turn.
CREATE TABLE chats (
    id UUID PRIMARY KEY,
    -- The run asked about; NULL unless the context is 3.
    run_id UUID REFERENCES runs (id),
    user_id INT4 REFERENCES users (id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ(3) NOT NULL,
    -- What the chat knows: 1 none, 2 the asker's recent runs, 3 the run `run_id`.
    context INT2 NOT NULL,
    CONSTRAINT chats_context_check CHECK (context BETWEEN 1 AND 3 AND (context = 3) = (run_id IS NOT NULL))
);

CREATE TABLE chat_turns (
    id UUID PRIMARY KEY,
    chat_id UUID NOT NULL REFERENCES chats (id) ON DELETE CASCADE,
    text TEXT NOT NULL,
    user_id INT4 REFERENCES users (id) ON DELETE SET NULL,
    asked_at TIMESTAMPTZ(3) NOT NULL,
    -- The read run that answers the turn; NULL until one starts.
    run_id UUID REFERENCES runs (id),
    -- The id of the run a retry made the starter start (NULL: the turn's own id).
    retry_id UUID,
    CONSTRAINT chat_turns_text_check CHECK (char_length(text) BETWEEN 1 AND 4000)
);

CREATE INDEX chat_turns_by_chat ON chat_turns (chat_id, asked_at);
CREATE INDEX chat_turns_unanswered ON chat_turns (asked_at) WHERE run_id IS NULL;

-- The image a person attaches to a chat question (docs/engine-runs.md, "Chat questions"); `turn_id`
-- is NULL until a question attaches it, and the worker deletes an unattached one after an hour.
CREATE TABLE chat_images (
    id UUID PRIMARY KEY,
    -- The uploader, the only person who may read or delete the image.
    user_id INT4 NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    turn_id UUID REFERENCES chat_turns (id) ON DELETE CASCADE,
    content_type TEXT NOT NULL,
    width INT4 NOT NULL,
    height INT4 NOT NULL,
    bytes BYTEA NOT NULL,
    created_at TIMESTAMPTZ(3) NOT NULL
);

CREATE INDEX chat_images_unattached ON chat_images (user_id, created_at) WHERE turn_id IS NULL;
CREATE INDEX chat_images_by_turn ON chat_images (turn_id) WHERE turn_id IS NOT NULL;

-- The messages visitors send through the website's contact page (docs/contact.md); deleted after
-- 12 months.
CREATE TABLE contact_messages (
    id UUID PRIMARY KEY,
    name TEXT NOT NULL,
    email TEXT NOT NULL,
    service TEXT NOT NULL,
    message TEXT NOT NULL,
    language TEXT,
    created_at TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
    CONSTRAINT contact_messages_name_check CHECK (char_length(name) BETWEEN 1 AND 100),
    CONSTRAINT contact_messages_email_check CHECK (char_length(email) BETWEEN 3 AND 320),
    CONSTRAINT contact_messages_service_check
        CHECK (service IN ('question', 'setup', 'managed', 'team-workflow')),
    CONSTRAINT contact_messages_message_check CHECK (char_length(message) BETWEEN 10 AND 5000)
);

CREATE INDEX contact_messages_by_age ON contact_messages (created_at);

-- The stretches in which a group stood still, with work queued, room under its daily limit and no
-- lead run started (docs/engine-queue.md, "Standstill pushes"), and each one's causes.
CREATE TABLE engine_standstills (
    id UUID PRIMARY KEY,
    group_id UUID NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    started_at TIMESTAMPTZ(3) NOT NULL,
    ended_at TIMESTAMPTZ(3),
    CONSTRAINT engine_standstills_order CHECK (ended_at IS NULL OR ended_at >= started_at)
);

-- At most one open stretch per group, so two dispatchers at once cannot open two.
CREATE UNIQUE INDEX engine_standstills_one_open ON engine_standstills (group_id)
    WHERE ended_at IS NULL;
CREATE INDEX engine_standstills_by_time ON engine_standstills (started_at);

-- Each cause of a stretch, in the order it began. `key` is the text with its digits normalised, so
-- "2 of 3 lead runs" and "3 of 3 lead runs" are one cause; `pushed_at` is when its push went out.
CREATE TABLE engine_standstill_causes (
    id UUID PRIMARY KEY,
    standstill_id UUID NOT NULL REFERENCES engine_standstills(id) ON DELETE CASCADE,
    key TEXT NOT NULL,
    text TEXT NOT NULL,
    began_at TIMESTAMPTZ(3) NOT NULL,
    pushed_at TIMESTAMPTZ(3),
    CONSTRAINT engine_standstill_causes_text_check CHECK (char_length(text) <= 500)
);

CREATE INDEX engine_standstill_causes_by_stretch ON engine_standstill_causes (standstill_id, began_at);

-- spy4x/issuemill#1726: a run's record that a blocked item's prerequisite or action is done
-- (docs/engine-queue.md, "Recorded evidence"). The tick queues the item again, so the owner is not
-- asked for work a later run finished. No foreign key to the run or the item, like every engine
-- table: the item's row is rewritten by the tick.

CREATE TABLE queue_evidence (
    -- UUID version 7, made by the application.
    id UUID PRIMARY KEY,
    -- The blocked item, spelled as its `queue_items.issue` is.
    issue TEXT NOT NULL,
    -- The run that recorded it.
    run_id UUID NOT NULL,
    -- The item's `reason` when recorded, so a later block with another reason is not released by
    -- it; NULL when the item had none. The item's `updated_at` is no key: the tick moves it.
    reason TEXT,
    -- What the run saw: at most 2000 characters.
    evidence TEXT NOT NULL,
    created_at TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
    -- When the tick queued the item again; NULL while it waits.
    applied_at TIMESTAMPTZ(3),
    CONSTRAINT queue_evidence_evidence_check CHECK (char_length(evidence) BETWEEN 1 AND 2000)
);

-- One live row per block, so recording twice before the tick adds nothing.
CREATE UNIQUE INDEX queue_evidence_live ON queue_evidence (lower(issue), COALESCE(reason, ''))
    WHERE applied_at IS NULL;

-- The history of red mains (docs/engine-queue.md, "A red main of a live project"): one row per
-- streak of a repository. `issue` is the streak's fix issue, `owner/repo#n`, NULL while there is
-- none; `pipeline` is the first red pipeline; `ended_at` is NULL while main is still red.
CREATE TABLE red_main_streaks (
    repo TEXT NOT NULL,
    pipeline INT4 NOT NULL,
    issue TEXT,
    started_at TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
    ended_at TIMESTAMPTZ(3),
    PRIMARY KEY (repo, started_at)
);

-- At most one open streak per repository.
CREATE UNIQUE INDEX red_main_streaks_one_open ON red_main_streaks (repo) WHERE ended_at IS NULL;

-- #1130: a blog post's video and Short, their uploads in progress, and the upload tokens. See
-- migration t_2026_12_27_015701_post_videos.sql.
CREATE TABLE post_videos (
    id UUID PRIMARY KEY,
    post_id UUID NOT NULL REFERENCES blog_posts(id) ON DELETE CASCADE,
    kind INT2 NOT NULL,
    file_key VARCHAR(200) NOT NULL,
    content_type VARCHAR(20) NOT NULL,
    size INT8 NOT NULL,
    status INT2 DEFAULT 1 NOT NULL,
    title VARCHAR(100),
    description VARCHAR(5000),
    chapters JSONB,
    captions_key VARCHAR(200),
    thumbnail_key VARCHAR(200),
    approved_at TIMESTAMPTZ,
    approved_by_id INT4,
    approved_by_name VARCHAR(101),
    cut_version INT4 DEFAULT 1 NOT NULL,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
    publish_at TIMESTAMPTZ,
    -- #1195: what `video:cut` knows about the long video's cut; see migration
    -- t_2026_12_27_033207_post_video_review.sql.
    review JSONB,
    -- #1809: the long video's thumbnail candidates, name to object key; see migration
    -- t_2026_12_27_033217_post_video_thumbnail_candidates.sql.
    thumbnail_candidates JSONB,
    -- #1811: the edit list an operator asked for instead of the long video's cut; see migration
    -- t_2026_12_27_033226_post_video_changes.sql.
    changes_requested JSONB,
    CONSTRAINT post_videos_post_kind_key UNIQUE (post_id, kind),
    CONSTRAINT post_videos_kind_check CHECK (kind IN (1, 2)),
    CONSTRAINT post_videos_status_check CHECK (status IN (1, 2, 3)),
    CONSTRAINT post_videos_content_type_check CHECK (content_type IN ('video/mp4', 'video/webm')),
    CONSTRAINT post_videos_size_check CHECK (size > 0),
    CONSTRAINT post_videos_cut_version_check CHECK (cut_version >= 1),
    CONSTRAINT post_videos_review_check CHECK (review IS NULL OR kind = 1),
    CONSTRAINT post_videos_thumbnail_candidates_check
        CHECK (thumbnail_candidates IS NULL OR kind = 1),
    CONSTRAINT post_videos_changes_requested_check
        CHECK (changes_requested IS NULL OR (kind = 1 AND status = 1)),
    -- A draft has no approval; an approved or published cut has one.
    CONSTRAINT post_videos_approval_check CHECK ((status = 1) = (approved_at IS NULL))
);

-- A deleted row's objects, and an object no column of its row holds any more, are queued for the
-- worker's clean-up in the same transaction (`file_deletions`), so no stored file outlives its row.
-- A chosen thumbnail candidate is held by two columns; see migration
-- t_2026_12_27_033228_post_video_chosen_thumbnail.sql.
CREATE FUNCTION queue_post_video_deletion() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    kept TEXT[] := '{}';
BEGIN
    IF TG_OP = 'UPDATE' THEN
        kept := ARRAY(
            SELECT key FROM unnest(ARRAY[NEW.file_key, NEW.captions_key, NEW.thumbnail_key]) AS key
            WHERE key IS NOT NULL
            UNION ALL
            SELECT value FROM jsonb_each_text(NEW.thumbnail_candidates)
        );
    END IF;
    INSERT INTO file_deletions (object_key)
    SELECT held.key FROM (
        SELECT unnest(ARRAY[OLD.file_key, OLD.captions_key, OLD.thumbnail_key]) AS key
        UNION
        SELECT value FROM jsonb_each_text(OLD.thumbnail_candidates)
    ) AS held
    WHERE held.key IS NOT NULL AND held.key <> ALL (kept)
    ON CONFLICT DO NOTHING;
    -- An AFTER trigger's return value is ignored.
    RETURN NULL;
END;
$$;

CREATE TRIGGER post_videos_queue_deletion
    AFTER DELETE OR UPDATE OF file_key, captions_key, thumbnail_key, thumbnail_candidates
    ON post_videos
    FOR EACH ROW EXECUTE FUNCTION queue_post_video_deletion();

-- The multipart upload in progress for a post's video or Short, at most one per post and kind: a
-- new start replaces it and aborts the old one in the store. Its own table, so `post_videos` holds
-- only finished cuts. The server made `object_key`; `size`, `content_type` and `part_size` are
-- what the start declared and chose, and the finished object is checked against them. `token_id`
-- names the upload token that started it, without a foreign key, so the demo's wipe, which
-- empties `blog_upload_tokens`, keeps this table with the posts (KEPT_TABLES).
CREATE TABLE post_video_uploads (
    post_id UUID NOT NULL REFERENCES blog_posts(id) ON DELETE CASCADE,
    kind INT2 NOT NULL,
    upload_id VARCHAR(1024) NOT NULL,
    object_key VARCHAR(200) NOT NULL,
    content_type VARCHAR(20) NOT NULL,
    size INT8 NOT NULL,
    part_size INT4 NOT NULL,
    token_id UUID NOT NULL,
    started_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
    PRIMARY KEY (post_id, kind),
    CONSTRAINT post_video_uploads_kind_check CHECK (kind IN (1, 2)),
    CONSTRAINT post_video_uploads_content_type_check
        CHECK (content_type IN ('video/mp4', 'video/webm')),
    CONSTRAINT post_video_uploads_size_check CHECK (size > 0),
    CONSTRAINT post_video_uploads_part_size_check CHECK (part_size >= 5242880)
);

-- Upload tokens: an operator lets a script upload a post's video and Short, and nothing else.
-- Like `api_tokens`, only a keyed SHA-256 of the token is kept (`token_hash`); the token itself is
-- shown once. Every token expires. A revoked token keeps its row, so a later request with it is
-- still tied to its maker and audited. The row goes with the operator who made it.
CREATE TABLE blog_upload_tokens (
    id UUID PRIMARY KEY,
    name VARCHAR(60) NOT NULL,
    token_hash CHAR(64) NOT NULL,
    created_by INT4 NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    last_used_at TIMESTAMPTZ,
    revoked_at TIMESTAMPTZ,
    CONSTRAINT blog_upload_tokens_token_hash_key UNIQUE (token_hash),
    CONSTRAINT blog_upload_tokens_name_check CHECK (length(btrim(name)) BETWEEN 1 AND 60),
    CONSTRAINT blog_upload_tokens_token_hash_check CHECK (token_hash ~ '^[0-9a-f]{64}$')
);

-- The cascade from a deleted operator, and a password change revoking that operator's tokens.
CREATE INDEX idx_blog_upload_tokens_created_by ON blog_upload_tokens (created_by, created_at DESC);

-- #1299: operator tokens, an agent's way into the operator area. See migration
-- t_2026_12_27_033203_operator_tokens.sql.
CREATE TABLE operator_tokens (
    id UUID PRIMARY KEY,
    name VARCHAR(60) NOT NULL,
    token_hash CHAR(64) NOT NULL,
    created_by INT4 NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role INT2 NOT NULL,
    access INT2 NOT NULL,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    last_used_at TIMESTAMPTZ,
    revoked_at TIMESTAMPTZ,
    CONSTRAINT operator_tokens_token_hash_key UNIQUE (token_hash),
    CONSTRAINT operator_tokens_name_check CHECK (length(btrim(name)) BETWEEN 1 AND 60),
    CONSTRAINT operator_tokens_token_hash_check CHECK (token_hash ~ '^[0-9a-f]{64}$'),
    CONSTRAINT operator_tokens_role_check CHECK (role IN (2, 3, 4)),
    CONSTRAINT operator_tokens_access_check CHECK (access IN (1, 2))
);

-- The cascade from a deleted operator, and a password change revoking that operator's tokens.
CREATE INDEX idx_operator_tokens_created_by ON operator_tokens (created_by, created_at DESC);

-- #1194: where an approved video goes, one row per channel and cut. See migration
-- t_2026_12_27_033204_post_video_sends.sql.
CREATE TABLE post_video_sends (
    id UUID PRIMARY KEY,
    video_id UUID NOT NULL REFERENCES post_videos(id) ON DELETE CASCADE,
    channel_id UUID NOT NULL REFERENCES blog_channels(id) ON DELETE CASCADE,
    cut_version INT4 NOT NULL,
    status INT2 DEFAULT 1 NOT NULL,
    url VARCHAR(2000),
    error VARCHAR(500),
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
    attempted_at TIMESTAMPTZ,
    CONSTRAINT post_video_sends_video_channel_cut_key UNIQUE (video_id, channel_id, cut_version),
    CONSTRAINT post_video_sends_cut_version_check CHECK (cut_version >= 1),
    CONSTRAINT post_video_sends_status_check CHECK (status IN (1, 2, 3, 4))
);

-- The cascade from a deleted channel.
CREATE INDEX idx_post_video_sends_channel ON post_video_sends (channel_id);

-- #210: the opt-in weekly digest e-mail. See migration t_2026_12_27_015703_weekly_digests.sql.
CREATE TABLE weekly_digests (
    user_id INT4 PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    id UUID NOT NULL UNIQUE,
    weekday INT2 NOT NULL,
    hour INT2 NOT NULL,
    time_zone VARCHAR(64) NOT NULL,
    next_at TIMESTAMPTZ(3) NOT NULL,
    window_from TIMESTAMPTZ(3) NOT NULL,
    last_sent_at TIMESTAMPTZ(3),
    created_at TIMESTAMPTZ(3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at TIMESTAMPTZ(3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT weekly_digests_weekday_check CHECK (weekday BETWEEN 1 AND 7),
    CONSTRAINT weekly_digests_hour_check CHECK (hour BETWEEN 0 AND 23)
);

CREATE INDEX idx_weekly_digests_next_at ON weekly_digests (next_at);

CREATE FUNCTION weekly_digest_next_at(after TIMESTAMPTZ, weekday INT2, hour INT2, zone TEXT)
RETURNS TIMESTAMPTZ
LANGUAGE sql STABLE AS $$
    SELECT CASE WHEN slot AT TIME ZONE zone > after THEN slot AT TIME ZONE zone
        ELSE (slot + INTERVAL '7 days') AT TIME ZONE zone END
    FROM (
        SELECT date_trunc('day', after AT TIME ZONE zone) + make_interval(
            days => (weekday - extract(isodow FROM after AT TIME ZONE zone)::int + 7) % 7,
            hours => hour
        ) AS slot
    ) AS local
$$;

-- A gift of a paid plan: an operator gives a group the plan free, with no provider and no card. It
-- gives its plan while `ended_at` is unset and `ends_at`, if any, has not come: the plan check
-- compares the end date with the clock. The daily `billing.gift-endings` job mails the owner
-- within seven days of the end (`end_warned_at`) and, once the end date passes, sets `ended_at` to
-- it with one audit row. The operator columns have no foreign key, so the row outlives the
-- operator. See migrations t_2026_12_27_015705_billing_gifts.sql and
-- t_2026_12_27_015707_billing_gift_endings.sql.
CREATE TABLE billing_gifts (
    id UUID PRIMARY KEY,
    group_id UUID NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    plan_id VARCHAR(64) NOT NULL,
    reason TEXT NOT NULL,
    given_by INT4 NOT NULL,
    given_at TIMESTAMPTZ NOT NULL,
    ends_at TIMESTAMPTZ,
    ended_at TIMESTAMPTZ,
    ended_by INT4,
    end_note TEXT,
    end_warned_at TIMESTAMPTZ,
    CONSTRAINT billing_gifts_reason_check CHECK (length(btrim(reason)) BETWEEN 1 AND 200),
    CONSTRAINT billing_gifts_end_note_check CHECK (end_note IS NULL OR length(end_note) <= 200),
    CONSTRAINT billing_gifts_ends_at_check CHECK (ends_at IS NULL OR ends_at > given_at)
);

-- At most one gift per group that is not ended.
CREATE UNIQUE INDEX idx_billing_gifts_open ON billing_gifts (group_id) WHERE ended_at IS NULL;

-- A group's referral link, `/r/<code>` on the web app, made the first time someone who manages the
-- group's billing opens its Billing tab. The code only says which group a sign-up came through.
-- See migration t_2026_12_27_033222_referrals.sql.
CREATE TABLE referral_links (
    group_id UUID PRIMARY KEY REFERENCES groups(id) ON DELETE CASCADE,
    code UUID NOT NULL UNIQUE,
    created_at TIMESTAMPTZ NOT NULL
);

-- A sign-up through a referral link: the new account's first group (`referred_group_id`) was
-- referred by the link's group, at most once. `status` is `ReferralStatus` in libs/domain/billing:
-- 1 = pending, 2 = rewarded, 3 = refused, 4 = revoked. `first_paid_at` and `paid_customer_id` are
-- the referred group's first payment and the provider's customer that made it, written once. See
-- migrations t_2026_12_27_033222_referrals.sql and t_2026_12_27_033229_referral_credits.sql.
CREATE TABLE referrals (
    id UUID PRIMARY KEY,
    referrer_group_id UUID NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    referred_group_id UUID NOT NULL UNIQUE REFERENCES groups(id) ON DELETE CASCADE,
    status SMALLINT NOT NULL,
    status_reason TEXT,
    created_at TIMESTAMPTZ NOT NULL,
    first_paid_at TIMESTAMPTZ,
    paid_customer_id VARCHAR(255),
    CONSTRAINT referrals_not_self_check CHECK (referrer_group_id <> referred_group_id),
    CONSTRAINT referrals_status_check CHECK (status IN (1, 2, 3, 4))
);

-- The admin app lists a group's referrals by date.
CREATE INDEX idx_referrals_referrer ON referrals (referrer_group_id, created_at);

-- A referral's reward for one side: a credit on that customer's balance at the payment provider.
-- `side` is `ReferralSide` in libs/domain/billing: 1 = friend, 2 = referrer. Written before the
-- provider is called, with exactly what is sent. `credited_at` says the provider confirmed it,
-- `failed_at` that it never did in time, so an operator settles it. See migration
-- t_2026_12_27_033229_referral_credits.sql.
CREATE TABLE referral_credits (
    referral_id UUID NOT NULL REFERENCES referrals(id) ON DELETE CASCADE,
    side SMALLINT NOT NULL,
    customer_id VARCHAR(255) NOT NULL,
    amount BIGINT NOT NULL,
    currency TEXT NOT NULL,
    started_at TIMESTAMPTZ NOT NULL,
    credited_at TIMESTAMPTZ,
    failed_at TIMESTAMPTZ,
    provider_credit_id VARCHAR(255),
    PRIMARY KEY (referral_id, side),
    CONSTRAINT referral_credits_side_check CHECK (side IN (1, 2)),
    CONSTRAINT referral_credits_amount_check CHECK (amount > 0)
);

-- #625: comments under blog posts; a comment waits for an operator before the public sees it. See
-- migration t_2026_12_27_033208_blog_comments.sql.
CREATE TABLE blog_comments (
    id UUID PRIMARY KEY,
    post_id UUID NOT NULL REFERENCES blog_posts(id) ON DELETE CASCADE,
    user_id INT4 NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    body TEXT NOT NULL,
    status VARCHAR(16) DEFAULT 'pending' NOT NULL,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
    moderated_at TIMESTAMPTZ,
    moderated_by INT4,
    CONSTRAINT blog_comments_body_check CHECK (length(btrim(body)) >= 1 AND length(body) <= 2000),
    CONSTRAINT blog_comments_status_check CHECK (status IN ('pending', 'approved', 'removed'))
);

CREATE INDEX idx_blog_comments_post_status_created ON blog_comments (post_id, status, created_at);
CREATE INDEX idx_blog_comments_status_created ON blog_comments (status, created_at);

-- #484: the catalog's AI token cap, in the shape `@spy4x/server/quota/postgres` reads. See
-- migration t_2026_12_27_033212_catalog_ai.sql.
CREATE TABLE catalog_ai_quota (
    principal TEXT NOT NULL,
    period TEXT NOT NULL,
    used BIGINT DEFAULT 0 NOT NULL,
    PRIMARY KEY (principal, period)
);

-- #1793: a second paying subscription of one group or person, which the worker cancels and refunds. See
-- migration t_2026_12_27_033213_billing_duplicate_subscriptions.sql.
CREATE TABLE billing_duplicate_subscriptions (
    id UUID PRIMARY KEY,
    group_id UUID REFERENCES groups(id) ON DELETE SET NULL,
    provider_subscription_id VARCHAR(255) NOT NULL UNIQUE,
    provider_customer_id VARCHAR(255) NOT NULL,
    detected_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
    canceled_at TIMESTAMPTZ,
    refund_id VARCHAR(255),
    refunded_at TIMESTAMPTZ,
    -- #2244: the person whose personal subscription it duplicates; `NULL` for a group's.
    user_id INT4 REFERENCES users(id) ON DELETE SET NULL
);

-- Canceled subscriptions replaced by another. A late payment for one must never queue a refund.
CREATE TABLE billing_replaced_subscriptions (
    group_id UUID REFERENCES groups(id) ON DELETE CASCADE,
    user_id INT4 REFERENCES users(id) ON DELETE CASCADE,
    provider_subscription_id VARCHAR(255) NOT NULL,
    CHECK (num_nonnulls(group_id, user_id) = 1),
    UNIQUE (group_id, provider_subscription_id),
    UNIQUE (user_id, provider_subscription_id)
);

-- #343: daily counts of what people search for in the palette, with no person in them. Rows older
-- than 90 days are deleted by the nightly cleanup. See migration t_2026_12_27_033214_search_counts.sql.
CREATE TABLE search_counts (
    day DATE NOT NULL,
    query TEXT NOT NULL CHECK (char_length(query) BETWEEN 1 AND 64),
    sessions INT NOT NULL DEFAULT 0,
    empty INT NOT NULL DEFAULT 0,
    picked INT NOT NULL DEFAULT 0,
    picked_1 INT NOT NULL DEFAULT 0,
    picked_2 INT NOT NULL DEFAULT 0,
    picked_3 INT NOT NULL DEFAULT 0,
    picked_4_plus INT NOT NULL DEFAULT 0,
    PRIMARY KEY (day, query)
);

-- An operator's read-only "view as" session of a person: an ordinary session of the person,
-- marked here. It never slides past its start's expiry, and every way it ends deletes this row
-- once, which writes the end row. See migration t_2026_12_27_033215_view_as_sessions.sql.
CREATE TABLE view_as_sessions (
    session_id INT4 PRIMARY KEY REFERENCES auth_sessions (id) ON DELETE CASCADE,
    user_id INT4 NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    operator_id INT4 NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ DEFAULT now() NOT NULL
);

CREATE FUNCTION keep_view_as_expiry() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF EXISTS (SELECT 1 FROM view_as_sessions WHERE session_id = NEW.id) THEN
        NEW.expires_at := OLD.expires_at;
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER auth_sessions_view_as_expiry
    BEFORE UPDATE OF expires_at ON auth_sessions
    FOR EACH ROW WHEN (NEW.expires_at > OLD.expires_at)
    EXECUTE FUNCTION keep_view_as_expiry();

CREATE FUNCTION end_view_as_of_session() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    DELETE FROM view_as_sessions WHERE session_id = NEW.id;
    RETURN NULL;
END;
$$;

CREATE TRIGGER auth_sessions_view_as_end
    AFTER UPDATE OF status ON auth_sessions
    FOR EACH ROW WHEN (OLD.status = 1 AND NEW.status <> 1)
    EXECUTE FUNCTION end_view_as_of_session();

CREATE FUNCTION write_view_as_ended() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    UPDATE auth_sessions SET status = 3 WHERE id = OLD.session_id AND status = 1;
    INSERT INTO auth_audits (user_id, event_type, identifier)
    SELECT id, 50, 'operator:' || OLD.operator_id FROM users WHERE id = OLD.user_id;
    RETURN NULL;
END;
$$;

CREATE TRIGGER view_as_sessions_ended
    AFTER DELETE ON view_as_sessions
    FOR EACH ROW EXECUTE FUNCTION write_view_as_ended();

-- #584: one row per paid one-time checkout, unique by its checkout id. See migration
-- t_2026_12_27_033218_billing_purchases.sql.
CREATE TABLE billing_purchases (
    id UUID PRIMARY KEY,
    group_id UUID NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    checkout_id TEXT NOT NULL UNIQUE,
    product_id TEXT NOT NULL,
    quantity INT NOT NULL CHECK (quantity > 0),
    customer_id TEXT,
    payment_id TEXT,
    amount BIGINT NOT NULL,
    currency TEXT NOT NULL,
    decimals SMALLINT NOT NULL,
    purchased_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE INDEX idx_billing_purchases_group_id ON billing_purchases (group_id);

-- One-time payments the provider refunded in full. A purchase whose payment is here gives nothing
-- and stays listed as refunded. No foreign key: the refund can be delivered before the checkout it
-- refunds. See migration t_2026_12_27_153640_billing_refunds.sql.
CREATE TABLE billing_refunds (
    payment_id TEXT PRIMARY KEY,
    refunded_at TIMESTAMPTZ NOT NULL
);

-- Feedback a signed-in person sends from the app ("Send feedback", the `f` key). `message`
-- is stored trimmed; `rating` (1 to 5) and the consent to quote it on the website are optional.
-- `page` is the app's path it was sent from, with no query or hash. An operator marks it done
-- (`done_at`, `done_by`) or new again in the admin app. Nothing here is shown publicly. The row
-- goes with the account; the operator column outlives the operator. See migration
-- t_2026_12_27_033221_feedback.sql. `quote_name` and `quote_picture_id` are what a person who may be
-- quoted agreed to have shown, NULL for nothing; see t_2026_12_27_033233_feedback_quote_consent.sql.
CREATE TABLE feedback (
    id UUID PRIMARY KEY,
    user_id INT4 NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    message TEXT NOT NULL,
    rating INT2,
    may_quote BOOLEAN NOT NULL DEFAULT false,
    page TEXT NOT NULL,
    created_at TIMESTAMPTZ(3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
    done_at TIMESTAMPTZ(3),
    done_by INT4 REFERENCES users(id) ON DELETE SET NULL,
    seeded BOOLEAN NOT NULL DEFAULT false,
    quote_name TEXT,
    quote_picture_id UUID,
    testimonial_approved BOOLEAN NOT NULL DEFAULT false,
    CONSTRAINT feedback_testimonial_consent_check CHECK (NOT testimonial_approved OR may_quote),
    CONSTRAINT feedback_message_check CHECK (
        message = btrim(message) AND char_length(message) BETWEEN 1 AND 2000
    ),
    CONSTRAINT feedback_rating_check CHECK (rating IS NULL OR rating BETWEEN 1 AND 5),
    CONSTRAINT feedback_page_check CHECK (page ~ '^/[^?#]*$' AND char_length(page) <= 300),
    CONSTRAINT feedback_quote_name_check CHECK (
        quote_name IS NULL
        OR (quote_name = btrim(quote_name) AND char_length(quote_name) BETWEEN 1 AND 101)
    ),
    CONSTRAINT feedback_quote_consent_check CHECK (
        may_quote OR (quote_name IS NULL AND quote_picture_id IS NULL)
    )
);

-- The admin list: new or done, newest first.
CREATE INDEX idx_feedback_status_created ON feedback ((done_at IS NULL), created_at DESC, id DESC);

-- A person's own feedback: the data export, and the cascade when the account goes.
CREATE INDEX idx_feedback_user ON feedback (user_id);

-- Clear the operator reference when an account is deleted.
CREATE INDEX idx_feedback_done_by ON feedback (done_by) WHERE done_by IS NOT NULL;

-- Replies an operator sends by e-mail to feedback. `id` comes from the operator's browser, so a
-- request sent twice stores one reply. `message` is stored trimmed. `sent_at` is set by the mail job
-- once the mail went out; NULL while it has not. The row goes with the feedback, and so with the
-- account of the person who sent it; the operator column outlives the operator. See migration
-- t_2026_12_27_033227_feedback_replies.sql.
CREATE TABLE feedback_replies (
    id UUID PRIMARY KEY,
    feedback_id UUID NOT NULL REFERENCES feedback(id) ON DELETE CASCADE,
    message TEXT NOT NULL,
    sent_by INT4 REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ(3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
    sent_at TIMESTAMPTZ(3),
    CONSTRAINT feedback_replies_message_check CHECK (
        message = btrim(message) AND char_length(message) BETWEEN 1 AND 2000
    )
);

-- An item's replies, oldest first, and the cascade when the item goes.
CREATE INDEX idx_feedback_replies_feedback ON feedback_replies (feedback_id, created_at, id);

-- Clear the operator reference when an account is deleted.
CREATE INDEX idx_feedback_replies_sent_by ON feedback_replies (sent_by) WHERE sent_by IS NOT NULL;

-- MCP_OAUTH_POSTGRES_SCHEMA from @spy4x/server/mcp-oauth/postgres-store.
CREATE TABLE IF NOT EXISTS mcp_oauth (
    kind text NOT NULL,
    key text NOT NULL,
    payload text NOT NULL,
    expires_at bigint NOT NULL,
    grant_id text,
    PRIMARY KEY (kind, key)
);
CREATE INDEX IF NOT EXISTS mcp_oauth_expiry ON mcp_oauth (expires_at);
CREATE INDEX IF NOT EXISTS mcp_oauth_grant ON mcp_oauth (grant_id) WHERE grant_id IS NOT NULL;

-- #418: an image an operator uploads from the blog editor, tied to no post: a body names it by
-- address (`/blog/images/<id>/<file>`). Its id is its `images` row's. `created_by` has no foreign
-- key, so the image outlives the operator and the demo's nightly wipe. See migration
-- t_2026_12_27_033225_blog_images.sql.
CREATE TABLE blog_images (
    id UUID PRIMARY KEY REFERENCES images (id) ON DELETE CASCADE,
    created_by INT4 NOT NULL,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL
);

-- Groups removed for good, counted by the UTC week they signed up in (`week_of`, its Monday), so the
-- dashboard's sign-up weeks keep them. `week` 0 counts all of them; week n those active in the seven
-- days that start 7 * n days after `week_of`. Counts only, no group or user id: the rows outlive an
-- account's deletion. See migration
-- t_2026_12_27_033232_departed_group_cohorts.sql.
CREATE TABLE departed_group_cohorts (
    week_of DATE NOT NULL,
    week SMALLINT NOT NULL,
    groups INTEGER NOT NULL,
    PRIMARY KEY (week_of, week),
    CONSTRAINT departed_group_cohorts_week_check CHECK (week >= 0),
    CONSTRAINT departed_group_cohorts_groups_check CHECK (groups > 0)
);

-- Weekly messages: what shipped during the previous engine week, and up to ten low-priority ideas
-- for the owner to approve or skip (spy4x/issuemill#3442). Distinct from Seed's `weekly_digests`
-- email digest table. See migration t_2027_01_01_132000_weekly_messages.sql.
CREATE TABLE weekly_messages (
    id UUID PRIMARY KEY,
    week_start DATE NOT NULL UNIQUE,
    week_end DATE NOT NULL,
    since TIMESTAMPTZ(3) NOT NULL,
    until TIMESTAMPTZ(3) NOT NULL,
    shipped JSONB NOT NULL,
    created_at TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
    pushed_at TIMESTAMPTZ(3)
);

CREATE INDEX weekly_messages_by_week ON weekly_messages (week_start DESC, id DESC);

CREATE TABLE weekly_message_ideas (
    id UUID PRIMARY KEY,
    message_id UUID NOT NULL REFERENCES weekly_messages (id) ON DELETE CASCADE,
    position INT2 NOT NULL CHECK (position >= 0),
    issue TEXT NOT NULL CHECK (issue ~ '^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+#[0-9]+$'),
    project TEXT NOT NULL,
    title TEXT NOT NULL,
    excerpt TEXT NOT NULL,
    url TEXT NOT NULL,
    priority TEXT NOT NULL CHECK (priority IN ('p4-low', 'p5-someday')),
    decision TEXT CHECK (decision IS NULL OR decision IN ('approve', 'skip')),
    decided_at TIMESTAMPTZ(3),
    decided_by INT4 REFERENCES users (id) ON DELETE SET NULL,
    skip_until TIMESTAMPTZ(3),
    sync_status TEXT CHECK (sync_status IS NULL OR sync_status IN ('pending', 'applied', 'failed')),
    sync_action TEXT CHECK (sync_action IS NULL OR sync_action IN ('approve', 'undo_approve')),
    sync_error TEXT,
    synced_at TIMESTAMPTZ(3),
    UNIQUE (message_id, issue),
    UNIQUE (message_id, position)
);

CREATE INDEX weekly_message_ideas_by_issue ON weekly_message_ideas (lower(issue), id DESC);
CREATE INDEX weekly_message_ideas_pending_sync
    ON weekly_message_ideas (id)
    WHERE sync_status = 'pending';

-- A limited founding rate. One row is one place not available: held while its checkout is open,
-- kept for good once the subscription has been active (`settled_at`). `checked_at` is when the
-- release job last looked and kept it, so kept rows go to the back of its queue.
-- See migration t_2027_01_02_100223_billing_founding_places.sql.
CREATE TABLE billing_founding_places (
    id UUID PRIMARY KEY,
    plan_id VARCHAR(64) NOT NULL,
    group_id UUID REFERENCES groups(id) ON DELETE SET NULL,
    checkout_ids TEXT[] NOT NULL DEFAULT '{}',
    checkout_key TEXT,
    expires_at TIMESTAMPTZ NOT NULL,
    subscription_id TEXT UNIQUE,
    settled_at TIMESTAMPTZ,
    checked_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
    UNIQUE (plan_id, group_id)
);

-- Group-scoped calendar-day digest records computed without an AI model call.
CREATE TABLE daily_digests (
    engine_date DATE NOT NULL,
    group_id UUID NOT NULL REFERENCES groups (id) ON DELETE CASCADE,
    window_start TIMESTAMPTZ(3) NOT NULL,
    window_end TIMESTAMPTZ(3) NOT NULL,
    generated_at TIMESTAMPTZ(3) NOT NULL,
    record JSONB NOT NULL,
    PRIMARY KEY (engine_date, group_id),
    CHECK (window_end > window_start)
);

CREATE INDEX daily_digests_by_group_date ON daily_digests (group_id, engine_date DESC);
