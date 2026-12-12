import { beforeEach, describe, expect, it, vi } from "vitest";
import { Role } from "@prisma/client";

const mocks = vi.hoisted(() => ({
  transaction: vi.fn(),
  userCreate: vi.fn(),
  userFindFirst: vi.fn(),
  userUpdateMany: vi.fn(),
  userCount: vi.fn(),
  providerFindFirst: vi.fn(),
  sessionUpdateMany: vi.fn(),
  auditCreate: vi.fn(),
}));

vi.mock("@/lib/db", () => ({ db: { $transaction: mocks.transaction, user: { findFirst: mocks.userFindFirst } } }));

import { canManageUsers, changeOwnPassword, createStaffAccount, setTemporaryPassword, updateStaffAccount, UserManagementError } from "./user-management";
import { hashPassword, verifyPassword } from "./password";

const admin = { id: "admin-a", role: "ADMIN", active: true, practiceId: "practice-a" };
const oldProvider = { id: "provider-user", role: Role.PROVIDER, active: true, providerId: "provider-a", email: "doctor@example.test" };

function setup(options: { existing?: unknown; provider?: unknown; admins?: number } = {}) {
  const tx = {
    user: {
      create: mocks.userCreate,
      findFirst: mocks.userFindFirst,
      updateMany: mocks.userUpdateMany,
      count: mocks.userCount,
    },
    provider: { findFirst: mocks.providerFindFirst },
    session: { updateMany: mocks.sessionUpdateMany },
    auditEvent: { create: mocks.auditCreate },
  };
  mocks.transaction.mockImplementation(async (callback: (value: typeof tx) => unknown) => callback(tx));
  mocks.userFindFirst.mockResolvedValue(options.existing ?? oldProvider);
  mocks.providerFindFirst.mockResolvedValue(options.provider ?? { id: "provider-a" });
  mocks.userCreate.mockResolvedValue({ id: "new-user", role: Role.PROVIDER, active: true, providerId: "provider-a" });
  mocks.userUpdateMany.mockResolvedValue({ count: 1 });
  mocks.userCount.mockResolvedValue(options.admins ?? 2);
  mocks.sessionUpdateMany.mockResolvedValue({ count: 1 });
  mocks.auditCreate.mockResolvedValue({ id: "audit-1" });
}

describe("User Management authorization and invariants", () => {
  beforeEach(() => { vi.clearAllMocks(); setup(); });

  it("allows only an active administrator to manage accounts", () => {
    expect(canManageUsers(admin)).toBe(true);
    expect(canManageUsers({ ...admin, role: "PROVIDER" })).toBe(false);
    expect(canManageUsers({ ...admin, active: false })).toBe(false);
    expect(canManageUsers(null)).toBe(false);
  });

  it("creates a provider only when the linked profile belongs to the actor's practice", async () => {
    await createStaffAccount(admin, {
      displayName: "Demo Physician", email: "doctor@example.test", role: Role.PROVIDER,
      providerId: "provider-a", password: "Synthetic-Only-Password-123",
    });
    expect(mocks.providerFindFirst).toHaveBeenCalledWith({ where: { id: "provider-a", practiceId: "practice-a", active: true }, select: { id: true } });
    expect(mocks.userCreate.mock.calls[0][0].data).toEqual(expect.objectContaining({ practiceId: "practice-a", mustChangePassword: true, passwordHash: expect.stringMatching(/^scrypt\$/) }));
    expect(mocks.auditCreate).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ action: "USER_CREATED", actorId: admin.id, practiceId: admin.practiceId }) }));
    expect(JSON.stringify(mocks.auditCreate.mock.calls)).not.toContain("Synthetic-Only-Password-123");
  });

  it("rejects another practice's provider mapping without creating an account", async () => {
    mocks.providerFindFirst.mockResolvedValue(null);
    await expect(createStaffAccount(admin, {
      displayName: "Wrong Clinic", email: "wrong@example.test", role: Role.PROVIDER,
      providerId: "provider-b", password: "Synthetic-Only-Password-123",
    })).rejects.toMatchObject({ code: "INVALID_PROVIDER_MAPPING" });
    expect(mocks.userCreate).not.toHaveBeenCalled();
  });

  it("rejects physician self role or provider changes before starting a transaction", async () => {
    await expect(updateStaffAccount({ id: "provider-user", role: "PROVIDER", active: true, practiceId: "practice-a" }, "provider-user", {
      displayName: "No", email: "no@example.test", role: Role.PROVIDER, providerId: "provider-a", active: true,
    })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it("looks up an editable account only within the acting practice", async () => {
    mocks.userFindFirst.mockResolvedValue(null);
    await expect(updateStaffAccount(admin, "user-from-practice-b", {
      displayName: "No access", email: "no@example.test", role: Role.RECEPTIONIST, providerId: null, active: true,
    })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(mocks.userFindFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "user-from-practice-b", practiceId: "practice-a" } }));
    expect(mocks.userUpdateMany).not.toHaveBeenCalled();
  });

  it("prevents self-deactivation and self role or provider mapping changes", async () => {
    mocks.userFindFirst.mockResolvedValue({ id: admin.id, role: Role.ADMIN, active: true, providerId: null, email: "admin@example.test" });
    await expect(updateStaffAccount(admin, admin.id, {
      displayName: "Admin", email: "admin@example.test", role: Role.ADMIN, providerId: null, active: false,
    })).rejects.toMatchObject({ code: "SELF_SECURITY_CHANGE" });
    expect(mocks.userUpdateMany).not.toHaveBeenCalled();
  });

  it("prevents removal of the last active administrator", async () => {
    mocks.userFindFirst.mockResolvedValue({ id: "admin-b", role: Role.ADMIN, active: true, providerId: null, email: "other@example.test" });
    mocks.userCount.mockResolvedValue(1);
    await expect(updateStaffAccount(admin, "admin-b", {
      displayName: "Other Admin", email: "other@example.test", role: Role.ADMIN, providerId: null, active: false,
    })).rejects.toBeInstanceOf(UserManagementError);
    expect(mocks.userUpdateMany).not.toHaveBeenCalled();
    expect(mocks.auditCreate).not.toHaveBeenCalled();
  });

  it("does not reactivate a provider account while its linked profile is inactive", async () => {
    mocks.userFindFirst.mockResolvedValue({ ...oldProvider, active: false });
    mocks.providerFindFirst.mockResolvedValue(null);
    await expect(updateStaffAccount(admin, "provider-user", {
      displayName: "Doctor", email: "doctor@example.test", role: Role.PROVIDER, providerId: "provider-a", active: true,
    })).rejects.toMatchObject({ code: "INVALID_PROVIDER_MAPPING" });
    expect(mocks.providerFindFirst).toHaveBeenCalledWith({ where: { id: "provider-a", practiceId: "practice-a", active: true }, select: { id: true } });
    expect(mocks.userUpdateMany).not.toHaveBeenCalled();
  });

  it("deactivation revokes every active target session and records the status audit", async () => {
    mocks.providerFindFirst.mockResolvedValue({ id: "provider-a" });
    await updateStaffAccount(admin, "provider-user", {
      displayName: "Doctor", email: "doctor@example.test", role: Role.PROVIDER, providerId: "provider-a", active: false,
    });
    expect(mocks.userUpdateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "provider-user", practiceId: "practice-a" }, data: expect.objectContaining({ active: false }) }));
    expect(mocks.sessionUpdateMany).toHaveBeenCalledWith({ where: { userId: "provider-user", revokedAt: null }, data: { revokedAt: expect.any(Date) } });
    expect(mocks.auditCreate).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ action: "USER_DEACTIVATED", entityId: "provider-user" }) }));
    expect(mocks.providerFindFirst).toHaveBeenCalledWith({ where: { id: "provider-a", practiceId: "practice-a" }, select: { id: true } });
  });

  it("role and provider mapping changes revoke sessions and create an audit record", async () => {
    await updateStaffAccount(admin, "provider-user", {
      displayName: "Doctor", email: "doctor@example.test", role: Role.CLINICAL_STAFF, providerId: null, active: true,
    });
    expect(mocks.sessionUpdateMany).toHaveBeenCalledOnce();
    expect(mocks.auditCreate).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ action: "USER_ROLE_CHANGED", metadata: expect.objectContaining({ roleChanged: true, providerChanged: true }) }) }));
  });

  it("sets only a temporary password hash, invalidates sessions, and audits no secret", async () => {
    mocks.userFindFirst.mockResolvedValue({ id: "provider-user", active: true });
    const password = "Another-Synthetic-Password-123";
    await setTemporaryPassword(admin, "provider-user", password);
    const updateData = mocks.userUpdateMany.mock.calls.at(-1)?.[0].data;
    expect(updateData.mustChangePassword).toBe(true);
    expect(updateData.passwordExpiresAt.getTime()).toBeGreaterThan(Date.now());
    expect(updateData.passwordExpiresAt.getTime()).toBeLessThanOrEqual(Date.now() + 24 * 60 * 60 * 1000);
    expect(updateData.passwordHash).not.toBe(password);
    await expect(verifyPassword(password, updateData.passwordHash)).resolves.toBe(true);
    expect(mocks.sessionUpdateMany).toHaveBeenCalledOnce();
    expect(mocks.auditCreate).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ action: "USER_PASSWORD_RESET", metadata: { temporary: true } }) }));
    expect(JSON.stringify(mocks.auditCreate.mock.calls)).not.toContain(password);
  });

  it("requires the current password and invalidates sessions after a self-service change", async () => {
    const currentPassword = "Current-Synthetic-Password-123";
    const newPassword = "New-Synthetic-Password-456";
    mocks.userFindFirst.mockResolvedValue({ passwordHash: await hashPassword(currentPassword) });
    await changeOwnPassword({ id: "provider-user", role: "PROVIDER", active: true, practiceId: "practice-a" }, currentPassword, newPassword);
    const data = mocks.userUpdateMany.mock.calls[0][0].data;
    expect(data.mustChangePassword).toBe(false);
    await expect(verifyPassword(newPassword, data.passwordHash)).resolves.toBe(true);
    expect(mocks.sessionUpdateMany).toHaveBeenCalledWith({ where: { userId: "provider-user", revokedAt: null }, data: { revokedAt: expect.any(Date) } });
    expect(mocks.auditCreate).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ action: "USER_PASSWORD_CHANGED", metadata: {} }) }));
  });

  it("does not overwrite a password reset committed after the current password was checked", async () => {
    const currentPassword = "Current-Synthetic-Password-123";
    const newPassword = "New-Synthetic-Password-456";
    const verifiedHash = await hashPassword(currentPassword);
    mocks.userFindFirst.mockResolvedValue({ passwordHash: verifiedHash });
    mocks.userUpdateMany.mockResolvedValueOnce({ count: 0 });

    await expect(changeOwnPassword(
      { id: "provider-user", role: "PROVIDER", active: true, practiceId: "practice-a" },
      currentPassword,
      newPassword,
    )).rejects.toMatchObject({ code: "CREDENTIALS_CHANGED" });

    expect(mocks.userUpdateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ passwordHash: verifiedHash }),
    }));
    expect(mocks.sessionUpdateMany).not.toHaveBeenCalled();
    expect(mocks.auditCreate).not.toHaveBeenCalled();
  });

  it("does not let a user satisfy forced password change by reusing the temporary password", async () => {
    const password = "Current-Synthetic-Password-123";
    mocks.userFindFirst.mockResolvedValue({ passwordHash: await hashPassword(password) });
    await expect(changeOwnPassword({ id: "provider-user", role: "PROVIDER", active: true, practiceId: "practice-a" }, password, password))
      .rejects.toMatchObject({ code: "PASSWORD_REUSE" });
    expect(mocks.userUpdateMany).not.toHaveBeenCalled();
    expect(mocks.auditCreate).not.toHaveBeenCalled();
  });
});
