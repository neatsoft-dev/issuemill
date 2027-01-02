CREATE TABLE engine_workstation_cpu_status (
  id boolean DEFAULT true NOT NULL,
  mode text,
  reason text NOT NULL,
  online_cpus integer,
  target_percent double precision,
  actual_cpus double precision,
  error text,
  checked_at timestamp(3) with time zone NOT NULL,
  observed_generation bigint DEFAULT 0 NOT NULL,
  CONSTRAINT engine_workstation_cpu_status_pkey PRIMARY KEY (id),
  CONSTRAINT engine_workstation_cpu_status_actual_cpus_check CHECK ((actual_cpus >= (0)::double precision)),
  CONSTRAINT engine_workstation_cpu_status_id_check CHECK (id),
  CONSTRAINT engine_workstation_cpu_status_mode_check CHECK ((mode = ANY (ARRAY['focus'::text, 'normal'::text, 'away'::text]))),
  CONSTRAINT engine_workstation_cpu_status_observed_generation_check CHECK ((observed_generation >= 0)),
  CONSTRAINT engine_workstation_cpu_status_online_cpus_check CHECK ((online_cpus > 0)),
  CONSTRAINT engine_workstation_cpu_status_reason_check CHECK ((reason = ANY (ARRAY['unconfigured'::text, 'manual'::text, 'unlocked'::text, 'locked'::text, 'logged-out'::text, 'unreadable'::text, 'paused'::text]))),
  CONSTRAINT engine_workstation_cpu_status_target_percent_check CHECK (((target_percent > (0)::double precision) AND (target_percent <= (100)::double precision)))
);
