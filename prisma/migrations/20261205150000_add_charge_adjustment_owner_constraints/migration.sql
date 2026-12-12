BEGIN;

LOCK TABLE "Patient", "Charge", "ChargeAdjustment"
  IN SHARE ROW EXCLUSIVE MODE;

-- Do not repair adjustments if ownership changed after aggregate preflight.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM "ChargeAdjustment" AS adjustment
    LEFT JOIN "Patient" AS patient ON patient."id" = adjustment."patientId"
    LEFT JOIN "Charge" AS charge ON charge."id" = adjustment."chargeId"
    WHERE patient."id" IS NULL
       OR patient."practiceId" IS DISTINCT FROM adjustment."practiceId"
       OR charge."id" IS NULL
       OR charge."practiceId" IS DISTINCT FROM adjustment."practiceId"
       OR charge."patientId" IS DISTINCT FROM adjustment."patientId"
  ) THEN
    RAISE EXCEPTION 'ChargeAdjustment ownership preflight failed; no records were modified';
  END IF;
END $$;

ALTER TABLE "ChargeAdjustment"
  DROP CONSTRAINT "ChargeAdjustment_patientId_fkey",
  DROP CONSTRAINT "ChargeAdjustment_chargeId_fkey";

ALTER TABLE "ChargeAdjustment"
  ADD CONSTRAINT "ChargeAdjustment_patientId_practiceId_fkey"
    FOREIGN KEY ("patientId", "practiceId")
    REFERENCES "Patient"("id", "practiceId")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "ChargeAdjustment_chargeId_practiceId_patientId_fkey"
    FOREIGN KEY ("chargeId", "practiceId", "patientId")
    REFERENCES "Charge"("id", "practiceId", "patientId")
    ON DELETE RESTRICT ON UPDATE CASCADE;

COMMIT;
