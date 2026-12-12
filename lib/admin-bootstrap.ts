import { createHash, timingSafeEqual } from "node:crypto";
import { Role } from "@prisma/client";
import { db } from "@/lib/db";
import { hashPassword } from "@/lib/password";
import { AdminBootstrapCommitError, commitAdminBootstrapCredential } from "@/lib/admin-bootstrap-transaction";

const DEMO_PRACTICE_ID = "demo-practice";
const FIRST_ADMIN_ID = "demo-admin";
const FIRST_ADMIN_EMAIL = "admin@careflow.demo";
const MAX_BOOTSTRAP_WINDOW_MS = 24 * 60 * 60 * 1000;

export class AdminBootstrapError extends Error {
  constructor(readonly code: string) { super(code); }
}

export function getAdminBootstrapConfig(now = Date.now()): { secret: string; expiresAt: Date } | null {
  if (process.env.CAREFLOW_ADMIN_BOOTSTRAP_ENABLED !== "1") return null;
  const secret = process.env.CAREFLOW_ADMIN_BOOTSTRAP_SECRET;
  const expiresAtValue = process.env.CAREFLOW_ADMIN_BOOTSTRAP_EXPIRES_AT;
  if (!secret || !/^[A-Za-z0-9_-]{43,512}$/.test(secret) || !expiresAtValue) return null;
  const expiresAtMs = Date.parse(expiresAtValue);
  if (!Number.isFinite(expiresAtMs) || expiresAtMs <= now || expiresAtMs > now + MAX_BOOTSTRAP_WINDOW_MS) return null;
  return { secret, expiresAt: new Date(expiresAtMs) };
}

export function bootstrapSecretMatches(candidate: string, expected: string): boolean {
  if (Buffer.byteLength(candidate, "utf8") > 512) return false;
  const left = createHash("sha256").update(candidate, "utf8").digest();
  const right = createHash("sha256").update(expected, "utf8").digest();
  return timingSafeEqual(left, right);
}

export async function isAdminBootstrapAvailable(): Promise<boolean> {
  if (!getAdminBootstrapConfig()) return false;
  try {
    const [practice, credentialedAdmins, admin] = await Promise.all([
      db.practice.findUnique({ where: { id: DEMO_PRACTICE_ID }, select: { adminBootstrapUsedAt: true } }),
      db.user.count({ where: { practiceId: DEMO_PRACTICE_ID, role: Role.ADMIN, active: true, passwordHash: { not: null } } }),
      db.user.findFirst({ where: {
        id: FIRST_ADMIN_ID, email: FIRST_ADMIN_EMAIL, role: Role.ADMIN, active: true,
        practiceId: DEMO_PRACTICE_ID, passwordHash: null,
      }, select: { id: true } }),
    ]);
    return Boolean(practice && practice.adminBootstrapUsedAt === null && credentialedAdmins === 0 && admin);
  } catch {
    return false;
  }
}

export async function bootstrapFirstAdmin(candidateSecret: string, password: string, now = new Date()): Promise<void> {
  const config = getAdminBootstrapConfig(now.getTime());
  if (!config || !bootstrapSecretMatches(candidateSecret, config.secret)) throw new AdminBootstrapError("NOT_AVAILABLE");
  if (config.expiresAt.getTime() <= now.getTime()) throw new AdminBootstrapError("NOT_AVAILABLE");
  if (candidateSecret === password) throw new AdminBootstrapError("NOT_AVAILABLE");
  const passwordHash = await hashPassword(password);
  if (config.expiresAt.getTime() <= Date.now()) throw new AdminBootstrapError("NOT_AVAILABLE");
  try {
    await commitAdminBootstrapCredential(db, {
    practiceId: DEMO_PRACTICE_ID,
    userId: FIRST_ADMIN_ID,
    email: FIRST_ADMIN_EMAIL,
    }, passwordHash, config.expiresAt);
  } catch (error) {
    if (error instanceof AdminBootstrapCommitError) throw new AdminBootstrapError(error.code);
    throw error;
  }
}
