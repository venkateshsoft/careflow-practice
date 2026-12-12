BEGIN;

LOCK TABLE "Practice", "User", "Patient", "InsurancePayer", "InsuranceClaim",
  "InsuranceClaimLine", "Charge", "ChargeLine", "Payment", "PaymentAllocation",
  "ChargeAdjustment", "EraImport", "EraClaim", "EraServiceLine", "EraAdjustment",
  "EraException", "EraPostingBatch", "EraPostingReversal", "EraPostingClaim",
  "EraPostingItem"
  IN SHARE ROW EXCLUSIVE MODE;

-- Fail closed if any of the previously reviewed ERA/posting relationships
-- changed since the read-only preflight. This check does not repair records.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "EraImport" i
    LEFT JOIN "Practice" p ON p."id" = i."practiceId"
    LEFT JOIN "User" u ON u."id" = i."importedById"
    LEFT JOIN "InsurancePayer" py ON py."id" = i."payerId"
    WHERE p."id" IS NULL OR u."practiceId" IS DISTINCT FROM i."practiceId"
      OR (i."payerId" IS NOT NULL AND py."practiceId" IS DISTINCT FROM i."practiceId")
  ) OR EXISTS (
    SELECT 1 FROM "EraClaim" ec
    JOIN "EraImport" i ON i."id" = ec."eraImportId"
    LEFT JOIN "Patient" p ON p."id" = ec."patientId"
    LEFT JOIN "InsuranceClaim" c ON c."id" = ec."insuranceClaimId"
    WHERE (ec."patientId" IS NOT NULL AND p."practiceId" IS DISTINCT FROM i."practiceId")
      OR (ec."insuranceClaimId" IS NOT NULL AND
          (c."practiceId" IS DISTINCT FROM i."practiceId" OR c."patientId" IS DISTINCT FROM ec."patientId"))
  ) OR EXISTS (
    SELECT 1 FROM "EraServiceLine" sl
    JOIN "EraClaim" ec ON ec."id" = sl."eraClaimId"
    LEFT JOIN "InsuranceClaimLine" il ON il."id" = sl."insuranceClaimLineId"
    LEFT JOIN "ChargeLine" cl ON cl."id" = sl."chargeLineId"
    LEFT JOIN "Charge" c ON c."id" = cl."chargeId"
    WHERE (sl."insuranceClaimLineId" IS NOT NULL AND
           (il."id" IS NULL OR il."claimId" IS DISTINCT FROM ec."insuranceClaimId"
            OR il."practiceId" IS DISTINCT FROM (SELECT "practiceId" FROM "EraImport" WHERE "id" = ec."eraImportId")
            OR il."patientId" IS DISTINCT FROM ec."patientId"))
      OR (sl."chargeLineId" IS NOT NULL AND
          (cl."id" IS NULL OR c."id" IS NULL
           OR c."practiceId" IS DISTINCT FROM (SELECT "practiceId" FROM "EraImport" WHERE "id" = ec."eraImportId")
           OR c."patientId" IS DISTINCT FROM ec."patientId"))
      OR (sl."insuranceClaimLineId" IS NOT NULL AND sl."chargeLineId" IS NOT NULL AND il."chargeLineId" IS DISTINCT FROM sl."chargeLineId")
      OR ((sl."insuranceClaimLineId" IS NULL) IS DISTINCT FROM (sl."chargeLineId" IS NULL))
  ) OR EXISTS (
    SELECT 1 FROM "EraAdjustment" a
    LEFT JOIN "EraClaim" ec ON ec."id" = a."eraClaimId"
    LEFT JOIN "EraServiceLine" sl ON sl."id" = a."eraServiceLineId"
    WHERE ec."id" IS NULL OR (a."eraServiceLineId" IS NOT NULL AND sl."eraClaimId" IS DISTINCT FROM a."eraClaimId")
  ) OR EXISTS (
    SELECT 1 FROM "EraException" e
    LEFT JOIN "EraImport" i ON i."id" = e."eraImportId"
    LEFT JOIN "EraClaim" ec ON ec."id" = e."eraClaimId"
    LEFT JOIN "EraServiceLine" sl ON sl."id" = e."eraServiceLineId"
    LEFT JOIN "EraClaim" sl_claim ON sl_claim."id" = sl."eraClaimId"
    LEFT JOIN "User" u ON u."id" = e."resolvedById"
    WHERE i."id" IS NULL OR i."practiceId" IS DISTINCT FROM e."practiceId"
      OR (e."eraClaimId" IS NOT NULL AND (ec."eraImportId" IS DISTINCT FROM e."eraImportId" OR ec."eraImportId" IS NULL))
      OR (e."eraServiceLineId" IS NOT NULL AND (sl_claim."id" IS NULL OR sl_claim."eraImportId" IS DISTINCT FROM e."eraImportId"))
      OR (e."eraServiceLineId" IS NOT NULL AND e."eraClaimId" IS NOT NULL AND sl."eraClaimId" IS DISTINCT FROM e."eraClaimId")
      OR (e."resolvedById" IS NOT NULL AND u."practiceId" IS DISTINCT FROM e."practiceId")
  ) OR EXISTS (
    SELECT 1 FROM "EraPostingBatch" b
    LEFT JOIN "EraImport" i ON i."id" = b."eraImportId"
    LEFT JOIN "User" prep ON prep."id" = b."preparedById"
    LEFT JOIN "User" appr ON appr."id" = b."approvedById"
    LEFT JOIN "User" post ON post."id" = b."postedById"
    LEFT JOIN "User" rev ON rev."id" = b."reversedById"
    WHERE i."practiceId" IS DISTINCT FROM b."practiceId"
      OR i."currency" IS DISTINCT FROM b."currency"
      OR prep."practiceId" IS DISTINCT FROM b."practiceId"
      OR (b."approvedById" IS NOT NULL AND appr."practiceId" IS DISTINCT FROM b."practiceId")
      OR (b."postedById" IS NOT NULL AND post."practiceId" IS DISTINCT FROM b."practiceId")
      OR (b."reversedById" IS NOT NULL AND rev."practiceId" IS DISTINCT FROM b."practiceId")
  ) OR EXISTS (
    SELECT 1 FROM "EraPostingReversal" r
    LEFT JOIN "EraPostingBatch" b ON b."id" = r."batchId"
    LEFT JOIN "User" u ON u."id" = r."reversedById"
    WHERE b."practiceId" IS DISTINCT FROM r."practiceId" OR u."practiceId" IS DISTINCT FROM r."practiceId"
  ) OR EXISTS (
    SELECT 1 FROM "EraPostingClaim" pc
    LEFT JOIN "EraPostingBatch" b ON b."id" = pc."batchId"
    LEFT JOIN "EraClaim" ec ON ec."id" = pc."eraClaimId"
    LEFT JOIN "EraImport" i ON i."id" = ec."eraImportId"
    LEFT JOIN "Patient" p ON p."id" = pc."patientId"
    LEFT JOIN "InsuranceClaim" ic ON ic."id" = pc."insuranceClaimId"
    LEFT JOIN "Payment" pay ON pay."id" = pc."paymentId"
    WHERE b."practiceId" IS DISTINCT FROM i."practiceId"
      OR (pc."patientId" IS NOT NULL AND p."practiceId" IS DISTINCT FROM b."practiceId")
      OR (pc."insuranceClaimId" IS NOT NULL AND
          (ic."practiceId" IS DISTINCT FROM b."practiceId" OR ic."patientId" IS DISTINCT FROM pc."patientId"))
      OR (pc."paymentId" IS NOT NULL AND
          (pay."practiceId" IS DISTINCT FROM b."practiceId" OR pay."patientId" IS DISTINCT FROM pc."patientId" OR pay."currency" IS DISTINCT FROM pc."currency"))
      OR (ec."eraImportId" IS DISTINCT FROM b."eraImportId")
      OR (pc."currency" IS DISTINCT FROM b."currency")
  ) OR EXISTS (
    SELECT 1 FROM "EraPostingItem" pi
    LEFT JOIN "EraPostingClaim" pc ON pc."id" = pi."postingClaimId"
    LEFT JOIN "Charge" c ON c."id" = pi."chargeId"
    LEFT JOIN "PaymentAllocation" pa ON pa."id" = pi."paymentAllocationId"
    WHERE c."practiceId" IS DISTINCT FROM (SELECT "practiceId" FROM "EraPostingBatch" WHERE "id" = pc."batchId")
      OR (pc."patientId" IS NOT NULL AND c."patientId" IS DISTINCT FROM pc."patientId")
      OR (pi."paymentAllocationId" IS NOT NULL AND
          (pa."practiceId" IS DISTINCT FROM c."practiceId" OR pa."patientId" IS DISTINCT FROM c."patientId"
           OR pa."chargeId" IS DISTINCT FROM c."id" OR pa."currency" IS DISTINCT FROM c."currency"))
  ) OR EXISTS (
    SELECT 1 FROM "ChargeAdjustment" ca
    LEFT JOIN "EraPostingItem" pi ON pi."id" = ca."eraPostingItemId"
    WHERE ca."eraPostingItemId" IS NOT NULL AND
      (pi."id" IS NULL OR pi."chargeId" IS DISTINCT FROM ca."chargeId"
       OR (SELECT "practiceId" FROM "EraPostingBatch" b JOIN "EraPostingClaim" pc ON pc."batchId" = b."id" WHERE pc."id" = pi."postingClaimId") IS DISTINCT FROM ca."practiceId")
  ) OR EXISTS (
    SELECT 1 FROM "Payment" pay LEFT JOIN "EraPostingReversal" r ON r."id" = pay."eraPostingReversalId"
    WHERE pay."eraPostingReversalId" IS NOT NULL AND r."practiceId" IS DISTINCT FROM pay."practiceId"
  ) OR EXISTS (
    SELECT 1 FROM "PaymentAllocation" pa LEFT JOIN "EraPostingReversal" r ON r."id" = pa."eraPostingReversalId"
    WHERE pa."eraPostingReversalId" IS NOT NULL AND r."practiceId" IS DISTINCT FROM pa."practiceId"
  ) OR EXISTS (
    SELECT 1 FROM "ChargeAdjustment" ca LEFT JOIN "EraPostingReversal" r ON r."id" = ca."eraPostingReversalId"
    WHERE ca."eraPostingReversalId" IS NOT NULL AND r."practiceId" IS DISTINCT FROM ca."practiceId"
  ) THEN
    RAISE EXCEPTION 'ERA tenant ownership preflight failed; no records were modified';
  END IF;
END $$;

ALTER TABLE "EraClaim" ADD COLUMN "practiceId" TEXT;
ALTER TABLE "EraServiceLine"
  ADD COLUMN "eraImportId" TEXT,
  ADD COLUMN "practiceId" TEXT,
  ADD COLUMN "patientId" TEXT,
  ADD COLUMN "chargeId" TEXT;
ALTER TABLE "EraAdjustment" ADD COLUMN "practiceId" TEXT;
ALTER TABLE "EraPostingClaim"
  ADD COLUMN "eraImportId" TEXT,
  ADD COLUMN "practiceId" TEXT;
ALTER TABLE "EraPostingItem"
  ADD COLUMN "practiceId" TEXT,
  ADD COLUMN "patientId" TEXT,
  ADD COLUMN "currency" VARCHAR(3) NOT NULL DEFAULT 'USD';

UPDATE "EraClaim" ec SET "practiceId" = i."practiceId"
FROM "EraImport" i WHERE i."id" = ec."eraImportId";

UPDATE "EraServiceLine" sl
SET "eraImportId" = ec."eraImportId",
    "practiceId" = i."practiceId",
    "patientId" = ec."patientId",
    "chargeId" = COALESCE(
      (SELECT il."chargeId" FROM "InsuranceClaimLine" il WHERE il."id" = sl."insuranceClaimLineId"),
      (SELECT cl."chargeId" FROM "ChargeLine" cl WHERE cl."id" = sl."chargeLineId")
    )
FROM "EraClaim" ec
JOIN "EraImport" i ON i."id" = ec."eraImportId"
WHERE ec."id" = sl."eraClaimId";

UPDATE "EraAdjustment" a SET "practiceId" = ec."practiceId"
FROM "EraClaim" ec WHERE ec."id" = a."eraClaimId";

UPDATE "EraPostingClaim" pc
SET "practiceId" = b."practiceId",
    "eraImportId" = b."eraImportId"
FROM "EraPostingBatch" b WHERE b."id" = pc."batchId";

UPDATE "EraPostingItem" pi
SET "practiceId" = pc."practiceId",
    "patientId" = c."patientId",
    "currency" = c."currency"
FROM "EraPostingClaim" pc, "Charge" c
WHERE pc."id" = pi."postingClaimId" AND c."id" = pi."chargeId";

ALTER TABLE "EraClaim" ALTER COLUMN "practiceId" SET NOT NULL;
ALTER TABLE "EraServiceLine"
  ALTER COLUMN "eraImportId" SET NOT NULL,
  ALTER COLUMN "practiceId" SET NOT NULL;
ALTER TABLE "EraAdjustment" ALTER COLUMN "practiceId" SET NOT NULL;
ALTER TABLE "EraPostingClaim"
  ALTER COLUMN "eraImportId" SET NOT NULL,
  ALTER COLUMN "practiceId" SET NOT NULL;
ALTER TABLE "EraPostingItem"
  ALTER COLUMN "practiceId" SET NOT NULL,
  ALTER COLUMN "patientId" SET NOT NULL;

CREATE UNIQUE INDEX "EraImport_id_practiceId_key" ON "EraImport"("id", "practiceId");
CREATE UNIQUE INDEX "EraImport_id_practiceId_currency_key" ON "EraImport"("id", "practiceId", "currency");
CREATE UNIQUE INDEX "EraClaim_id_practiceId_key" ON "EraClaim"("id", "practiceId");
CREATE UNIQUE INDEX "EraClaim_id_eraImportId_practiceId_key" ON "EraClaim"("id", "eraImportId", "practiceId");
CREATE UNIQUE INDEX "InsuranceClaimLine_id_practiceId_patientId_key" ON "InsuranceClaimLine"("id", "practiceId", "patientId");
CREATE UNIQUE INDEX "EraServiceLine_id_eraClaimId_practiceId_key" ON "EraServiceLine"("id", "eraClaimId", "practiceId");
CREATE UNIQUE INDEX "EraServiceLine_id_eraImportId_practiceId_key" ON "EraServiceLine"("id", "eraImportId", "practiceId");
CREATE UNIQUE INDEX "EraServiceLine_id_eraClaimId_eraImportId_practiceId_key" ON "EraServiceLine"("id", "eraClaimId", "eraImportId", "practiceId");
CREATE INDEX "EraServiceLine_chargeId_practiceId_patientId_idx" ON "EraServiceLine"("chargeId", "practiceId", "patientId");
CREATE INDEX "EraAdjustment_practiceId_idx" ON "EraAdjustment"("practiceId");
CREATE UNIQUE INDEX "EraPostingBatch_id_practiceId_key" ON "EraPostingBatch"("id", "practiceId");
CREATE UNIQUE INDEX "EraPostingBatch_eraImportId_practiceId_key" ON "EraPostingBatch"("eraImportId", "practiceId");
CREATE UNIQUE INDEX "EraPostingBatch_eraImportId_practiceId_currency_key" ON "EraPostingBatch"("eraImportId", "practiceId", "currency");
CREATE UNIQUE INDEX "EraPostingBatch_id_eraImportId_practiceId_currency_key" ON "EraPostingBatch"("id", "eraImportId", "practiceId", "currency");
CREATE UNIQUE INDEX "EraPostingReversal_id_practiceId_key" ON "EraPostingReversal"("id", "practiceId");
CREATE UNIQUE INDEX "EraPostingReversal_batchId_practiceId_key" ON "EraPostingReversal"("batchId", "practiceId");
CREATE UNIQUE INDEX "EraPostingClaim_id_practiceId_key" ON "EraPostingClaim"("id", "practiceId");
CREATE UNIQUE INDEX "EraPostingClaim_id_practiceId_patientId_key" ON "EraPostingClaim"("id", "practiceId", "patientId");
CREATE UNIQUE INDEX "EraPostingClaim_eraClaimId_eraImportId_practiceId_key" ON "EraPostingClaim"("eraClaimId", "eraImportId", "practiceId");
CREATE UNIQUE INDEX "EraPostingClaim_paymentId_practiceId_patientId_currency_key" ON "EraPostingClaim"("paymentId", "practiceId", "patientId", "currency");
CREATE UNIQUE INDEX "EraPostingItem_id_practiceId_chargeId_patientId_key" ON "EraPostingItem"("id", "practiceId", "chargeId", "patientId");
CREATE UNIQUE INDEX "EraPostingItem_id_chargeId_practiceId_patientId_key" ON "EraPostingItem"("id", "chargeId", "practiceId", "patientId");
CREATE UNIQUE INDEX "EraPostingItem_paymentAllocationId_practiceId_patientId_chargeId_currency_key" ON "EraPostingItem"("paymentAllocationId", "practiceId", "patientId", "chargeId", "currency");

ALTER TABLE "EraImport"
  DROP CONSTRAINT "EraImport_payerId_fkey",
  DROP CONSTRAINT "EraImport_importedById_fkey";
ALTER TABLE "EraClaim"
  DROP CONSTRAINT "EraClaim_eraImportId_fkey",
  DROP CONSTRAINT "EraClaim_patientId_fkey",
  DROP CONSTRAINT "EraClaim_insuranceClaimId_fkey";
ALTER TABLE "EraServiceLine"
  DROP CONSTRAINT "EraServiceLine_eraClaimId_fkey",
  DROP CONSTRAINT "EraServiceLine_insuranceClaimLineId_fkey",
  DROP CONSTRAINT "EraServiceLine_chargeLineId_fkey",
  DROP CONSTRAINT "EraServiceLine_postingItemId_fkey";
ALTER TABLE "EraAdjustment"
  DROP CONSTRAINT "EraAdjustment_eraClaimId_fkey",
  DROP CONSTRAINT "EraAdjustment_eraServiceLineId_fkey";
ALTER TABLE "EraException"
  DROP CONSTRAINT "EraException_eraImportId_fkey",
  DROP CONSTRAINT "EraException_eraClaimId_fkey",
  DROP CONSTRAINT "EraException_eraServiceLineId_fkey",
  DROP CONSTRAINT "EraException_resolvedById_fkey";
ALTER TABLE "EraPostingBatch"
  DROP CONSTRAINT "EraPostingBatch_eraImportId_fkey",
  DROP CONSTRAINT "EraPostingBatch_preparedById_fkey",
  DROP CONSTRAINT "EraPostingBatch_approvedById_fkey",
  DROP CONSTRAINT "EraPostingBatch_postedById_fkey",
  DROP CONSTRAINT "EraPostingBatch_reversedById_fkey";
ALTER TABLE "EraPostingReversal"
  DROP CONSTRAINT "EraPostingReversal_batchId_fkey",
  DROP CONSTRAINT "EraPostingReversal_reversedById_fkey";
ALTER TABLE "EraPostingClaim"
  DROP CONSTRAINT "EraPostingClaim_batchId_fkey",
  DROP CONSTRAINT "EraPostingClaim_eraClaimId_fkey",
  DROP CONSTRAINT "EraPostingClaim_insuranceClaimId_fkey",
  DROP CONSTRAINT "EraPostingClaim_patientId_fkey",
  DROP CONSTRAINT "EraPostingClaim_paymentId_fkey";
ALTER TABLE "EraPostingItem"
  DROP CONSTRAINT "EraPostingItem_postingClaimId_fkey",
  DROP CONSTRAINT "EraPostingItem_chargeId_fkey",
  DROP CONSTRAINT "EraPostingItem_paymentAllocationId_fkey";
ALTER TABLE "ChargeAdjustment" DROP CONSTRAINT "ChargeAdjustment_eraPostingItemId_fkey";
ALTER TABLE "Payment" DROP CONSTRAINT "Payment_eraPostingReversalId_fkey";
ALTER TABLE "PaymentAllocation" DROP CONSTRAINT "PaymentAllocation_eraPostingReversalId_fkey";
ALTER TABLE "ChargeAdjustment" DROP CONSTRAINT "ChargeAdjustment_eraPostingReversalId_fkey";

ALTER TABLE "EraImport"
  ADD CONSTRAINT "EraImport_payerId_practiceId_fkey" FOREIGN KEY ("payerId", "practiceId") REFERENCES "InsurancePayer"("id", "practiceId") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "EraImport_importedById_practiceId_fkey" FOREIGN KEY ("importedById", "practiceId") REFERENCES "User"("id", "practiceId") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "EraClaim"
  ADD CONSTRAINT "EraClaim_eraImportId_practiceId_fkey" FOREIGN KEY ("eraImportId", "practiceId") REFERENCES "EraImport"("id", "practiceId") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "EraClaim_patientId_practiceId_fkey" FOREIGN KEY ("patientId", "practiceId") REFERENCES "Patient"("id", "practiceId") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "EraClaim_insuranceClaimId_practiceId_patientId_fkey" FOREIGN KEY ("insuranceClaimId", "practiceId", "patientId") REFERENCES "InsuranceClaim"("id", "practiceId", "patientId") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "EraClaim_internal_link_requires_patient_check" CHECK ("insuranceClaimId" IS NULL OR "patientId" IS NOT NULL);
ALTER TABLE "EraServiceLine"
  ADD CONSTRAINT "EraServiceLine_eraClaimId_eraImportId_practiceId_fkey" FOREIGN KEY ("eraClaimId", "eraImportId", "practiceId") REFERENCES "EraClaim"("id", "eraImportId", "practiceId") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "EraServiceLine_insuranceClaimLineId_practiceId_patientId_fkey" FOREIGN KEY ("insuranceClaimLineId", "practiceId", "patientId") REFERENCES "InsuranceClaimLine"("id", "practiceId", "patientId") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "EraServiceLine_chargeLineId_chargeId_fkey" FOREIGN KEY ("chargeLineId", "chargeId") REFERENCES "ChargeLine"("id", "chargeId") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "EraServiceLine_chargeId_practiceId_patientId_fkey" FOREIGN KEY ("chargeId", "practiceId", "patientId") REFERENCES "Charge"("id", "practiceId", "patientId") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "EraServiceLine_postingItemId_practiceId_chargeId_patientId_fkey" FOREIGN KEY ("postingItemId", "practiceId", "chargeId", "patientId") REFERENCES "EraPostingItem"("id", "practiceId", "chargeId", "patientId") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "EraServiceLine_link_requires_owner_check" CHECK ((("insuranceClaimLineId" IS NULL) = ("chargeLineId" IS NULL)) AND (("insuranceClaimLineId" IS NULL AND "postingItemId" IS NULL) OR ("patientId" IS NOT NULL AND "chargeId" IS NOT NULL)));
ALTER TABLE "EraAdjustment"
  ADD CONSTRAINT "EraAdjustment_eraClaimId_practiceId_fkey" FOREIGN KEY ("eraClaimId", "practiceId") REFERENCES "EraClaim"("id", "practiceId") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "EraAdjustment_eraServiceLineId_eraClaimId_practiceId_fkey" FOREIGN KEY ("eraServiceLineId", "eraClaimId", "practiceId") REFERENCES "EraServiceLine"("id", "eraClaimId", "practiceId") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "EraException"
  ADD CONSTRAINT "EraException_eraImportId_practiceId_fkey" FOREIGN KEY ("eraImportId", "practiceId") REFERENCES "EraImport"("id", "practiceId") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "EraException_eraClaimId_eraImportId_practiceId_fkey" FOREIGN KEY ("eraClaimId", "eraImportId", "practiceId") REFERENCES "EraClaim"("id", "eraImportId", "practiceId") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "EraException_eraServiceLineId_eraClaimId_eraImportId_practiceId_fkey" FOREIGN KEY ("eraServiceLineId", "eraClaimId", "eraImportId", "practiceId") REFERENCES "EraServiceLine"("id", "eraClaimId", "eraImportId", "practiceId") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "EraException_service_line_requires_claim_check" CHECK ("eraServiceLineId" IS NULL OR "eraClaimId" IS NOT NULL),
  ADD CONSTRAINT "EraException_resolvedById_practiceId_fkey" FOREIGN KEY ("resolvedById", "practiceId") REFERENCES "User"("id", "practiceId") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "EraPostingBatch"
  ADD CONSTRAINT "EraPostingBatch_eraImportId_practiceId_currency_fkey" FOREIGN KEY ("eraImportId", "practiceId", "currency") REFERENCES "EraImport"("id", "practiceId", "currency") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "EraPostingBatch_preparedById_practiceId_fkey" FOREIGN KEY ("preparedById", "practiceId") REFERENCES "User"("id", "practiceId") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "EraPostingBatch_approvedById_practiceId_fkey" FOREIGN KEY ("approvedById", "practiceId") REFERENCES "User"("id", "practiceId") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "EraPostingBatch_postedById_practiceId_fkey" FOREIGN KEY ("postedById", "practiceId") REFERENCES "User"("id", "practiceId") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "EraPostingBatch_reversedById_practiceId_fkey" FOREIGN KEY ("reversedById", "practiceId") REFERENCES "User"("id", "practiceId") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "EraPostingReversal"
  ADD CONSTRAINT "EraPostingReversal_batchId_practiceId_fkey" FOREIGN KEY ("batchId", "practiceId") REFERENCES "EraPostingBatch"("id", "practiceId") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "EraPostingReversal_reversedById_practiceId_fkey" FOREIGN KEY ("reversedById", "practiceId") REFERENCES "User"("id", "practiceId") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "EraPostingClaim"
  ADD CONSTRAINT "EraPostingClaim_batchId_eraImportId_practiceId_currency_fkey" FOREIGN KEY ("batchId", "eraImportId", "practiceId", "currency") REFERENCES "EraPostingBatch"("id", "eraImportId", "practiceId", "currency") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "EraPostingClaim_eraClaimId_eraImportId_practiceId_fkey" FOREIGN KEY ("eraClaimId", "eraImportId", "practiceId") REFERENCES "EraClaim"("id", "eraImportId", "practiceId") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "EraPostingClaim_insuranceClaimId_practiceId_patientId_fkey" FOREIGN KEY ("insuranceClaimId", "practiceId", "patientId") REFERENCES "InsuranceClaim"("id", "practiceId", "patientId") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "EraPostingClaim_patientId_practiceId_fkey" FOREIGN KEY ("patientId", "practiceId") REFERENCES "Patient"("id", "practiceId") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "EraPostingClaim_paymentId_practiceId_patientId_currency_fkey" FOREIGN KEY ("paymentId", "practiceId", "patientId", "currency") REFERENCES "Payment"("id", "practiceId", "patientId", "currency") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "EraPostingClaim_internal_link_requires_patient_check" CHECK ("insuranceClaimId" IS NULL OR "patientId" IS NOT NULL);
ALTER TABLE "EraPostingItem"
  ADD CONSTRAINT "EraPostingItem_postingClaimId_practiceId_patientId_fkey" FOREIGN KEY ("postingClaimId", "practiceId", "patientId") REFERENCES "EraPostingClaim"("id", "practiceId", "patientId") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "EraPostingItem_chargeId_practiceId_patientId_fkey" FOREIGN KEY ("chargeId", "practiceId", "patientId") REFERENCES "Charge"("id", "practiceId", "patientId") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "EraPostingItem_paymentAllocationId_practiceId_patientId_chargeId_currency_fkey" FOREIGN KEY ("paymentAllocationId", "practiceId", "patientId", "chargeId", "currency") REFERENCES "PaymentAllocation"("id", "practiceId", "patientId", "chargeId", "currency") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ChargeAdjustment"
  ADD CONSTRAINT "ChargeAdjustment_eraPostingItemId_chargeId_practiceId_patientId_fkey" FOREIGN KEY ("eraPostingItemId", "chargeId", "practiceId", "patientId") REFERENCES "EraPostingItem"("id", "chargeId", "practiceId", "patientId") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "ChargeAdjustment_eraPostingReversalId_practiceId_fkey" FOREIGN KEY ("eraPostingReversalId", "practiceId") REFERENCES "EraPostingReversal"("id", "practiceId") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Payment"
  ADD CONSTRAINT "Payment_eraPostingReversalId_practiceId_fkey" FOREIGN KEY ("eraPostingReversalId", "practiceId") REFERENCES "EraPostingReversal"("id", "practiceId") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PaymentAllocation"
  ADD CONSTRAINT "PaymentAllocation_eraPostingReversalId_practiceId_fkey" FOREIGN KEY ("eraPostingReversalId", "practiceId") REFERENCES "EraPostingReversal"("id", "practiceId") ON DELETE RESTRICT ON UPDATE CASCADE;

COMMIT;
