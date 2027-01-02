CREATE TABLE account_commands (
  account text NOT NULL,
  command text NOT NULL,
  updated_by integer NOT NULL,
  updated_at timestamp(3) with time zone DEFAULT now() NOT NULL,
  CONSTRAINT account_commands_pkey PRIMARY KEY (account),
  CONSTRAINT account_commands_account_check CHECK ((account ~ '^[a-z0-9][a-z0-9-]{0,39}$'::text)),
  CONSTRAINT account_commands_command_check CHECK (((char_length(command) <= 200) AND (btrim(command) <> ''::text) AND (command !~ '[[:cntrl:]]'::text)))
);
