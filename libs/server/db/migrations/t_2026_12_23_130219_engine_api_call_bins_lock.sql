-- spy4x/issuemill#1300: two transactions writing the same session's API calls in opposite
-- statement order could deadlock on the rows of engine_api_call_bins, and a write that fired no
-- triggers left the rollup wrong with no repair.

-- Queues the writers of engine_api_calls: each holds one lock for the whole rollup until it ends.
-- Taken before the statement, since after it the statement holds its call rows, and two writers of
-- one message_id would wait for each other. One lock, not one per session: a transaction writing
-- several sessions could take those in opposite orders, and this trigger sees no rows. The key
-- names the schema because an advisory lock spans the database, which integration tests share.
-- TRUNCATE needs none: its table lock already excludes every writer.
CREATE OR REPLACE FUNCTION engine_api_call_bins_lock() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    PERFORM pg_advisory_xact_lock(
        hashtextextended('engine_api_call_bins:' || TG_TABLE_SCHEMA, 0));
    RETURN NULL;
END;
$$;

CREATE OR REPLACE TRIGGER engine_api_calls_bins_lock
    BEFORE INSERT OR UPDATE OR DELETE ON engine_api_calls
    FOR EACH STATEMENT EXECUTE FUNCTION engine_api_call_bins_lock();

-- Recounts the rollup from the calls. The table lock waits for open writers and holds off new
-- ones and a second rebuild, while readers go on; DELETE rather than TRUNCATE, so they read the
-- old bins until this commits. No advisory lock: with the table lock it could only deadlock.
CREATE OR REPLACE FUNCTION engine_api_call_bins_rebuild() RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
    LOCK TABLE engine_api_calls IN SHARE ROW EXCLUSIVE MODE;
    DELETE FROM engine_api_call_bins;
    INSERT INTO engine_api_call_bins (session_id, bin, calls, micros)
    SELECT session_id, engine_api_call_bin(at), COUNT(*), SUM(COALESCE(cost_micros, 0))
    FROM engine_api_calls GROUP BY 1, 2;
END;
$$;
