#!/bin/sh
# Only after draining and stopping every sender. See docs/deploy-updates.md.
set -eu
case "${PROJECT:?}" in
  *[!a-zA-Z0-9_.-]*|-*) echo "Invalid PROJECT" >&2; exit 1 ;;
esac

ssh -T -- "${SSH_TO_SERVER:?}" "docker exec -i $PROJECT-db sh -c \
  'exec psql -X -v ON_ERROR_STOP=1 -U \"\$POSTGRES_USER\" -d \"\$POSTGRES_DB\"'" <<'SQL'
UPDATE subscriber_sends AS s
SET recipients = ARRAY(
  SELECT unnest(s.recipients)
  UNION
  SELECT r.mark FROM subscriber_send_recipients AS r
  WHERE (r.list_id, r.issue) = (s.list_id, s.issue)
)
WHERE EXISTS (
  SELECT FROM subscriber_send_recipients AS r
  WHERE (r.list_id, r.issue) = (s.list_id, s.issue)
);
SQL
deno task deploy "$@"
