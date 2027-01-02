-- Durable rules carried over from the removed schema snapshot.

COMMENT ON COLUMN user_push_tokens.endpoint IS
    'Limits from PUSH_SUBSCRIPTION_LIMITS (@spy4x/platform/model). Must never get a btree index: 2048 characters can be 8192 bytes, past what a btree index row holds.';

COMMENT ON COLUMN user_push_tokens.session_id IS
    'Session that stored the row, so ending that session removes it. No foreign key: some steps delete the session before removing its rows.';

COMMENT ON COLUMN user_settings.version IS
    'Grows by one with every change of the selection. Not the sequence of a hint: the selection hint is sent by GroupSelectedEvent from the handler.';

COMMENT ON VIEW v_restarted_heads IS
    'How each restarted head ended, for the retro (docs/engine-lessons.md), without refused restarts. The retro role reads this view, not ci_red_heads.';
