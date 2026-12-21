-- spy4x/issuemill#1717: a run its provider refused at the sign-in holds its account for an hour,
-- marked so the screens say "sign in again", not "usage limit" (docs/engine-queue.md, "A refusal
-- at the usage limit").
ALTER TABLE engine_account_holds
    ADD COLUMN sign_in BOOLEAN NOT NULL DEFAULT false;
