CREATE SEQUENCE migrations_id_seq AS integer;

CREATE TABLE migrations (
  id integer DEFAULT nextval('migrations_id_seq'::regclass) NOT NULL,
  name text NOT NULL,
  checksum text,
  created_at timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  CONSTRAINT migrations_pkey PRIMARY KEY (id),
  CONSTRAINT migrations_name_key UNIQUE (name)
);

ALTER SEQUENCE migrations_id_seq OWNED BY migrations.id;
