ALTER TABLE "User"
  ADD COLUMN "passwordHash" VARCHAR(255),
  ADD COLUMN "mustChangePassword" BOOLEAN NOT NULL DEFAULT false;
