-- When a release's lost tag webhook was last asked for again, so a try follows the last by 10 minutes.
ALTER TABLE queue_releases ADD COLUMN resend_tried_at TIMESTAMPTZ(3);
