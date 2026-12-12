-- Add tenant, patient, and currency context to allocations so the database can
-- enforce that both financial parents and any original allocation agree.
ALTER TABLE "PaymentAllocation"
  ADD COLUMN "practiceId" TEXT,
  ADD COLUMN "patientId" TEXT,
  ADD COLUMN "currency" VARCHAR(3);

-- Fail closed if existing parent mappings changed since the aggregate preflight.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM "PaymentAllocation" AS allocation
    LEFT JOIN "Payment" AS payment ON payment."id" = allocation."paymentId"
    LEFT JOIN "Charge" AS charge ON charge."id" = allocation."chargeId"
    WHERE payment."id" IS NULL
       OR charge."id" IS NULL
       OR payment."practiceId" IS DISTINCT FROM charge."practiceId"
       OR payment."patientId" IS DISTINCT FROM charge."patientId"
       OR payment."currency" IS DISTINCT FROM charge."currency"
  ) THEN
    RAISE EXCEPTION 'Payment allocation parents have inconsistent tenant, patient, or currency data';
  END IF;
END $$;

-- Backfill from the payment only after verifying both parents agree above.
UPDATE "PaymentAllocation" AS allocation
SET "practiceId" = payment."practiceId",
    "patientId" = payment."patientId",
    "currency" = payment."currency"
FROM "Payment" AS payment
WHERE payment."id" = allocation."paymentId";

ALTER TABLE "PaymentAllocation"
  ALTER COLUMN "practiceId" SET NOT NULL,
  ALTER COLUMN "patientId" SET NOT NULL,
  ALTER COLUMN "currency" SET NOT NULL;

CREATE UNIQUE INDEX "Payment_id_practiceId_patientId_currency_key"
  ON "Payment"("id", "practiceId", "patientId", "currency");

CREATE UNIQUE INDEX "Charge_id_practiceId_patientId_currency_key"
  ON "Charge"("id", "practiceId", "patientId", "currency");

CREATE UNIQUE INDEX "PaymentAllocation_id_practiceId_patientId_chargeId_currency_key"
  ON "PaymentAllocation"("id", "practiceId", "patientId", "chargeId", "currency");

CREATE UNIQUE INDEX "PaymentAllocation_reversalOfAllocationId_practiceId_patientId_chargeId_currency_key"
  ON "PaymentAllocation"("reversalOfAllocationId", "practiceId", "patientId", "chargeId", "currency");

-- Non-reversal allocations are positive; ERA compensating allocations are
-- negative and must refer to the original allocation. Zero is not meaningful.
ALTER TABLE "PaymentAllocation"
  ADD CONSTRAINT "PaymentAllocation_amount_reversal_sign_check"
  CHECK (
    ("reversalOfAllocationId" IS NULL AND "amount" > 0)
    OR ("reversalOfAllocationId" IS NOT NULL AND "amount" < 0)
  );

ALTER TABLE "PaymentAllocation"
  DROP CONSTRAINT "PaymentAllocation_paymentId_fkey",
  DROP CONSTRAINT "PaymentAllocation_chargeId_fkey",
  DROP CONSTRAINT "PaymentAllocation_reversalOfAllocationId_fkey";

ALTER TABLE "PaymentAllocation"
  ADD CONSTRAINT "PaymentAllocation_paymentId_practiceId_patientId_currency_fkey"
  FOREIGN KEY ("paymentId", "practiceId", "patientId", "currency")
  REFERENCES "Payment"("id", "practiceId", "patientId", "currency")
  ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "PaymentAllocation_chargeId_practiceId_patientId_currency_fkey"
  FOREIGN KEY ("chargeId", "practiceId", "patientId", "currency")
  REFERENCES "Charge"("id", "practiceId", "patientId", "currency")
  ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "PaymentAllocation_reversalOfAllocationId_practiceId_patientId_chargeId_currency_fkey"
  FOREIGN KEY ("reversalOfAllocationId", "practiceId", "patientId", "chargeId", "currency")
  REFERENCES "PaymentAllocation"("id", "practiceId", "patientId", "chargeId", "currency")
  ON DELETE RESTRICT ON UPDATE CASCADE;
