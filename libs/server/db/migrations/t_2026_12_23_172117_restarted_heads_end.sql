-- How a restarted head's checks ended, for the retro (docs/engine-lessons.md).
ALTER TABLE ci_red_heads ADD COLUMN ended_at TIMESTAMPTZ(3), ADD COLUMN green BOOLEAN;

CREATE VIEW v_restarted_heads WITH (security_barrier) AS
SELECT pr, head, at AS restarted_at, ended_at, green FROM ci_red_heads h
WHERE act = 1 AND NOT EXISTS (
    SELECT 1 FROM ci_red_heads refused
    WHERE refused.pr = h.pr AND refused.head = h.head AND refused.act = 3
);
