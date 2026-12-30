-- Runs can expire before their first import. A UUID can reappear without a source session.
CREATE TABLE engine_expired_transcripts (
    id TEXT PRIMARY KEY
);

CREATE TABLE engine_expired_messages (
    uuid TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    at TIMESTAMPTZ(3) NOT NULL
);

CREATE INDEX engine_expired_messages_by_session ON engine_expired_messages (session_id, at);

CREATE VIEW engine_message_times AS
SELECT session_id, at FROM engine_messages
UNION ALL
SELECT session_id, at FROM engine_expired_messages;

CREATE OR REPLACE VIEW v_stalls AS
SELECT g.session_id, g.from_at, g.to_at, g.gap_sec, k.kind FROM (
  SELECT session_id, LAG(at) OVER w AS from_at, at AS to_at,
    engine_round((engine_julianday(at) - engine_julianday(LAG(at) OVER w)) * 86400) AS gap_sec
  FROM engine_message_times WINDOW w AS (PARTITION BY session_id ORDER BY at)) g
JOIN v_session_kind k ON k.id = g.session_id
WHERE g.gap_sec >= 600 ORDER BY g.gap_sec DESC;
