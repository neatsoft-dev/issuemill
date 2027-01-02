CREATE TABLE engine_api_call_bins (
  session_id text NOT NULL,
  bin timestamp with time zone NOT NULL,
  calls bigint NOT NULL,
  micros bigint NOT NULL,
  CONSTRAINT engine_api_call_bins_pkey PRIMARY KEY (session_id, bin)
);

CREATE INDEX engine_api_call_bins_by_bin ON engine_api_call_bins USING btree (bin);
