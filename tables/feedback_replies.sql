CREATE TABLE feedback_replies (
  id uuid NOT NULL,
  feedback_id uuid NOT NULL,
  message text NOT NULL,
  sent_by integer,
  created_at timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  sent_at timestamp(3) with time zone,
  CONSTRAINT feedback_replies_pkey PRIMARY KEY (id),
  CONSTRAINT feedback_replies_message_check CHECK (((message = btrim(message)) AND ((char_length(message) >= 1) AND (char_length(message) <= 2000))))
);

CREATE INDEX idx_feedback_replies_feedback ON feedback_replies USING btree (feedback_id, created_at, id);
CREATE INDEX idx_feedback_replies_sent_by ON feedback_replies USING btree (sent_by) WHERE sent_by IS NOT NULL;

ALTER TABLE feedback_replies ADD CONSTRAINT feedback_replies_feedback_id_fkey FOREIGN KEY (feedback_id) REFERENCES feedback(id) ON DELETE CASCADE;
ALTER TABLE feedback_replies ADD CONSTRAINT feedback_replies_sent_by_fkey FOREIGN KEY (sent_by) REFERENCES users(id) ON DELETE SET NULL;
