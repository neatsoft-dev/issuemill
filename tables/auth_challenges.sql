CREATE TABLE auth_challenges (
  purpose text NOT NULL,
  subject text NOT NULL,
  secret_hash text NOT NULL,
  attempts integer DEFAULT 0 NOT NULL,
  expires_at timestamp with time zone NOT NULL,
  CONSTRAINT auth_challenges_pkey PRIMARY KEY (purpose, subject),
  CONSTRAINT auth_challenges_attempts_check CHECK ((attempts >= 0)),
  CONSTRAINT auth_challenges_purpose_check CHECK (((length(purpose) >= 1) AND (length(purpose) <= 64))),
  CONSTRAINT auth_challenges_secret_hash_check CHECK (((length(secret_hash) >= 1) AND (length(secret_hash) <= 1024))),
  CONSTRAINT auth_challenges_subject_check CHECK (((length(subject) >= 1) AND (length(subject) <= 255)))
);

CREATE INDEX auth_challenges_expires_at_idx ON auth_challenges USING btree (expires_at);
