CREATE TABLE engine_workstation_cpu (
  id boolean DEFAULT true NOT NULL,
  selection text DEFAULT 'automatic'::text NOT NULL,
  focus double precision DEFAULT 100 NOT NULL,
  normal double precision DEFAULT 100 NOT NULL,
  away double precision DEFAULT 100 NOT NULL,
  last_percent double precision,
  updated_by integer,
  updated_at timestamp(3) with time zone DEFAULT now() NOT NULL,
  generation bigint DEFAULT 0 NOT NULL,
  CONSTRAINT engine_workstation_cpu_pkey PRIMARY KEY (id),
  CONSTRAINT engine_workstation_cpu_away_check CHECK (((away > (0)::double precision) AND (away <= (100)::double precision))),
  CONSTRAINT engine_workstation_cpu_focus_check CHECK (((focus > (0)::double precision) AND (focus <= (100)::double precision))),
  CONSTRAINT engine_workstation_cpu_generation_check CHECK ((generation >= 0)),
  CONSTRAINT engine_workstation_cpu_id_check CHECK (id),
  CONSTRAINT engine_workstation_cpu_last_percent_check CHECK (((last_percent > (0)::double precision) AND (last_percent <= (100)::double precision))),
  CONSTRAINT engine_workstation_cpu_normal_check CHECK (((normal > (0)::double precision) AND (normal <= (100)::double precision))),
  CONSTRAINT engine_workstation_cpu_selection_check CHECK ((selection = ANY (ARRAY['automatic'::text, 'focus'::text, 'normal'::text, 'away'::text])))
);
