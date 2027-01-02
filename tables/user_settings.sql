CREATE TABLE user_settings (
  user_id integer NOT NULL,
  selected_group_id uuid,
  version integer DEFAULT 1 NOT NULL,
  updated_at timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  CONSTRAINT user_settings_pkey PRIMARY KEY (user_id),
  CONSTRAINT user_settings_version_check CHECK ((version >= 1))
);

CREATE INDEX idx_user_settings_selected_group ON user_settings USING btree (selected_group_id) WHERE selected_group_id IS NOT NULL;

ALTER TABLE user_settings ADD CONSTRAINT user_settings_selected_group_id_fkey FOREIGN KEY (selected_group_id) REFERENCES groups(id) ON DELETE SET NULL;
ALTER TABLE user_settings ADD CONSTRAINT user_settings_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;

COMMENT ON COLUMN user_settings.version IS 'Grows by one with every change of the selection. Not the sequence of a hint: the selection hint is sent by GroupSelectedEvent from the handler.';
