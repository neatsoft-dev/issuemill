CREATE TABLE ask_answers (
  id uuid NOT NULL,
  ask_id uuid,
  issue text,
  blocked_since timestamp(3) with time zone,
  kind text NOT NULL,
  option_index integer,
  option_label text,
  note text,
  answered_by integer NOT NULL,
  answered_at timestamp(3) with time zone DEFAULT now() NOT NULL,
  undone_at timestamp(3) with time zone,
  commented_at timestamp(3) with time zone,
  applied_at timestamp(3) with time zone,
  blocked_reason text,
  pending_decision_issue text,
  CONSTRAINT ask_answers_pkey PRIMARY KEY (id),
  CONSTRAINT ask_answers_kind_check CHECK ((kind = ANY (ARRAY['answer'::text, 'done'::text]))),
  CONSTRAINT ask_answers_note_check CHECK (((char_length(note) >= 1) AND (char_length(note) <= 2000))),
  CONSTRAINT ask_answers_option_check CHECK ((((option_index IS NULL) = (option_label IS NULL)) AND ((kind = 'answer'::text) OR (option_index IS NULL)))),
  CONSTRAINT ask_answers_row_check CHECK ((((ask_id IS NOT NULL) AND (issue IS NULL) AND (blocked_since IS NULL)) OR ((ask_id IS NULL) AND (issue IS NOT NULL) AND (blocked_since IS NOT NULL))))
);

CREATE UNIQUE INDEX ask_answers_live_ask ON ask_answers USING btree (ask_id) WHERE undone_at IS NULL AND ask_id IS NOT NULL;
CREATE UNIQUE INDEX ask_answers_live_blocked ON ask_answers USING btree (issue, blocked_since) WHERE undone_at IS NULL AND issue IS NOT NULL;
