-- Fail closed if ownership changed since the aggregate preflight.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM "Payment" AS payment
    LEFT JOIN "Practice" AS practice ON practice."id" = payment."practiceId"
    LEFT JOIN "Patient" AS patient ON patient."id" = payment."patientId"
    LEFT JOIN "User" AS creator ON creator."id" = payment."createdById"
    LEFT JOIN "User" AS reviewer ON reviewer."id" = payment."reviewedById"
    LEFT JOIN "User" AS poster ON poster."id" = payment."postedById"
    WHERE practice."id" IS NULL
       OR patient."id" IS NULL
       OR patient."practiceId" IS DISTINCT FROM payment."practiceId"
       OR creator."practiceId" IS DISTINCT FROM payment."practiceId"
       OR (payment."reviewedById" IS NOT NULL AND reviewer."practiceId" IS DISTINCT FROM payment."practiceId")
       OR (payment."postedById" IS NOT NULL AND poster."practiceId" IS DISTINCT FROM payment."practiceId")
  ) OR EXISTS (
    SELECT 1
    FROM "Charge" AS charge
    LEFT JOIN "Practice" AS practice ON practice."id" = charge."practiceId"
    LEFT JOIN "ClinicalEncounter" AS encounter ON encounter."id" = charge."encounterId"
    LEFT JOIN "Patient" AS patient ON patient."id" = charge."patientId"
    LEFT JOIN "Provider" AS provider ON provider."id" = charge."providerId"
    LEFT JOIN "FeeSchedule" AS fee_schedule ON fee_schedule."id" = charge."feeScheduleId"
    LEFT JOIN "User" AS creator ON creator."id" = charge."createdById"
    LEFT JOIN "User" AS reviewer ON reviewer."id" = charge."reviewedById"
    LEFT JOIN "User" AS poster ON poster."id" = charge."postedById"
    LEFT JOIN "User" AS voider ON voider."id" = charge."voidedById"
    WHERE practice."id" IS NULL
       OR encounter."id" IS NULL
       OR charge."practiceId" IS DISTINCT FROM encounter."practiceId"
       OR charge."patientId" IS DISTINCT FROM encounter."patientId"
       OR charge."providerId" IS DISTINCT FROM encounter."providerId"
       OR patient."id" IS NULL
       OR charge."practiceId" IS DISTINCT FROM patient."practiceId"
       OR provider."id" IS NULL
       OR charge."practiceId" IS DISTINCT FROM provider."practiceId"
       OR (charge."feeScheduleId" IS NOT NULL AND (fee_schedule."id" IS NULL OR charge."practiceId" IS DISTINCT FROM fee_schedule."practiceId"))
       OR creator."practiceId" IS DISTINCT FROM charge."practiceId"
       OR (charge."reviewedById" IS NOT NULL AND reviewer."practiceId" IS DISTINCT FROM charge."practiceId")
       OR (charge."postedById" IS NOT NULL AND poster."practiceId" IS DISTINCT FROM charge."practiceId")
       OR (charge."voidedById" IS NOT NULL AND voider."practiceId" IS DISTINCT FROM charge."practiceId")
  ) THEN
    RAISE EXCEPTION 'Payment or charge has inconsistent practice ownership';
  END IF;
END $$;

-- Composite targets. Existing Payment and Charge currency-aware targets from
-- Phase 2B, and Patient/Provider targets from Phase 2A, remain unchanged.
CREATE UNIQUE INDEX "User_id_practiceId_key"
  ON "User"("id", "practiceId");

CREATE UNIQUE INDEX "FeeSchedule_id_practiceId_key"
  ON "FeeSchedule"("id", "practiceId");

CREATE UNIQUE INDEX "ClinicalEncounter_id_practiceId_patientId_providerId_key"
  ON "ClinicalEncounter"("id", "practiceId", "patientId", "providerId");

-- Prisma requires an exact unique target for the one-to-one Charge relation.
-- encounterId remains unique by its existing index.
CREATE UNIQUE INDEX "Charge_encounterId_practiceId_patientId_providerId_key"
  ON "Charge"("encounterId", "practiceId", "patientId", "providerId");

-- Replace scalar references with same-practice references.
ALTER TABLE "Payment"
  DROP CONSTRAINT "Payment_patientId_fkey",
  DROP CONSTRAINT "Payment_createdById_fkey",
  DROP CONSTRAINT "Payment_reviewedById_fkey",
  DROP CONSTRAINT "Payment_postedById_fkey";

ALTER TABLE "Charge"
  DROP CONSTRAINT "Charge_encounterId_fkey",
  DROP CONSTRAINT "Charge_patientId_fkey",
  DROP CONSTRAINT "Charge_providerId_fkey",
  DROP CONSTRAINT "Charge_feeScheduleId_fkey",
  DROP CONSTRAINT "Charge_createdById_fkey",
  DROP CONSTRAINT "Charge_reviewedById_fkey",
  DROP CONSTRAINT "Charge_postedById_fkey",
  DROP CONSTRAINT "Charge_voidedById_fkey";

ALTER TABLE "Payment"
  ADD CONSTRAINT "Payment_patientId_practiceId_fkey"
    FOREIGN KEY ("patientId", "practiceId")
    REFERENCES "Patient"("id", "practiceId")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "Payment_createdById_practiceId_fkey"
    FOREIGN KEY ("createdById", "practiceId")
    REFERENCES "User"("id", "practiceId")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "Payment_reviewedById_practiceId_fkey"
    FOREIGN KEY ("reviewedById", "practiceId")
    REFERENCES "User"("id", "practiceId")
    ON DELETE SET NULL ("reviewedById") ON UPDATE CASCADE,
  ADD CONSTRAINT "Payment_postedById_practiceId_fkey"
    FOREIGN KEY ("postedById", "practiceId")
    REFERENCES "User"("id", "practiceId")
    ON DELETE SET NULL ("postedById") ON UPDATE CASCADE;

ALTER TABLE "Charge"
  ADD CONSTRAINT "Charge_encounterId_practiceId_patientId_providerId_fkey"
    FOREIGN KEY ("encounterId", "practiceId", "patientId", "providerId")
    REFERENCES "ClinicalEncounter"("id", "practiceId", "patientId", "providerId")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "Charge_patientId_practiceId_fkey"
    FOREIGN KEY ("patientId", "practiceId")
    REFERENCES "Patient"("id", "practiceId")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "Charge_providerId_practiceId_fkey"
    FOREIGN KEY ("providerId", "practiceId")
    REFERENCES "Provider"("id", "practiceId")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "Charge_feeScheduleId_practiceId_fkey"
    FOREIGN KEY ("feeScheduleId", "practiceId")
    REFERENCES "FeeSchedule"("id", "practiceId")
    ON DELETE SET NULL ("feeScheduleId") ON UPDATE CASCADE,
  ADD CONSTRAINT "Charge_createdById_practiceId_fkey"
    FOREIGN KEY ("createdById", "practiceId")
    REFERENCES "User"("id", "practiceId")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "Charge_reviewedById_practiceId_fkey"
    FOREIGN KEY ("reviewedById", "practiceId")
    REFERENCES "User"("id", "practiceId")
    ON DELETE SET NULL ("reviewedById") ON UPDATE CASCADE,
  ADD CONSTRAINT "Charge_postedById_practiceId_fkey"
    FOREIGN KEY ("postedById", "practiceId")
    REFERENCES "User"("id", "practiceId")
    ON DELETE SET NULL ("postedById") ON UPDATE CASCADE,
  ADD CONSTRAINT "Charge_voidedById_practiceId_fkey"
    FOREIGN KEY ("voidedById", "practiceId")
    REFERENCES "User"("id", "practiceId")
    ON DELETE SET NULL ("voidedById") ON UPDATE CASCADE;
