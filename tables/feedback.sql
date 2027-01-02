CREATE TABLE feedback (
  id uuid NOT NULL,
  user_id integer NOT NULL,
  message text NOT NULL,
  rating smallint,
  may_quote boolean DEFAULT false NOT NULL,
  page text NOT NULL,
  created_at timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  done_at timestamp(3) with time zone,
  done_by integer,
  seeded boolean DEFAULT false NOT NULL,
  quote_name text,
  quote_picture_id uuid,
  testimonial_approved boolean DEFAULT false NOT NULL,
  CONSTRAINT feedback_pkey PRIMARY KEY (id),
  CONSTRAINT feedback_message_check CHECK (((message = btrim(message)) AND ((char_length(message) >= 1) AND (char_length(message) <= 2000)))),
  CONSTRAINT feedback_page_check CHECK (((page ~ '^/[^?#]*$'::text) AND (char_length(page) <= 300))),
  CONSTRAINT feedback_quote_consent_check CHECK ((may_quote OR ((quote_name IS NULL) AND (quote_picture_id IS NULL)))),
  CONSTRAINT feedback_quote_name_check CHECK (((quote_name IS NULL) OR ((quote_name = btrim(quote_name)) AND ((char_length(quote_name) >= 1) AND (char_length(quote_name) <= 101))))),
  CONSTRAINT feedback_rating_check CHECK (((rating IS NULL) OR ((rating >= 1) AND (rating <= 5)))),
  CONSTRAINT feedback_testimonial_consent_check CHECK (((NOT testimonial_approved) OR may_quote))
);

CREATE INDEX idx_feedback_done_by ON feedback USING btree (done_by) WHERE done_by IS NOT NULL;
CREATE INDEX idx_feedback_status_created ON feedback USING btree ((done_at IS NULL), created_at DESC, id DESC);
CREATE INDEX idx_feedback_user ON feedback USING btree (user_id);

ALTER TABLE feedback ADD CONSTRAINT feedback_done_by_fkey FOREIGN KEY (done_by) REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE feedback ADD CONSTRAINT feedback_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;

-- Referenced by: feedback_replies CONSTRAINT feedback_replies_feedback_id_fkey FOREIGN KEY (feedback_id) REFERENCES feedback(id) ON DELETE CASCADE
