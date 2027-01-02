CREATE TABLE queue_plan (
  id smallint DEFAULT 1 NOT NULL,
  focus_hash text NOT NULL,
  milestone_hash text NOT NULL,
  urgent_hash text NOT NULL,
  planned_at timestamp(3) with time zone NOT NULL,
  CONSTRAINT queue_plan_pkey PRIMARY KEY (id),
  CONSTRAINT queue_plan_one_row CHECK ((id = 1))
);
