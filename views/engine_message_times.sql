CREATE VIEW engine_message_times AS
 SELECT engine_messages.session_id,
    engine_messages.at
   FROM engine_messages
UNION ALL
 SELECT engine_expired_messages.session_id,
    engine_expired_messages.at
   FROM engine_expired_messages;
