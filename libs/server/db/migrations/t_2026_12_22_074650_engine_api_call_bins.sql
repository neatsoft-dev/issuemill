-- spy4x/issuemill#1265: the overview's daily spend (libs/server/engine-overview/daily.ts) summed
-- every API call of its 30 days, nearly all the calls there are, and took about a second. It reads
-- this rollup instead: the calls and micros of each session per 15-minute bin of `at`. Every zone's
-- offset is a multiple of 15 minutes, so a bin never straddles a local midnight and
-- engine_local_day(bin) is the day of each of its calls. `calls` keeps a bin whose calls are all
-- unpriced, so its day still gets a 0 as v_daily_spend gives it; a bin goes when its calls reach 0.
CREATE TABLE IF NOT EXISTS engine_api_call_bins (
    session_id TEXT NOT NULL,
    bin TIMESTAMPTZ NOT NULL,
    calls INT8 NOT NULL,
    micros INT8 NOT NULL,
    PRIMARY KEY (session_id, bin)
);

CREATE INDEX IF NOT EXISTS engine_api_call_bins_by_bin ON engine_api_call_bins (bin);

-- The 15-minute bin of a call at `at`, the one place that names the width.
CREATE OR REPLACE FUNCTION engine_api_call_bin(at TIMESTAMPTZ) RETURNS TIMESTAMPTZ
LANGUAGE sql IMMUTABLE PARALLEL SAFE
RETURN date_bin('15 minutes', at, TIMESTAMPTZ '2000-01-01 00:00Z');

-- Keeps engine_api_call_bins equal to engine_api_calls for every writer: the importer's and the
-- mirror's upserts (which can change a call's session, time or cost), the mirror's deletes and
-- the demo wipe's TRUNCATE. Statement-level, so a 2,000-row upsert costs one grouped write. Each
-- write groups its changes by key, since one statement may not touch a row twice, and takes them
-- in key order. That order holds within one firing only: an upsert that both inserts and updates
-- fires two triggers, so two such upserts at once can deadlock on shared bins, and Postgres rolls
-- one back whole. The importer's advisory lock (engine-import/import.ts) runs one pass at a time.
CREATE OR REPLACE FUNCTION engine_api_call_bins_keep() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'TRUNCATE' THEN
        DELETE FROM engine_api_call_bins;
        RETURN NULL;
    ELSIF TG_OP = 'INSERT' THEN
        INSERT INTO engine_api_call_bins AS b (session_id, bin, calls, micros)
        SELECT session_id, engine_api_call_bin(at), COUNT(*), SUM(COALESCE(cost_micros, 0))
        FROM new_calls GROUP BY 1, 2 ORDER BY 1, 2
        ON CONFLICT (session_id, bin) DO UPDATE
        SET calls = b.calls + excluded.calls, micros = b.micros + excluded.micros;
        RETURN NULL;
    ELSIF TG_OP = 'UPDATE' THEN
        -- The old rows out and the new ones in; a bin the update leaves as it was is not written.
        INSERT INTO engine_api_call_bins AS b (session_id, bin, calls, micros)
        SELECT session_id, bin, SUM(calls), SUM(micros) FROM (
            SELECT session_id, engine_api_call_bin(at) AS bin, -1 AS calls,
                -COALESCE(cost_micros, 0) AS micros
            FROM old_calls
            UNION ALL
            SELECT session_id, engine_api_call_bin(at), 1, COALESCE(cost_micros, 0)
            FROM new_calls
        ) c
        GROUP BY 1, 2 HAVING SUM(calls) <> 0 OR SUM(micros) <> 0 ORDER BY 1, 2
        ON CONFLICT (session_id, bin) DO UPDATE
        SET calls = b.calls + excluded.calls, micros = b.micros + excluded.micros;
    ELSE
        INSERT INTO engine_api_call_bins AS b (session_id, bin, calls, micros)
        SELECT session_id, engine_api_call_bin(at), -COUNT(*), -SUM(COALESCE(cost_micros, 0))
        FROM old_calls GROUP BY 1, 2 ORDER BY 1, 2
        ON CONFLICT (session_id, bin) DO UPDATE
        SET calls = b.calls + excluded.calls, micros = b.micros + excluded.micros;
    END IF;
    -- Only a bin that lost calls can have none left.
    DELETE FROM engine_api_call_bins b
    USING (SELECT DISTINCT session_id, engine_api_call_bin(at) AS bin FROM old_calls) o
    WHERE b.session_id = o.session_id AND b.bin = o.bin AND b.calls = 0;
    RETURN NULL;
END;
$$;

-- A trigger with transition tables takes one event, hence one trigger per event.
CREATE OR REPLACE TRIGGER engine_api_calls_bins_insert
    AFTER INSERT ON engine_api_calls REFERENCING NEW TABLE AS new_calls
    FOR EACH STATEMENT EXECUTE FUNCTION engine_api_call_bins_keep();

CREATE OR REPLACE TRIGGER engine_api_calls_bins_update
    AFTER UPDATE ON engine_api_calls REFERENCING OLD TABLE AS old_calls NEW TABLE AS new_calls
    FOR EACH STATEMENT EXECUTE FUNCTION engine_api_call_bins_keep();

CREATE OR REPLACE TRIGGER engine_api_calls_bins_delete
    AFTER DELETE ON engine_api_calls REFERENCING OLD TABLE AS old_calls
    FOR EACH STATEMENT EXECUTE FUNCTION engine_api_call_bins_keep();

CREATE OR REPLACE TRIGGER engine_api_calls_bins_truncate
    AFTER TRUNCATE ON engine_api_calls
    FOR EACH STATEMENT EXECUTE FUNCTION engine_api_call_bins_keep();

-- The calls already there. Emptied first, so a rerun on a half-applied database counts each call
-- once; the triggers above already block writes to engine_api_calls until this commits.
TRUNCATE engine_api_call_bins;
INSERT INTO engine_api_call_bins (session_id, bin, calls, micros)
SELECT session_id, engine_api_call_bin(at), COUNT(*), SUM(COALESCE(cost_micros, 0))
FROM engine_api_calls GROUP BY 1, 2;
