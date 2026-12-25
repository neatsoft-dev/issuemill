-- spy4x/issuemill#2183: an app such as an AI assistant connects over OAuth and reads through the MCP
-- server. Additive: code from before this migration never sees the new rows, because it looks a token
-- up by its hash and an approval has none.

-- An `api_tokens` row can also be a person's approval of an OAuth client. It names the client in
-- `oauth_client_id` and holds no hash: the client's own tokens are in `mcp_oauth`, and each names this
-- row as its subject. An approval always expires and covers every group its person has, so it names
-- none: `group_id` is null, and a deleted group ends no approval. `oauth_loopback` says that the
-- client receives its code on the person's own device; such an approval replaces no other one, since
-- two devices then share one client id.
ALTER TABLE api_tokens
    ALTER COLUMN token_hash DROP NOT NULL,
    ALTER COLUMN group_id DROP NOT NULL,
    ADD COLUMN oauth_client_id TEXT,
    ADD COLUMN oauth_loopback BOOLEAN,
    ADD CONSTRAINT api_tokens_oauth_client_id_check
        CHECK (length(oauth_client_id) BETWEEN 1 AND 2048),
    ADD CONSTRAINT api_tokens_credential_check
        CHECK (num_nonnulls(token_hash, oauth_client_id) = 1),
    ADD CONSTRAINT api_tokens_oauth_expiry_check
        CHECK (oauth_client_id IS NULL OR expires_at IS NOT NULL),
    ADD CONSTRAINT api_tokens_oauth_loopback_check
        CHECK ((oauth_client_id IS NULL) = (oauth_loopback IS NULL)),
    -- 1 is read: an approval never writes.
    ADD CONSTRAINT api_tokens_oauth_read_only_check
        CHECK (oauth_client_id IS NULL OR access = 1),
    ADD CONSTRAINT api_tokens_oauth_group_check
        CHECK ((oauth_client_id IS NULL) = (group_id IS NOT NULL));

-- The records of the authorization server in `@spy4x/server/mcp-oauth`: consents, codes, access and
-- refresh tokens. Every secret in a key is hashed by the library; `expires_at` is in milliseconds.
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

-- Credentials a person makes for an app that asks for a Client ID and a Client secret. `id` is the
-- Client ID. Only the SHA-256 of the secret is kept: the secret is random, and is shown once. An
-- approval names the client in `api_tokens.oauth_client_id`, without a foreign key, since an app that
-- publishes its own client address has no row here.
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

-- 51 and 52: a person approved an app, and an approval ended. 53 and 54: app credentials were
-- created, and deleted (`AuthAuditEventType`). The numbers are Seed's, so the enums stay in step.
ALTER TABLE auth_audits
    DROP CONSTRAINT auth_audits_event_type_check,
    ADD CONSTRAINT auth_audits_event_type_check
        CHECK (event_type = ANY (ARRAY[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 51, 52, 53, 54]))
        NOT VALID;
ALTER TABLE auth_audits VALIDATE CONSTRAINT auth_audits_event_type_check;
