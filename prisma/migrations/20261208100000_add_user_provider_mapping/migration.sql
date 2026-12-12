BEGIN;

ALTER TABLE "User"
  ADD COLUMN "providerId" TEXT;

CREATE INDEX "User_providerId_practiceId_idx"
  ON "User"("providerId", "practiceId");

ALTER TABLE "User"
  ADD CONSTRAINT "User_providerId_practiceId_fkey"
  FOREIGN KEY ("providerId", "practiceId")
  REFERENCES "Provider"("id", "practiceId")
  ON DELETE RESTRICT ON UPDATE CASCADE;

-- Fail the migration if the existing synthetic Morgan identity cannot be
-- mapped exactly to its same-practice provider profile.
DO $$
DECLARE
  identity_count INTEGER;
  account_practice_id TEXT;
  provider_practice_id TEXT;
  updated_rows INTEGER;
BEGIN
  SELECT count(*)
    INTO identity_count
    FROM "User"
    WHERE "id" = 'demo-provider'
       OR "email" = 'provider@careflow.demo';

  IF identity_count <> 1 THEN
    RAISE EXCEPTION 'Expected exactly one existing Morgan demo account; found %', identity_count;
  END IF;

  SELECT "practiceId"
    INTO account_practice_id
    FROM "User"
    WHERE "id" = 'demo-provider'
      AND "email" = 'provider@careflow.demo'
      AND "role"::text = 'PROVIDER';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Existing Morgan demo account identity or role does not match';
  END IF;

  SELECT "practiceId"
    INTO provider_practice_id
    FROM "Provider"
    WHERE "id" = 'demo-provider-profile';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Expected Morgan provider profile is missing';
  END IF;

  IF account_practice_id IS DISTINCT FROM provider_practice_id THEN
    RAISE EXCEPTION 'Morgan account and provider profile belong to different practices';
  END IF;

  UPDATE "User"
    SET "providerId" = 'demo-provider-profile'
    WHERE "id" = 'demo-provider'
      AND "email" = 'provider@careflow.demo'
      AND "role"::text = 'PROVIDER'
      AND "practiceId" = account_practice_id;

  GET DIAGNOSTICS updated_rows = ROW_COUNT;
  IF updated_rows <> 1 THEN
    RAISE EXCEPTION 'Morgan provider mapping backfill affected % rows', updated_rows;
  END IF;
END $$;

COMMIT;
