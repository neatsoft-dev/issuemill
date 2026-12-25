-- spy4x/issuemill#2272: a blocked row under "Needs you" dated itself from updated_at, which every
-- writer of the row moves, so it turned into a new row while its block had not changed. This
-- column is when the block began: NULL while the item is not blocked (status 5).
ALTER TABLE queue_items ADD COLUMN IF NOT EXISTS blocked_at TIMESTAMPTZ(3);

-- Before the trigger, which would otherwise keep the column's NULL over this.
UPDATE queue_items SET blocked_at = updated_at WHERE status = 5;

-- Sets blocked_at for every writer, whatever the statement passed for it. A new block is an item
-- that becomes blocked, or a later write that gives a blocked one another reason. A reason changed
-- at the same updated_at (a refused approval asked again) stays the same block.
CREATE OR REPLACE FUNCTION queue_items_blocked_at_keep() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.status <> 5 THEN
        NEW.blocked_at := NULL;
    ELSIF TG_OP = 'INSERT' OR OLD.status <> 5 THEN
        NEW.blocked_at := NEW.updated_at;
    ELSIF NEW.reason IS DISTINCT FROM OLD.reason AND NEW.updated_at <> OLD.updated_at THEN
        NEW.blocked_at := NEW.updated_at;
    ELSE
        NEW.blocked_at := OLD.blocked_at;
    END IF;
    RETURN NEW;
END;
$$;

CREATE OR REPLACE TRIGGER queue_items_blocked_at
    BEFORE INSERT OR UPDATE ON queue_items
    FOR EACH ROW EXECUTE FUNCTION queue_items_blocked_at_keep();
