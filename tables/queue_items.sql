CREATE TABLE queue_items (
  id uuid NOT NULL,
  issue text NOT NULL,
  project text NOT NULL,
  title text NOT NULL,
  source text NOT NULL,
  rank integer NOT NULL,
  status smallint DEFAULT 1 NOT NULL,
  reason text,
  waits_on text[] DEFAULT '{}'::text[] NOT NULL,
  exclusive boolean DEFAULT false NOT NULL,
  planned_at timestamp(3) with time zone NOT NULL,
  updated_at timestamp(3) with time zone NOT NULL,
  run_id uuid,
  lease_until timestamp(3) with time zone,
  handoff text,
  attempts smallint DEFAULT 0 NOT NULL,
  merges jsonb,
  last_run_status smallint,
  watches jsonb,
  skip_reason text,
  blocked_at timestamp(3) with time zone,
  releases jsonb,
  waiting_since timestamp(3) with time zone,
  CONSTRAINT queue_items_pkey PRIMARY KEY (id),
  CONSTRAINT queue_items_issue_key UNIQUE (issue),
  CONSTRAINT queue_items_claim_check CHECK (((status <> 4) OR ((run_id IS NOT NULL) AND (lease_until IS NOT NULL)))),
  CONSTRAINT queue_items_issue_check CHECK ((issue ~ '^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+#[0-9]+$'::text)),
  CONSTRAINT queue_items_rank_check CHECK ((rank >= 0)),
  CONSTRAINT queue_items_status_check CHECK (((status >= 1) AND (status <= 6)))
);

CREATE INDEX queue_items_by_rank ON queue_items USING btree (status, rank, issue);

CREATE TRIGGER queue_items_blocked_at BEFORE INSERT OR UPDATE ON queue_items FOR EACH ROW EXECUTE FUNCTION queue_items_blocked_at_keep();
CREATE TRIGGER queue_items_waiting_since BEFORE INSERT OR UPDATE ON queue_items FOR EACH ROW EXECUTE FUNCTION queue_items_waiting_since_keep();
