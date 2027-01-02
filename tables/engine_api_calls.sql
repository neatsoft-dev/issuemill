CREATE TABLE engine_api_calls (
  message_id text NOT NULL,
  session_id text NOT NULL,
  at timestamp(3) with time zone NOT NULL,
  model text NOT NULL,
  input_tokens bigint NOT NULL,
  output_tokens bigint NOT NULL,
  cache_read_tokens bigint NOT NULL,
  cache_write_5m_tokens bigint NOT NULL,
  cache_write_1h_tokens bigint NOT NULL,
  cost_micros bigint,
  CONSTRAINT engine_api_calls_pkey PRIMARY KEY (message_id)
);

CREATE INDEX engine_api_calls_at ON engine_api_calls USING btree (at);
CREATE INDEX engine_api_calls_by_session_at ON engine_api_calls USING btree (session_id, at);

CREATE TRIGGER engine_api_calls_bins_delete AFTER DELETE ON engine_api_calls REFERENCING OLD TABLE AS old_calls FOR EACH STATEMENT EXECUTE FUNCTION engine_api_call_bins_keep();
CREATE TRIGGER engine_api_calls_bins_insert AFTER INSERT ON engine_api_calls REFERENCING NEW TABLE AS new_calls FOR EACH STATEMENT EXECUTE FUNCTION engine_api_call_bins_keep();
CREATE TRIGGER engine_api_calls_bins_lock BEFORE INSERT OR DELETE OR UPDATE ON engine_api_calls FOR EACH STATEMENT EXECUTE FUNCTION engine_api_call_bins_lock();
CREATE TRIGGER engine_api_calls_bins_truncate AFTER TRUNCATE ON engine_api_calls FOR EACH STATEMENT EXECUTE FUNCTION engine_api_call_bins_keep();
CREATE TRIGGER engine_api_calls_bins_update AFTER UPDATE ON engine_api_calls REFERENCING OLD TABLE AS old_calls NEW TABLE AS new_calls FOR EACH STATEMENT EXECUTE FUNCTION engine_api_call_bins_keep();
