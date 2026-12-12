ALTER TABLE "Practice"
  ADD COLUMN "adminBootstrapUsedAt" TIMESTAMP(3);

ALTER TABLE "User"
  ADD COLUMN "passwordExpiresAt" TIMESTAMP(3);

CREATE TABLE "LoginThrottle" (
  "keyHash" VARCHAR(64) NOT NULL,
  "failures" INTEGER NOT NULL DEFAULT 0,
  "windowStartedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "blockedUntil" TIMESTAMP(3),
  "expiresAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "LoginThrottle_pkey" PRIMARY KEY ("keyHash")
);

CREATE INDEX "LoginThrottle_expiresAt_idx" ON "LoginThrottle"("expiresAt");
