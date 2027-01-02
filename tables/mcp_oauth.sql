CREATE TABLE mcp_oauth (
  kind text NOT NULL,
  key text NOT NULL,
  payload text NOT NULL,
  expires_at bigint NOT NULL,
  grant_id text,
  CONSTRAINT mcp_oauth_pkey PRIMARY KEY (kind, key)
);

CREATE INDEX mcp_oauth_expiry ON mcp_oauth USING btree (expires_at);
CREATE INDEX mcp_oauth_grant ON mcp_oauth USING btree (grant_id) WHERE grant_id IS NOT NULL;
