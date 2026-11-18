-- spy4x/ringmaster#421 and #439 changed the old engine's `load_holds`: a hold now names the signal
-- that held the tick (`cpu-pressure`, `ci-pending`, or `load` on rows from before the signals), its
-- value and limit, and the finishing runs the held tick still started. The old file rebuilt the
-- table and dropped `cpus`, so the mirror refills every row on its next pass.
TRUNCATE engine_load_holds;
ALTER TABLE engine_load_holds DROP COLUMN load;
ALTER TABLE engine_load_holds DROP COLUMN cpus;
ALTER TABLE engine_load_holds ADD COLUMN signal TEXT NOT NULL;
ALTER TABLE engine_load_holds ADD COLUMN value FLOAT8 NOT NULL;
ALTER TABLE engine_load_holds ADD COLUMN lim FLOAT8;
ALTER TABLE engine_load_holds ADD COLUMN let_through JSONB;
