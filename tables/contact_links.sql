CREATE TABLE contact_links (
  id uuid NOT NULL,
  kind character varying(16) NOT NULL,
  value character varying(2000) NOT NULL,
  label character varying(60),
  "position" integer NOT NULL,
  created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  updated_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  version integer DEFAULT 1 NOT NULL,
  CONSTRAINT contact_links_pkey PRIMARY KEY (id),
  CONSTRAINT contact_links_position_unique UNIQUE ("position") DEFERRABLE INITIALLY DEFERRED,
  CONSTRAINT contact_links_kind_check CHECK (((kind)::text = ANY ((ARRAY['telegram'::character varying, 'zalo'::character varying, 'whatsapp'::character varying, 'instagram'::character varying, 'facebook'::character varying, 'phone'::character varying, 'email'::character varying, 'url'::character varying])::text[]))),
  CONSTRAINT contact_links_position_check CHECK (("position" >= 0)),
  CONSTRAINT contact_links_version_check CHECK ((version >= 1))
);
