-- Add tenant-scoped unique targets for clinical/scheduling relations.
-- Existing IDs remain globally unique; these indexes permit composite FKs.
CREATE UNIQUE INDEX "Patient_id_practiceId_key"
  ON "Patient"("id", "practiceId");

CREATE UNIQUE INDEX "Provider_id_practiceId_key"
  ON "Provider"("id", "practiceId");

CREATE UNIQUE INDEX "Appointment_id_practiceId_patientId_providerId_key"
  ON "Appointment"("id", "practiceId", "patientId", "providerId");

-- Prisma requires the exact fields of a one-to-one composite relation to be unique.
-- Keep the existing unique index on appointmentId to preserve the explicit rule.
CREATE UNIQUE INDEX "ClinicalEncounter_appointmentId_practiceId_patientId_providerId_key"
  ON "ClinicalEncounter"("appointmentId", "practiceId", "patientId", "providerId");

-- Replace ID-only references with same-practice composite references.
ALTER TABLE "Appointment" DROP CONSTRAINT "Appointment_patientId_fkey";
ALTER TABLE "Appointment" DROP CONSTRAINT "Appointment_providerId_fkey";

ALTER TABLE "ClinicalEncounter" DROP CONSTRAINT "ClinicalEncounter_appointmentId_fkey";
ALTER TABLE "ClinicalEncounter" DROP CONSTRAINT "ClinicalEncounter_patientId_fkey";
ALTER TABLE "ClinicalEncounter" DROP CONSTRAINT "ClinicalEncounter_providerId_fkey";

ALTER TABLE "Appointment"
  ADD CONSTRAINT "Appointment_patientId_practiceId_fkey"
  FOREIGN KEY ("patientId", "practiceId")
  REFERENCES "Patient"("id", "practiceId")
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "Appointment"
  ADD CONSTRAINT "Appointment_providerId_practiceId_fkey"
  FOREIGN KEY ("providerId", "practiceId")
  REFERENCES "Provider"("id", "practiceId")
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "ClinicalEncounter"
  ADD CONSTRAINT "ClinicalEncounter_appointmentId_practiceId_patientId_providerId_fkey"
  FOREIGN KEY ("appointmentId", "practiceId", "patientId", "providerId")
  REFERENCES "Appointment"("id", "practiceId", "patientId", "providerId")
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "ClinicalEncounter"
  ADD CONSTRAINT "ClinicalEncounter_patientId_practiceId_fkey"
  FOREIGN KEY ("patientId", "practiceId")
  REFERENCES "Patient"("id", "practiceId")
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "ClinicalEncounter"
  ADD CONSTRAINT "ClinicalEncounter_providerId_practiceId_fkey"
  FOREIGN KEY ("providerId", "practiceId")
  REFERENCES "Provider"("id", "practiceId")
  ON DELETE RESTRICT ON UPDATE CASCADE;
