import { createHash } from "node:crypto";
import { isIP } from "node:net";
import { Prisma } from "@prisma/client";
import { db } from "@/lib/db";

const ATTEMPT_WINDOW_MS = 30 * 60 * 1000;
const ADDRESS_WINDOW_MS = 15 * 60 * 1000;
const RECORD_TTL_MS = 24 * 60 * 60 * 1000;
const CLEANUP_INTERVAL_MS = 15 * 60 * 1000;
const MAX_ACCOUNT_QUEUE_MS = 4_000;
const MIN_ACCOUNT_ATTEMPT_INTERVAL_MS = 250;
let lastCleanupAt = 0;

export type ThrottleKey = { keyHash: string; scope?: "account-risk" | "account-address" | "address"; limit: number; windowMs: number; baseDelayMs: number; maxDelayMs: number };

function digest(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

/** Only trust x-real-ip when the edge proxy overwrites client-supplied values. */
export function normalizedClientAddress(realIp: string | null): string {
  const candidate = realIp?.trim() || "unknown";
  return isIP(candidate) ? candidate : "unknown";
}

export function loginThrottleKeys(email: string, address: string): ThrottleKey[] {
  const normalizedEmail = email.trim().toLowerCase();
  const trustedAddress = isIP(address) ? address : null;
  const accountRiskKey: ThrottleKey = {
    keyHash: digest(`account-risk-v1\0${normalizedEmail}`),
    scope: "account-risk",
    limit: 5,
    windowMs: ATTEMPT_WINDOW_MS,
    baseDelayMs: 250,
    maxDelayMs: 2_000,
  };
  const accountAddressKey: ThrottleKey = {
    keyHash: digest(`account-address-v1\0${normalizedEmail}\0${trustedAddress ?? "unknown"}`),
    scope: "account-address",
    limit: 5,
    windowMs: ATTEMPT_WINDOW_MS,
    baseDelayMs: 30_000,
    maxDelayMs: 15 * 60 * 1000,
  };
  if (!trustedAddress) return [accountRiskKey, accountAddressKey];
  return [accountRiskKey, accountAddressKey, {
    keyHash: digest(`address-v1\0${trustedAddress}`),
    scope: "address",
    limit: 20,
    windowMs: ADDRESS_WINDOW_MS,
    baseDelayMs: 15_000,
    maxDelayMs: 15 * 60 * 1000,
  }];
}

async function cleanupExpired(now: Date): Promise<void> {
  if (now.getTime() - lastCleanupAt < CLEANUP_INTERVAL_MS) return;
  await db.loginThrottle.deleteMany({ where: { expiresAt: { lt: now } } });
  lastCleanupAt = now.getTime();
}

export async function isLoginBlocked(keys: ThrottleKey[], now = new Date()): Promise<boolean> {
  await cleanupExpired(now);
  const hardLimitKeys = keys.filter((key) => key.scope !== "account-risk");
  if (hardLimitKeys.length === 0) return false;
  const attempts = await db.loginThrottle.findMany({
    where: { keyHash: { in: hardLimitKeys.map((key) => key.keyHash) }, expiresAt: { gt: now } },
    select: { blockedUntil: true },
  });
  return attempts.some((attempt) => attempt.blockedUntil !== null && attempt.blockedUntil.getTime() > now.getTime());
}

/** Stagger account attempts across addresses with bounded delay; never hard-lock an account. */
export async function reserveAccountLoginAttempt(key: ThrottleKey, now = new Date()): Promise<number> {
  if (key.scope !== "account-risk") return 0;
  await cleanupExpired(now);
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key.keyHash}, 0))`;
    const existing = await tx.loginThrottle.findUnique({ where: { keyHash: key.keyHash } });
    const expired = !existing || existing.expiresAt.getTime() <= now.getTime() || now.getTime() - existing.windowStartedAt.getTime() >= key.windowMs;
    const attempts = expired ? 1 : existing.failures + 1;
    const progressiveBackoff = attempts < key.limit
      ? 0
      : Math.min(key.maxDelayMs, key.baseDelayMs * (2 ** Math.min(20, attempts - key.limit)));
    const queueUntil = existing?.blockedUntil && !expired ? Math.max(now.getTime(), existing.blockedUntil.getTime()) : now.getTime();
    const waitMs = Math.min(MAX_ACCOUNT_QUEUE_MS, Math.max(0, queueUntil - now.getTime()));
    // Reserve a start slot for every request, including the first few attempts.
    // The account-risk key is never treated as a hard block, so a targeted
    // attacker cannot permanently disable a known account.
    const slotDelay = Math.max(MIN_ACCOUNT_ATTEMPT_INTERVAL_MS, progressiveBackoff);
    const nextSlot = Math.min(now.getTime() + MAX_ACCOUNT_QUEUE_MS, queueUntil + slotDelay);
    await tx.loginThrottle.upsert({
      where: { keyHash: key.keyHash },
      create: { keyHash: key.keyHash, failures: attempts, windowStartedAt: now, blockedUntil: new Date(nextSlot), expiresAt: new Date(now.getTime() + RECORD_TTL_MS) },
      update: { failures: attempts, windowStartedAt: expired ? now : (existing?.windowStartedAt ?? now), blockedUntil: nextSlot > now.getTime() ? new Date(nextSlot) : null, expiresAt: new Date(now.getTime() + RECORD_TTL_MS) },
    });
    return waitMs;
  }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
}

export async function recordFailedLogin(keys: ThrottleKey[], now = new Date()): Promise<void> {
  await cleanupExpired(now);
  const failureKeys = keys.filter((key) => key.scope !== "account-risk");
  await db.$transaction(async (tx) => {
    for (const key of [...failureKeys].sort((left, right) => left.keyHash.localeCompare(right.keyHash))) {
      // Serialize attempts for this key so parallel guesses cannot race the failure counter.
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key.keyHash}, 0))`;
      const existing = await tx.loginThrottle.findUnique({ where: { keyHash: key.keyHash } });
      const expired = !existing || existing.expiresAt.getTime() <= now.getTime() || now.getTime() - existing.windowStartedAt.getTime() >= key.windowMs;
      const failures = expired ? 1 : existing.failures + 1;
      const delay = failures < key.limit
        ? 0
        : Math.min(key.maxDelayMs, key.baseDelayMs * (2 ** Math.min(20, failures - key.limit)));
      const data = {
        failures,
        windowStartedAt: expired ? now : (existing?.windowStartedAt ?? now),
        blockedUntil: delay ? new Date(now.getTime() + delay) : null,
        expiresAt: new Date(now.getTime() + RECORD_TTL_MS),
      };
      await tx.loginThrottle.upsert({
        where: { keyHash: key.keyHash },
        create: { keyHash: key.keyHash, ...data },
        update: data,
      });
    }
  }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
}

export async function clearAccountLoginFailures(key: ThrottleKey): Promise<void> {
  await clearLoginFailures([key]);
}

export async function clearLoginFailures(keys: ThrottleKey[]): Promise<void> {
  await db.loginThrottle.deleteMany({ where: { keyHash: { in: keys.map((key) => key.keyHash) } } });
}
