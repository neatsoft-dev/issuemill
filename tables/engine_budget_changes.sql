CREATE TABLE engine_budget_changes (
  id uuid NOT NULL,
  old integer NOT NULL,
  new integer NOT NULL,
  at timestamp(3) with time zone NOT NULL,
  CONSTRAINT engine_budget_changes_pkey PRIMARY KEY (id)
);
