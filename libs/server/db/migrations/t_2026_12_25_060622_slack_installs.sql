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
    updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE INDEX idx_slack_installs_user_id ON slack_installs (user_id);
