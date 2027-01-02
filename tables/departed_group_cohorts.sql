CREATE TABLE departed_group_cohorts (
  week_of date NOT NULL,
  week smallint NOT NULL,
  groups integer NOT NULL,
  CONSTRAINT departed_group_cohorts_pkey PRIMARY KEY (week_of, week),
  CONSTRAINT departed_group_cohorts_groups_check CHECK ((groups > 0)),
  CONSTRAINT departed_group_cohorts_week_check CHECK ((week >= 0))
);
