BEGIN;

-- Invalidate all sessions issued before password authentication.
DELETE FROM "Session";

-- New application versions explicitly issue authVersion 2 sessions. Old
-- application clients omit this column, receive 0, and are rejected by the
-- constraint so rollback cannot silently issue passwordless sessions.
ALTER TABLE "Session"
  ADD COLUMN "authVersion" INTEGER NOT NULL DEFAULT 0;

ALTER TABLE "Session"
  ADD CONSTRAINT "Session_authVersion_password_cutover_check"
  CHECK ("authVersion" = 2);

COMMIT;
