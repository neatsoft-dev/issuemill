-- spy4x/issuemill#2584: every waiting item shows since when it waits. updated_at does not say it,
-- since every writer of the row moves it. NULL while the item does not wait (status 2).
ALTER TABLE queue_items ADD COLUMN IF NOT EXISTS waiting_since TIMESTAMPTZ(3);

-- Before the trigger, which would otherwise keep the column's NULL over this.
UPDATE queue_items SET waiting_since = updated_at WHERE status = 2;

-- Sets waiting_since for every writer, whatever the statement passed for it. A new wait is an item
-- that starts to wait, or a waiting one that waits on something else.
CREATE OR REPLACE FUNCTION queue_items_waiting_since_keep() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.status <> 2 THEN
        NEW.waiting_since := NULL;
    ELSIF TG_OP = 'INSERT' OR OLD.status <> 2 OR NEW.waits_on IS DISTINCT FROM OLD.waits_on THEN
        NEW.waiting_since := NEW.updated_at;
    ELSE
        NEW.waiting_since := OLD.waiting_since;
    END IF;
    RETURN NEW;
END;
$$;

CREATE OR REPLACE TRIGGER queue_items_waiting_since
    BEFORE INSERT OR UPDATE ON queue_items
    FOR EACH ROW EXECUTE FUNCTION queue_items_waiting_since_keep();
