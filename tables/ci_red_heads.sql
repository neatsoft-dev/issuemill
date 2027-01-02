CREATE TABLE ci_red_heads (
  pr text NOT NULL,
  head text NOT NULL,
  act smallint NOT NULL,
  at timestamp(3) with time zone NOT NULL,
  count integer DEFAULT 1 NOT NULL,
  item text,
  ended_at timestamp(3) with time zone,
  green boolean,
  restarts jsonb,
  CONSTRAINT ci_red_heads_pkey PRIMARY KEY (pr, head, act),
  CONSTRAINT ci_red_heads_act_check CHECK (((act >= 1) AND (act <= 16)))
);
