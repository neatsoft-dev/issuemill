CREATE TABLE weekly_messages (
  id uuid NOT NULL,
  week_start date NOT NULL,
  week_end date NOT NULL,
  since timestamp(3) with time zone NOT NULL,
  until timestamp(3) with time zone NOT NULL,
  shipped jsonb NOT NULL,
  created_at timestamp(3) with time zone DEFAULT now() NOT NULL,
  pushed_at timestamp(3) with time zone,
  check_times jsonb DEFAULT '[]'::jsonb NOT NULL,
  CONSTRAINT weekly_messages_pkey PRIMARY KEY (id),
  CONSTRAINT weekly_messages_week_start_key UNIQUE (week_start)
);

CREATE INDEX weekly_messages_by_week ON weekly_messages USING btree (week_start DESC, id DESC);

-- Referenced by: weekly_message_ideas CONSTRAINT weekly_message_ideas_message_id_fkey FOREIGN KEY (message_id) REFERENCES weekly_messages(id) ON DELETE CASCADE
