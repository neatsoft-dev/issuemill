-- spy4x/ringmaster#182: the daily report's push (docs/engine-report.md) is recorded as kind 4,
-- `PushKind.Digest` in libs/server/engine-pushes/push.ts. It is no good news, so the good-news cap
-- of a day never holds it back.

ALTER TABLE pushes DROP CONSTRAINT pushes_kind_check;
ALTER TABLE pushes ADD CONSTRAINT pushes_kind_check CHECK (kind BETWEEN 1 AND 4);
