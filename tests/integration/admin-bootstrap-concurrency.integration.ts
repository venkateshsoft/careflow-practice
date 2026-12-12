import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PrismaClient, Role } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hashPassword } from "@/lib/password";
import { commitAdminBootstrapCredential } from "@/lib/admin-bootstrap-transaction";

const enabled = process.env.CAREFLOW_RUN_PG_INTEGRATION === "1";
const integrationDescribe = enabled ? describe : describe.skip;
const expectedHost = "ep-winter-star-bih7m6jz-pooler.c-5.ap-southeast-1.aws.neon.tech";
let prisma: PrismaClient | undefined;
let practiceId: string | undefined;
let userId: string | undefined;

function loadTestDatabaseUrl(): string {
  const contents = readFileSync(join(process.cwd(), ".env.test.local"), "utf8");
  const line = contents.split(/\r?\n/).find((entry) => /^\s*(?:export\s+)?TEST_DATABASE_URL\s*=/.test(entry));
  if (!line) throw new Error("TEST_DATABASE_URL is not configured in .env.test.local");
  const raw = line.replace(/^\s*(?:export\s+)?TEST_DATABASE_URL\s*=\s*/, "").trim();
  const value = raw.startsWith("\"") && raw.endsWith("\"") ? raw.slice(1, -1) : raw.startsWith("'") && raw.endsWith("'") ? raw.slice(1, -1) : raw;
  const url = new URL(value);
  if (url.hostname !== expectedHost || url.pathname !== "/neondb" || url.searchParams.get("sslmode") !== "require") {
    throw new Error("Bootstrap concurrency test refused: TEST_DATABASE_URL is not the approved test endpoint");
  }
  return value;
}

integrationDescribe("PostgreSQL first-admin bootstrap concurrency", () => {
  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: loadTestDatabaseUrl() } }, log: [] });
  });

  afterAll(async () => {
    if (prisma && practiceId && userId) {
      await prisma.auditEvent.deleteMany({ where: { practiceId, entityId: userId, action: "USER_ADMIN_BOOTSTRAPPED" } });
      await prisma.user.deleteMany({ where: { id: userId, practiceId } });
      await prisma.practice.deleteMany({ where: { id: practiceId } });
    }
    await prisma?.$disconnect();
  });

  it("commits one credential and one audit event for simultaneous attempts", async () => {
    if (!prisma) throw new Error("Integration database was not initialized");
    const suffix = randomUUID();
    practiceId = `cf-bootstrap-${suffix}`;
    userId = `cf-bootstrap-admin-${suffix}`;
    const email = `cf-bootstrap-${suffix}@example.test`;
    await prisma.practice.create({ data: { id: practiceId, name: "Synthetic bootstrap concurrency fixture", timezone: "UTC" } });
    await prisma.user.create({ data: { id: userId, email, displayName: "Synthetic Bootstrap Admin", role: Role.ADMIN, active: true, practiceId } });
    const passwordHash = await hashPassword("Synthetic-Only-Bootstrap-Password-2026");
    const identity = { practiceId, userId, email };
    const expiry = new Date(Date.now() + 5 * 60 * 1000);

    const results = await Promise.allSettled([
      commitAdminBootstrapCredential(prisma, identity, passwordHash, expiry),
      commitAdminBootstrapCredential(prisma, identity, passwordHash, expiry),
    ]);

    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(await prisma.auditEvent.count({ where: { practiceId, entityId: userId, action: "USER_ADMIN_BOOTSTRAPPED" } })).toBe(1);
    expect(await prisma.user.count({ where: { id: userId, practiceId, passwordHash: { not: null } } })).toBe(1);
    expect((await prisma.practice.findUnique({ where: { id: practiceId }, select: { adminBootstrapUsedAt: true } }))?.adminBootstrapUsedAt).not.toBeNull();
  }, 30_000);
});
