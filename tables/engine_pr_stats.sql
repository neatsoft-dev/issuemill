CREATE TABLE engine_pr_stats (
  url text NOT NULL,
  repo text NOT NULL,
  number integer NOT NULL,
  state text,
  merged_at timestamp(3) with time zone,
  additions integer,
  deletions integer,
  checked_at timestamp(3) with time zone NOT NULL,
  title text,
  merge_commit text,
  main_ci text,
  CONSTRAINT engine_pr_stats_pkey PRIMARY KEY (url)
);
