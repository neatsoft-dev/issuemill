-- spy4x/issuemill#1272: the command that starts Claude Code as an account, such as
-- `claude-as personal`, which the dispatcher's usage read runs (docs/engine-queue.md, "Accounts").
-- An account without a row is started as plain `claude` with its token. Never written by the
-- dispatcher, which rewrites `engine_accounts`, so a sign-in that comes back keeps its command.
CREATE TABLE IF NOT EXISTS account_commands (
    account TEXT PRIMARY KEY CHECK (account ~ '^[a-z0-9][a-z0-9-]{0,39}$'),
    -- Split on spaces into the program and its arguments, never run by a shell.
    command TEXT NOT NULL CHECK (
        char_length(command) <= 200 AND btrim(command) <> '' AND command !~ '[[:cntrl:]]'
    ),
    updated_by INT4 NOT NULL,
    updated_at TIMESTAMPTZ(3) NOT NULL DEFAULT now()
);
