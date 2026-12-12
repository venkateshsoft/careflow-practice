BEGIN;

-- Block concurrent writes while validating and materializing claim-line ownership.
LOCK TABLE "Practice", "Patient", "InsurancePayer", "InsuranceClaim",
  "Charge", "ChargeLine", "InsuranceClaimLine"
  IN SHARE ROW EXCLUSIVE MODE;

-- Fail closed rather than repairing any inconsistent parent mapping.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM "InsuranceClaim" AS claim
    LEFT JOIN "Practice" AS practice ON practice."id" = claim."practiceId"
    LEFT JOIN "Patient" AS patient ON patient."id" = claim."patientId"
    LEFT JOIN "InsurancePayer" AS payer ON payer."id" = claim."payerId"
    WHERE practice."id" IS NULL
       OR patient."id" IS NULL
       OR payer."id" IS NULL
       OR patient."practiceId" IS DISTINCT FROM claim."practiceId"
       OR payer."practiceId" IS DISTINCT FROM claim."practiceId"
  ) OR EXISTS (
    SELECT 1
    FROM "InsuranceClaimLine" AS claim_line
    LEFT JOIN "InsuranceClaim" AS claim ON claim."id" = claim_line."claimId"
    LEFT JOIN "ChargeLine" AS charge_line ON charge_line."id" = claim_line."chargeLineId"
    LEFT JOIN "Charge" AS charge ON charge."id" = charge_line."chargeId"
    WHERE claim."id" IS NULL
       OR charge_line."id" IS NULL
       OR charge."id" IS NULL
       OR claim."practiceId" IS DISTINCT FROM charge."practiceId"
       OR claim."patientId" IS DISTINCT FROM charge."patientId"
  ) THEN
    RAISE EXCEPTION 'Insurance claim ownership preflight failed';
  END IF;
END $$;

-- Materialize the validated parent tuple required for composite foreign keys.
ALTER TABLE "InsuranceClaimLine"
  ADD COLUMN "chargeId" TEXT,
  ADD COLUMN "practiceId" TEXT,
  ADD COLUMN "patientId" TEXT;

UPDATE "InsuranceClaimLine" AS claim_line
SET "chargeId" = charge_line."chargeId",
    "practiceId" = claim."practiceId",
    "patientId" = claim."patientId"
FROM "InsuranceClaim" AS claim, "ChargeLine" AS charge_line
WHERE claim."id" = claim_line."claimId"
  AND charge_line."id" = claim_line."chargeLineId";

ALTER TABLE "InsuranceClaimLine"
  ALTER COLUMN "chargeId" SET NOT NULL,
  ALTER COLUMN "practiceId" SET NOT NULL,
  ALTER COLUMN "patientId" SET NOT NULL;

-- Exact unique targets for Prisma composite relations.
CREATE UNIQUE INDEX "InsurancePayer_id_practiceId_key"
  ON "InsurancePayer"("id", "practiceId");

CREATE UNIQUE INDEX "InsuranceClaim_id_practiceId_patientId_key"
  ON "InsuranceClaim"("id", "practiceId", "patientId");

CREATE UNIQUE INDEX "Charge_id_practiceId_patientId_key"
  ON "Charge"("id", "practiceId", "patientId");

CREATE UNIQUE INDEX "ChargeLine_id_chargeId_key"
  ON "ChargeLine"("id", "chargeId");

CREATE INDEX "InsuranceClaimLine_chargeId_practiceId_patientId_idx"
  ON "InsuranceClaimLine"("chargeId", "practiceId", "patientId");

-- Replace simple tenant-unaware claim relations; keep the same RESTRICT behavior.
ALTER TABLE "InsuranceClaim"
  DROP CONSTRAINT "InsuranceClaim_patientId_fkey",
  DROP CONSTRAINT "InsuranceClaim_payerId_fkey";

ALTER TABLE "InsuranceClaimLine"
  DROP CONSTRAINT "InsuranceClaimLine_claimId_fkey",
  DROP CONSTRAINT "InsuranceClaimLine_chargeLineId_fkey";

ALTER TABLE "InsuranceClaim"
  ADD CONSTRAINT "InsuranceClaim_patientId_practiceId_fkey"
    FOREIGN KEY ("patientId", "practiceId")
    REFERENCES "Patient"("id", "practiceId")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "InsuranceClaim_payerId_practiceId_fkey"
    FOREIGN KEY ("payerId", "practiceId")
    REFERENCES "InsurancePayer"("id", "practiceId")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "InsuranceClaimLine"
  ADD CONSTRAINT "InsuranceClaimLine_claimId_practiceId_patientId_fkey"
    FOREIGN KEY ("claimId", "practiceId", "patientId")
    REFERENCES "InsuranceClaim"("id", "practiceId", "patientId")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "InsuranceClaimLine_chargeId_practiceId_patientId_fkey"
    FOREIGN KEY ("chargeId", "practiceId", "patientId")
    REFERENCES "Charge"("id", "practiceId", "patientId")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "InsuranceClaimLine_chargeLineId_chargeId_fkey"
    FOREIGN KEY ("chargeLineId", "chargeId")
    REFERENCES "ChargeLine"("id", "chargeId")
    ON DELETE RESTRICT ON UPDATE CASCADE;

COMMIT;
