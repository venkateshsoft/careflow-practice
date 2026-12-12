import { Prisma, Role } from "@prisma/client";
import { db } from "@/lib/db";
import { hashPassword, verifyPassword } from "@/lib/password";

export type ManagementActor = { id: string; role: string; active: boolean; practiceId: string };
export type StaffInput = { displayName: string; email: string; role: Role; providerId: string | null; password: string };
export type StaffUpdate = { displayName: string; email: string; role: Role; providerId: string | null; active: boolean };

export class UserManagementError extends Error {
  constructor(readonly code: string) { super(code); }
}

const ALLOWED_ROLES = new Set<Role>([Role.ADMIN, Role.PROVIDER, Role.CLINICAL_STAFF, Role.RECEPTIONIST, Role.BILLING]);
export const TEMPORARY_PASSWORD_LIFETIME_MS = 24 * 60 * 60 * 1000;

export function canManageUsers(actor: ManagementActor | null): actor is ManagementActor {
  return Boolean(actor?.active && actor.role === Role.ADMIN && actor.practiceId);
}

function assertAdmin(actor: ManagementActor): void {
  if (!canManageUsers(actor)) throw new UserManagementError("FORBIDDEN");
}

function assertRoleProviderPair(role: Role, providerId: string | null): void {
  if (!ALLOWED_ROLES.has(role)) throw new UserManagementError("INVALID_ROLE");
  if ((role === Role.PROVIDER) !== Boolean(providerId)) throw new UserManagementError("INVALID_PROVIDER_MAPPING");
}

async function assertProvider(tx: Prisma.TransactionClient, practiceId: string, providerId: string | null, requireActive = true): Promise<void> {
  if (!providerId) return;
  const provider = await tx.provider.findFirst({ where: { id: providerId, practiceId, ...(requireActive ? { active: true } : {}) }, select: { id: true } });
  if (!provider) throw new UserManagementError("INVALID_PROVIDER_MAPPING");
}

async function revokeSessions(tx: Prisma.TransactionClient, userId: string): Promise<void> {
  await tx.session.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } });
}

export async function createStaffAccount(actor: ManagementActor, input: StaffInput): Promise<void> {
  assertAdmin(actor);
  assertRoleProviderPair(input.role, input.providerId);
  const passwordHash = await hashPassword(input.password);
  await db.$transaction(async (tx) => {
    await assertProvider(tx, actor.practiceId, input.providerId);
    const user = await tx.user.create({ data: {
      displayName: input.displayName, email: input.email, role: input.role,
      providerId: input.providerId, practiceId: actor.practiceId,
      passwordHash, mustChangePassword: true,
      passwordExpiresAt: new Date(Date.now() + TEMPORARY_PASSWORD_LIFETIME_MS),
    }, select: { id: true, role: true, active: true, providerId: true } });
    await tx.auditEvent.create({ data: {
      action: "USER_CREATED", entityType: "User", entityId: user.id,
      actorId: actor.id, practiceId: actor.practiceId,
      metadata: { role: user.role, active: user.active, providerId: user.providerId },
    } });
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}

export async function updateStaffAccount(actor: ManagementActor, targetId: string, input: StaffUpdate): Promise<void> {
  assertAdmin(actor);
  assertRoleProviderPair(input.role, input.providerId);
  await db.$transaction(async (tx) => {
    const old = await tx.user.findFirst({ where: { id: targetId, practiceId: actor.practiceId }, select: { id: true, role: true, active: true, providerId: true, email: true, displayName: true } });
    if (!old) throw new UserManagementError("NOT_FOUND");
    if (old.id === actor.id && (!input.active || old.role !== input.role || old.providerId !== input.providerId)) {
      throw new UserManagementError("SELF_SECURITY_CHANGE");
    }
    await assertProvider(tx, actor.practiceId, input.providerId, input.providerId !== old.providerId || (!old.active && input.active));
    const adminRemoved = old.role === Role.ADMIN && old.active && (input.role !== Role.ADMIN || !input.active);
    if (adminRemoved) {
      const count = await tx.user.count({ where: { practiceId: actor.practiceId, role: Role.ADMIN, active: true } });
      if (count <= 1) throw new UserManagementError("LAST_ACTIVE_ADMIN");
    }
    const updated = await tx.user.updateMany({ where: { id: old.id, practiceId: actor.practiceId }, data: {
      displayName: input.displayName, email: input.email, role: input.role,
      providerId: input.providerId, active: input.active,
    } });
    if (updated.count !== 1) throw new UserManagementError("NOT_FOUND");
    const roleChanged = old.role !== input.role;
    const statusChanged = old.active !== input.active;
    const providerChanged = old.providerId !== input.providerId;
    const emailChanged = old.email !== input.email;
    if (roleChanged || statusChanged || providerChanged || emailChanged) await revokeSessions(tx, old.id);
    const action = statusChanged
      ? (input.active ? "USER_ACTIVATED" : "USER_DEACTIVATED")
      : roleChanged ? "USER_ROLE_CHANGED"
      : providerChanged ? "USER_PROVIDER_MAPPED"
      : "USER_UPDATED";
    await tx.auditEvent.create({ data: {
      action, entityType: "User", entityId: old.id,
      actorId: actor.id, practiceId: actor.practiceId,
      metadata: {
        roleChanged, statusChanged, providerChanged, emailChanged,
        oldRole: old.role, newRole: input.role, oldActive: old.active, newActive: input.active,
        oldProviderId: old.providerId, newProviderId: input.providerId,
        oldDisplayName: old.displayName, newDisplayName: input.displayName,
        oldEmail: old.email, newEmail: input.email,
      },
    } });
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}

export async function setTemporaryPassword(actor: ManagementActor, targetId: string, temporaryPassword: string): Promise<void> {
  assertAdmin(actor);
  const passwordHash = await hashPassword(temporaryPassword);
  await db.$transaction(async (tx) => {
    const target = await tx.user.findFirst({ where: { id: targetId, practiceId: actor.practiceId }, select: { id: true, active: true } });
    if (!target) throw new UserManagementError("NOT_FOUND");
    if (!target.active) throw new UserManagementError("ACCOUNT_INACTIVE");
    await tx.user.updateMany({ where: { id: target.id, practiceId: actor.practiceId }, data: {
      passwordHash, mustChangePassword: true,
      passwordExpiresAt: new Date(Date.now() + TEMPORARY_PASSWORD_LIFETIME_MS),
    } });
    await revokeSessions(tx, target.id);
    await tx.auditEvent.create({ data: {
      action: "USER_PASSWORD_RESET", entityType: "User", entityId: target.id,
      actorId: actor.id, practiceId: actor.practiceId, metadata: { temporary: true },
    } });
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}

export async function changeOwnPassword(actor: ManagementActor, currentPassword: string, newPassword: string): Promise<void> {
  if (!actor.active) throw new UserManagementError("FORBIDDEN");
  const current = await db.user.findFirst({ where: { id: actor.id, practiceId: actor.practiceId, active: true }, select: { passwordHash: true } });
  if (!current?.passwordHash || !(await verifyPassword(currentPassword, current.passwordHash))) throw new UserManagementError("INVALID_CREDENTIALS");
  if (await verifyPassword(newPassword, current.passwordHash)) throw new UserManagementError("PASSWORD_REUSE");
  const passwordHash = await hashPassword(newPassword);
  await db.$transaction(async (tx) => {
    // Compare the verified credential again at commit so a concurrent admin
    // reset cannot be overwritten by this request's stale password check.
    const changed = await tx.user.updateMany({ where: {
      id: actor.id, practiceId: actor.practiceId, active: true, passwordHash: current.passwordHash,
    }, data: {
      passwordHash, mustChangePassword: false, passwordExpiresAt: null,
    } });
    if (changed.count !== 1) throw new UserManagementError("CREDENTIALS_CHANGED");
    await revokeSessions(tx, actor.id);
    await tx.auditEvent.create({ data: {
      action: "USER_PASSWORD_CHANGED", entityType: "User", entityId: actor.id,
      actorId: actor.id, practiceId: actor.practiceId, metadata: {},
    } });
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}
