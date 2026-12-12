import { Prisma, PrismaClient, Role } from "@prisma/client";

export class AdminBootstrapCommitError extends Error {
  constructor(readonly code: string) { super(code); }
}

export type BootstrapIdentity = { practiceId: string; userId: string; email: string };
type TransactionHost = Pick<PrismaClient, "$transaction">;

/** Internal transaction core, also exercised by the opt-in PostgreSQL concurrency test. */
export async function commitAdminBootstrapCredential(
  client: TransactionHost,
  identity: BootstrapIdentity,
  passwordHash: string,
  expiresAt: Date,
): Promise<void> {
  await client.$transaction(async (tx) => {
    const practice = await tx.practice.findUnique({ where: { id: identity.practiceId }, select: { adminBootstrapUsedAt: true } });
    if (!practice || practice.adminBootstrapUsedAt !== null) throw new AdminBootstrapCommitError("NOT_AVAILABLE");
    const credentialedAdmins = await tx.user.count({ where: { practiceId: identity.practiceId, role: Role.ADMIN, active: true, passwordHash: { not: null } } });
    if (credentialedAdmins !== 0) throw new AdminBootstrapCommitError("NOT_AVAILABLE");
    const admin = await tx.user.findFirst({ where: {
      id: identity.userId, email: identity.email, role: Role.ADMIN, active: true,
      practiceId: identity.practiceId, passwordHash: null,
    }, select: { id: true } });
    if (!admin) throw new AdminBootstrapCommitError("NOT_AVAILABLE");

    const updated = await tx.$queryRaw<Array<{ id: string }>>`
      WITH claimed AS (
        UPDATE "Practice"
        SET "adminBootstrapUsedAt" = clock_timestamp()
        WHERE "id" = ${identity.practiceId}
          AND "adminBootstrapUsedAt" IS NULL
          AND clock_timestamp() < ${expiresAt}
        RETURNING "id"
      ), credentialed AS (
        UPDATE "User" AS target
        SET "passwordHash" = ${passwordHash}, "mustChangePassword" = false, "passwordExpiresAt" = NULL
        FROM claimed
        WHERE target."id" = ${identity.userId}
          AND target."email" = ${identity.email}
          AND target."role" = 'ADMIN'::"Role"
          AND target."active" = true
          AND target."practiceId" = claimed."id"
          AND target."passwordHash" IS NULL
          AND clock_timestamp() < ${expiresAt}
        RETURNING target."id"
      )
      SELECT "id" FROM credentialed
    `;
    if (updated.length !== 1) throw new AdminBootstrapCommitError("NOT_AVAILABLE");
    await tx.auditEvent.create({ data: {
      action: "USER_ADMIN_BOOTSTRAPPED", entityType: "User", entityId: admin.id,
      actorId: null, practiceId: identity.practiceId, metadata: { bootstrap: true },
    } });
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}
