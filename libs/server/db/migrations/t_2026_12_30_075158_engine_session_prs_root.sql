CREATE INDEX engine_session_prs_root_idx ON engine_session_prs (split_part(session_id, ':', 1));
