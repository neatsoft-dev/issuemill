CREATE TABLE tick_passes (
  tick_id uuid NOT NULL,
  started_at timestamp(3) with time zone NOT NULL,
  duration_ms integer NOT NULL,
  counts jsonb NOT NULL,
  stop text,
  ci_pending integer,
  ci_pending_by_repo jsonb,
  skip_counts jsonb,
  idle_reason text,
  merge_waits jsonb,
  CONSTRAINT tick_passes_pkey PRIMARY KEY (tick_id)
);
