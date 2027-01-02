CREATE TABLE catalog_ai_quota (
  principal text NOT NULL,
  period text NOT NULL,
  used bigint DEFAULT 0 NOT NULL,
  CONSTRAINT catalog_ai_quota_pkey PRIMARY KEY (principal, period)
);
