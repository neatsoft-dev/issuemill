-- The releases each queue item waits on: a JSON list of { "source", "after" }, `source` naming a
-- queue_releases row by its merged PR and `after` being this item's own step. An issue may make a
-- second release, and two issues may name one release PR, so queue_releases.issue cannot say this.
ALTER TABLE queue_items ADD COLUMN releases JSONB;

-- Items waiting right now get the rows of their issue's newest landing, which one pass inserted
-- with one created_at.
UPDATE queue_items AS i SET releases = (
  SELECT jsonb_agg(jsonb_build_object('source', r.source, 'after', r.after) ORDER BY r.id)
    FROM queue_releases r
   WHERE r.issue = i.issue
     AND r.created_at = (SELECT max(n.created_at) FROM queue_releases n WHERE n.issue = i.issue)
)
 WHERE i.status = 1 AND i.reason = 'its PRs merged; the tick cuts its release';
