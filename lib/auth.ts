import { createHash, randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import { db } from "./db";

export const DEMO_USERS = [
  {
    email: "admin@careflow.demo",
    label: "Practice administrator",
    role: "ADMIN",
  },
  {
    email: "provider@careflow.demo",
    label: "Physician — Dr. Morgan Reyes",
    role: "PROVIDER",
  },
  {
    email: "elena.provider@careflow.demo",
    label: "Physician — Dr. Elena Carter",
    role: "PROVIDER",
  },
  {
    email: "frontdesk@careflow.demo",
    label: "Receptionist",
    role: "RECEPTIONIST",
  },
  {
    email: "billing@careflow.demo",
    label: "Billing specialist",
    role: "BILLING",
  },
] as const;

export const SESSION_COOKIE_NAME = "careflow_session_v2";
export const LEGACY_PASSWORDLESS_SESSION_COOKIE_NAME = "careflow_session";
export const LEGACY_DEMO_COOKIE_NAME = "careflow_demo_user";
export const SESSION_LIFETIME_SECONDS = 12 * 60 * 60;

export function isValidSessionToken(token: string): boolean {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return false;

  try {
    const bytes = Buffer.from(token, "base64url");
    return bytes.length === 32 && bytes.toString("base64url") === token;
  } catch {
    return false;
  }
}

export function hashSessionToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/** Creates an independent device session and revokes only its supplied prior token. */
export async function createUserSession(
  userId: string,
  previousToken?: string,
): Promise<{ token: string; expiresAt: Date }> {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + SESSION_LIFETIME_SECONDS * 1000);
  await db.$transaction(async (transaction) => {
    if (previousToken && isValidSessionToken(previousToken)) {
      await transaction.session.updateMany({
        where: {
          tokenHash: hashSessionToken(previousToken),
          revokedAt: null,
        },
        data: { revokedAt: new Date() },
      });
    }

    await transaction.session.create({
      data: {
        tokenHash: hashSessionToken(token),
        authVersion: 2,
        userId,
        expiresAt,
      },
    });
  });

  return { token, expiresAt };
}

export async function revokeUserSession(token: string): Promise<void> {
  if (!isValidSessionToken(token)) return;

  await db.session.updateMany({
    where: {
      tokenHash: hashSessionToken(token),
      revokedAt: null,
    },
    data: { revokedAt: new Date() },
  });
}

export async function currentUser(options: { allowPasswordChange?: boolean } = {}) {
  try {
    const token = (await cookies()).get(SESSION_COOKIE_NAME)?.value;
    if (!token || !isValidSessionToken(token)) return null;

    const session = await db.session.findUnique({
      where: { tokenHash: hashSessionToken(token) },
      include: { user: { select: {
        id: true, email: true, displayName: true, role: true, active: true,
        practiceId: true, providerId: true, mustChangePassword: true,
        practice: { select: { id: true, name: true, timezone: true, createdAt: true } },
      } } },
    });

    if (
      !session ||
      session.authVersion !== 2 ||
      session.revokedAt !== null ||
      session.expiresAt.getTime() <= Date.now() ||
      !session.user.active
      || (session.user.mustChangePassword && !options.allowPasswordChange)
    ) {
      return null;
    }

    return session.user;
  } catch {
    // Fail closed without exposing session or database details.
    return null;
  }
}

export function can(role: string, allowed: string[]) {
  return allowed.includes(role);
}
