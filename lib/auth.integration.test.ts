import { createHash, randomBytes, randomUUID } from "node:crypto";
import { Prisma, PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const TEST_ENDPOINT_HOST = "ep-winter-star-bih7m6jz-pooler.c-5.ap-southeast-1.aws.neon.tech";
const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const runPostgresIntegration = process.env.RUN_AUTH_POSTGRES_INTEGRATION === "1";

function isAuthorizedTestTarget(url: string | undefined): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return ["postgres:", "postgresql:"].includes(parsed.protocol) && parsed.hostname === TEST_ENDPOINT_HOST;
  } catch {
    return false;
  }
}

if (runPostgresIntegration && !isAuthorizedTestTarget(testDatabaseUrl)) {
  throw new Error("Authentication integration tests only run against the confirmed temporary Neon test endpoint.");
}

const integrationState = vi.hoisted(() => ({
  db: null as unknown,
  cookieToken: null as string | null,
}));

vi.mock("@/lib/db", () => ({ db: integrationState.db }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => name === "careflow_session_v2" && integrationState.cookieToken
      ? { value: integrationState.cookieToken }
      : undefined,
  }),
}));

const integrationDescribe = runPostgresIntegration ? describe : describe.skip;

integrationDescribe("PostgreSQL authentication session integration", () => {
  const runId = randomUUID();
  const practiceName = `Synthetic auth integration ${runId}`;
  const userEmail = `auth-test-${runId}@example.invalid`;
  const createdUserRecords: Array<{ id: string; email: string; practiceId: string }> = [];
  const ownedSessionHashes = new Set<string>();

  let prisma: PrismaClient;
  let practiceId: string;
  let userId: string;
  let auth: typeof import("./auth");

  const newSession = async (selectedUserId = userId) => {
    const session = await auth.createUserSession(selectedUserId);
    ownedSessionHashes.add(auth.hashSessionToken(session.token));
    return session;
  };

  beforeAll(async () => {
    if (!testDatabaseUrl || !isAuthorizedTestTarget(testDatabaseUrl)) {
      throw new Error("TEST_DATABASE_URL must identify the authorized temporary Neon test endpoint.");
    }

    prisma = new PrismaClient({ datasources: { db: { url: testDatabaseUrl } } });
    integrationState.db = prisma;
    auth = await import("./auth");

    const practice = await prisma.practice.create({ data: { name: practiceName } });
    practiceId = practice.id;
    const user = await prisma.user.create({
      data: {
        email: userEmail,
        displayName: "Synthetic Authentication Test User",
        role: "ADMIN",
        practiceId,
      },
    });
    userId = user.id;
    createdUserRecords.push({ id: user.id, email: user.email, practiceId });
  });

  beforeEach(() => {
    integrationState.cookieToken = null;
  });

  afterAll(async () => {
    if (!prisma) return;

    try {
      if (ownedSessionHashes.size) {
        await prisma.session.deleteMany({ where: { tokenHash: { in: [...ownedSessionHashes] } } });
      }
      for (const createdUser of createdUserRecords) {
        await prisma.session.deleteMany({ where: { userId: createdUser.id } });
        await prisma.user.deleteMany({
          where: {
            id: createdUser.id,
            email: createdUser.email,
            practiceId: createdUser.practiceId,
          },
        });
      }
      if (practiceId) {
        await prisma.practice.deleteMany({ where: { id: practiceId, name: practiceName } });
      }
    } finally {
      await prisma.$disconnect();
    }
  });

  it("creates and retrieves a session with its database user and practice", async () => {
    const session = await newSession();
    integrationState.cookieToken = session.token;

    const stored = await prisma.session.findUnique({
      where: { tokenHash: auth.hashSessionToken(session.token) },
      include: { user: { include: { practice: true } } },
    });
    const resolved = await auth.currentUser();

    expect(stored?.userId).toBe(userId);
    expect(stored?.tokenHash.length === 64).toBe(true);
    expect(resolved?.id).toBe(userId);
    expect(resolved?.practiceId).toBe(practiceId);
    expect(resolved?.practice.id).toBe(practiceId);
  });

  it("rejects an expired persisted session", async () => {
    const session = await newSession();
    integrationState.cookieToken = session.token;
    await prisma.session.update({
      where: { tokenHash: auth.hashSessionToken(session.token) },
      data: { expiresAt: new Date(Date.now() - 1_000) },
    });

    expect(await auth.currentUser()).toBeNull();
  });

  it("rejects a revoked persisted session", async () => {
    const session = await newSession();
    integrationState.cookieToken = session.token;
    await auth.revokeUserSession(session.token);

    expect(await auth.currentUser()).toBeNull();
  });

  it("rotates only one device session while preserving another device", async () => {
    const firstDevice = await newSession();
    const secondDevice = await newSession();
    const rotated = await auth.createUserSession(userId, firstDevice.token);
    ownedSessionHashes.add(auth.hashSessionToken(rotated.token));

    const firstRow = await prisma.session.findUnique({ where: { tokenHash: auth.hashSessionToken(firstDevice.token) } });
    const secondRow = await prisma.session.findUnique({ where: { tokenHash: auth.hashSessionToken(secondDevice.token) } });
    const rotatedRow = await prisma.session.findUnique({ where: { tokenHash: auth.hashSessionToken(rotated.token) } });

    expect(firstRow?.revokedAt instanceof Date).toBe(true);
    expect(secondRow?.revokedAt).toBeNull();
    expect(rotatedRow?.revokedAt).toBeNull();

    integrationState.cookieToken = firstDevice.token;
    expect(await auth.currentUser()).toBeNull();
    integrationState.cookieToken = secondDevice.token;
    expect((await auth.currentUser())?.id).toBe(userId);
    integrationState.cookieToken = rotated.token;
    expect((await auth.currentUser())?.id).toBe(userId);
  });

  it("revokes only the selected logout session", async () => {
    const selectedDevice = await newSession();
    const otherDevice = await newSession();
    integrationState.cookieToken = selectedDevice.token;
    await auth.revokeUserSession(selectedDevice.token);

    const selectedRow = await prisma.session.findUnique({ where: { tokenHash: auth.hashSessionToken(selectedDevice.token) } });
    const otherRow = await prisma.session.findUnique({ where: { tokenHash: auth.hashSessionToken(otherDevice.token) } });

    expect(selectedRow?.revokedAt instanceof Date).toBe(true);
    expect(otherRow?.revokedAt).toBeNull();
    expect(await auth.currentUser()).toBeNull();
    integrationState.cookieToken = otherDevice.token;
    expect((await auth.currentUser())?.id).toBe(userId);
  });

  it("enforces unique token hashes and the session user foreign key", async () => {
    const tokenHash = createHash("sha256").update(randomBytes(32)).digest("hex");
    ownedSessionHashes.add(tokenHash);
    await prisma.session.create({ data: { tokenHash, userId, authVersion: 2, expiresAt: new Date(Date.now() + 60_000) } });

    let uniqueConstraintCode: string | undefined;
    try {
      await prisma.session.create({ data: { tokenHash, userId, authVersion: 2, expiresAt: new Date(Date.now() + 60_000) } });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError) uniqueConstraintCode = error.code;
    }

    let foreignKeyCode: string | undefined;
    const missingUserTokenHash = createHash("sha256").update(randomBytes(32)).digest("hex");
    ownedSessionHashes.add(missingUserTokenHash);
    try {
      await prisma.session.create({
        data: {
          tokenHash: missingUserTokenHash,
          userId: `missing-${runId}`,
          authVersion: 2,
          expiresAt: new Date(Date.now() + 60_000),
        },
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError) foreignKeyCode = error.code;
    }

    expect(uniqueConstraintCode).toBe("P2002");
    expect(foreignKeyCode).toBe("P2003");
  });

  it("cascades user deletion to that user's sessions", async () => {
    const cascadeEmail = `auth-cascade-${runId}@example.invalid`;
    const cascadeUser = await prisma.user.create({
      data: {
        email: cascadeEmail,
        displayName: "Synthetic Cascade Test User",
        role: "ADMIN",
        practiceId,
      },
    });
    createdUserRecords.push({ id: cascadeUser.id, email: cascadeUser.email, practiceId });
    const tokenHash = createHash("sha256").update(randomBytes(32)).digest("hex");
    ownedSessionHashes.add(tokenHash);
    await prisma.session.create({ data: { tokenHash, userId: cascadeUser.id, authVersion: 2, expiresAt: new Date(Date.now() + 60_000) } });

    await prisma.user.delete({ where: { id: cascadeUser.id } });

    expect(await prisma.session.count({ where: { tokenHash } })).toBe(0);
  });
});
