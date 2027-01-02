CREATE TABLE engine_push_tests (
  id uuid NOT NULL,
  requested_at timestamp(3) with time zone NOT NULL,
  requested_by integer,
  done_at timestamp(3) with time zone,
  sent boolean,
  detail text,
  CONSTRAINT engine_push_tests_pkey PRIMARY KEY (id),
  CONSTRAINT engine_push_tests_detail_check CHECK ((char_length(detail) <= 500))
);

CREATE INDEX engine_push_tests_by_time ON engine_push_tests USING btree (requested_at);
CREATE UNIQUE INDEX engine_push_tests_one_pending ON engine_push_tests USING btree ((true)) WHERE done_at IS NULL;
