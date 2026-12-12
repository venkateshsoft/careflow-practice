import { beforeEach, describe, expect, it, vi } from "vitest";
import { Role } from "@prisma/client";

const mocks = vi.hoisted(() => ({
  transaction: vi.fn(), practiceFindUnique: vi.fn(), practiceUpdateMany: vi.fn(),
  userCount: vi.fn(), userFindFirst: vi.fn(), userUpdateMany: vi.fn(), auditCreate: vi.fn(),
  queryRaw: vi.fn(),
}));
vi.mock("@/lib/db", () => ({ db: {
  practice: { findUnique: mocks.practiceFindUnique },
  user: { count: mocks.userCount, findFirst: mocks.userFindFirst },
  $transaction: mocks.transaction,
} }));

import { AdminBootstrapError, bootstrapFirstAdmin, bootstrapSecretMatches, getAdminBootstrapConfig, isAdminBootstrapAvailable } from "./admin-bootstrap";

const secret = "synth-only-bootstrap-secret-that-is-long-enough";
const password = "First-Admin-Synthetic-Password-123";

function configureWindow(expiresAt = new Date(Date.now() + 60 * 60 * 1000)) {
  vi.stubEnv("CAREFLOW_ADMIN_BOOTSTRAP_ENABLED", "1");
  vi.stubEnv("CAREFLOW_ADMIN_BOOTSTRAP_SECRET", secret);
  vi.stubEnv("CAREFLOW_ADMIN_BOOTSTRAP_EXPIRES_AT", expiresAt.toISOString());
}

describe("one-time first administrator bootstrap", () => {
  beforeEach(() => {
    vi.unstubAllEnvs();
    vi.clearAllMocks();
    const tx = {
      practice: { findUnique: mocks.practiceFindUnique, updateMany: mocks.practiceUpdateMany },
      user: { count: mocks.userCount, findFirst: mocks.userFindFirst, updateMany: mocks.userUpdateMany },
      auditEvent: { create: mocks.auditCreate },
      $queryRaw: mocks.queryRaw,
    };
    mocks.transaction.mockImplementation(async (callback: (value: typeof tx) => unknown) => callback(tx));
    mocks.practiceFindUnique.mockResolvedValue({ adminBootstrapUsedAt: null });
    mocks.practiceUpdateMany.mockResolvedValue({ count: 1 });
    mocks.userCount.mockResolvedValue(0);
    mocks.userFindFirst.mockResolvedValue({ id: "demo-admin" });
    mocks.userUpdateMany.mockResolvedValue({ count: 1 });
    mocks.auditCreate.mockResolvedValue({ id: "audit-1" });
    mocks.queryRaw.mockResolvedValue([{ id: "demo-admin" }]);
  });

  it("requires explicit enablement and a short expiry window", () => {
    expect(getAdminBootstrapConfig()).toBeNull();
    configureWindow(new Date(Date.now() + 25 * 60 * 60 * 1000));
    expect(getAdminBootstrapConfig()).toBeNull();
    configureWindow();
    expect(getAdminBootstrapConfig()).toEqual({ secret, expiresAt: expect.any(Date) });
  });

  it("compares secrets without revealing length or content differences", () => {
    expect(bootstrapSecretMatches(secret, secret)).toBe(true);
    expect(bootstrapSecretMatches("wrong secret", secret)).toBe(false);
    expect(bootstrapSecretMatches("x".repeat(513), secret)).toBe(false);
  });

  it("rejects an invalid secret before starting a transaction", async () => {
    configureWindow();
    await expect(bootstrapFirstAdmin("wrong secret", password)).rejects.toBeInstanceOf(AdminBootstrapError);
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it("sets only the seeded clinic administrator once and audits without secrets", async () => {
    configureWindow();
    await bootstrapFirstAdmin(secret, password);
    expect(mocks.practiceFindUnique).toHaveBeenCalledWith({ where: { id: "demo-practice" }, select: { adminBootstrapUsedAt: true } });
    expect(mocks.userCount).toHaveBeenCalledWith({ where: { practiceId: "demo-practice", role: Role.ADMIN, active: true, passwordHash: { not: null } } });
    expect(mocks.userFindFirst).toHaveBeenCalledWith({ where: {
      id: "demo-admin", email: "admin@careflow.demo", role: Role.ADMIN, active: true,
      practiceId: "demo-practice", passwordHash: null,
    }, select: { id: true } });
    expect(mocks.queryRaw).toHaveBeenCalledOnce();
    expect(mocks.queryRaw.mock.calls[0].slice(1)).toEqual(expect.arrayContaining(["demo-practice", expect.any(Date), "demo-admin", "admin@careflow.demo", expect.any(Date)]));
    expect(mocks.auditCreate).toHaveBeenCalledWith({ data: {
      action: "USER_ADMIN_BOOTSTRAPPED", entityType: "User", entityId: "demo-admin",
      actorId: null, practiceId: "demo-practice", metadata: { bootstrap: true },
    } });
    expect(JSON.stringify(mocks.auditCreate.mock.calls)).not.toContain(secret);
    expect(JSON.stringify(mocks.auditCreate.mock.calls)).not.toContain(password);
    mocks.practiceFindUnique.mockResolvedValue({ adminBootstrapUsedAt: new Date() });
    await expect(isAdminBootstrapAvailable()).resolves.toBe(false);
  });

  it("refuses a used bootstrap marker and an already credentialed administrator", async () => {
    configureWindow();
    mocks.practiceFindUnique.mockResolvedValue({ adminBootstrapUsedAt: new Date() });
    await expect(bootstrapFirstAdmin(secret, password)).rejects.toBeInstanceOf(AdminBootstrapError);
    expect(mocks.userUpdateMany).not.toHaveBeenCalled();

    mocks.practiceFindUnique.mockResolvedValue({ adminBootstrapUsedAt: null });
    mocks.userCount.mockResolvedValue(1);
    await expect(bootstrapFirstAdmin(secret, password)).rejects.toBeInstanceOf(AdminBootstrapError);
    expect(mocks.queryRaw).not.toHaveBeenCalled();
  });

  it("does not commit if the transaction reaches the atomic credential update after expiry", async () => {
    const expiresAt = new Date(Date.now() + 700);
    configureWindow(expiresAt);
    mocks.queryRaw.mockImplementation(async (_query: unknown, ...values: unknown[]) => {
      const expiry = values.find((value): value is Date => value instanceof Date);
      if (expiry && Date.now() < expiry.getTime()) await new Promise((resolve) => setTimeout(resolve, expiry.getTime() - Date.now() + 5));
      return [];
    });
    await expect(bootstrapFirstAdmin(secret, password)).rejects.toMatchObject({ code: "NOT_AVAILABLE" });
    expect(mocks.auditCreate).not.toHaveBeenCalled();
  });
});
