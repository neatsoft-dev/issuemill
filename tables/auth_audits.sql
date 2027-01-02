CREATE SEQUENCE auth_audits_id_seq AS integer;

CREATE TABLE auth_audits (
  id integer DEFAULT nextval('auth_audits_id_seq'::regclass) NOT NULL,
  user_id integer NOT NULL,
  event_type smallint NOT NULL,
  identifier character varying(320),
  ip character varying(45),
  user_agent character varying(300),
  created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  updated_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  deleted_at timestamp with time zone,
  CONSTRAINT auth_audits_pkey PRIMARY KEY (id),
  CONSTRAINT auth_audits_event_type_check CHECK ((event_type = ANY (ARRAY[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51, 52, 53, 54, 55, 56])))
);

ALTER SEQUENCE auth_audits_id_seq OWNED BY auth_audits.id;

CREATE INDEX idx_auth_audits_created_at ON auth_audits USING btree (created_at);
CREATE INDEX idx_auth_audits_event_type ON auth_audits USING btree (event_type);
CREATE INDEX idx_auth_audits_ip ON auth_audits USING btree (ip text_pattern_ops);
CREATE INDEX idx_auth_audits_operator ON auth_audits USING btree (identifier text_pattern_ops) WHERE identifier::text ~~ 'operator:%'::text;
CREATE INDEX idx_auth_audits_user_created_at ON auth_audits USING btree (user_id, created_at DESC);

ALTER TABLE auth_audits ADD CONSTRAINT auth_audits_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;

COMMENT ON COLUMN auth_audits.identifier IS 'Plain text with no foreign key, so a row outlives what it names.';
