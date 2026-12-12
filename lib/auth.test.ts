import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getCookie: vi.fn(),
  sessionFindUnique: vi.fn(),
  sessionCreate: vi.fn(),
  sessionUpdateMany: vi.fn(),
  transaction: vi.fn(),
}));

vi.mock("next/headers", () => ({
  cookies: vi.fn(async () => ({ get: mocks.getCookie })),
}));
vi.mock("@/lib/db", () => ({
  db: {
    session: {
      findUnique: mocks.sessionFindUnique,
      create: mocks.sessionCreate,
      updateMany: mocks.sessionUpdateMany,
    },
    $transaction: mocks.transaction,
  },
}));

import {
  createUserSession,
  currentUser,
  hashSessionToken,
  isValidSessionToken,
  revokeUserSession,
  SESSION_LIFETIME_SECONDS,
  SESSION_COOKIE_NAME,
  LEGACY_PASSWORDLESS_SESSION_COOKIE_NAME,
} from "./auth";

const token = Buffer.alloc(32, 7).toString("base64url");
const user = {
  id: "user-practice-b",
  email: "clinician@practice-b.demo",
  displayName: "Practice B Clinician",
  role: "PROVIDER",
  active: true,
  mustChangePassword: false,
  practiceId: "practice-b",
  practice: { id: "practice-b", name: "Practice B", timezone: "UTC", createdAt: new Date() },
};

function validSession(overrides: Record<string, unknown> = {}) {
  return {
    authVersion: 2,
    expiresAt: new Date(Date.now() + 60_000),
    revokedAt: null,
    user,
    ...overrides,
  };
}

describe("server-side authentication sessions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getCookie.mockImplementation((name: string) =>
      name === SESSION_COOKIE_NAME ? { value: token } : undefined,
    );
    mocks.sessionFindUnique.mockResolvedValue(validSession());
    mocks.sessionCreate.mockResolvedValue({ id: "session-1" });
    mocks.sessionUpdateMany.mockResolvedValue({ count: 1 });
    mocks.transaction.mockImplementation(async (callback: (tx: unknown) => unknown) => callback({
      session: {
        create: mocks.sessionCreate,
        updateMany: mocks.sessionUpdateMany,
      },
    }));
  });

  it("returns null when the session cookie is missing", async () => {
    mocks.getCookie.mockReturnValue(undefined);
    await expect(currentUser()).resolves.toBeNull();
    expect(mocks.sessionFindUnique).not.toHaveBeenCalled();
  });

  it("does not authenticate or look up the legacy email cookie", async () => {
    mocks.getCookie.mockImplementation((name: string) =>
      name === "careflow_demo_user" ? { value: "admin@careflow.demo" } : undefined,
    );
    await expect(currentUser()).resolves.toBeNull();
    expect(mocks.sessionFindUnique).not.toHaveBeenCalled();
  });

  it("rejects tokens in the pre-cutover passwordless session cookie", async () => {
    mocks.getCookie.mockImplementation((name: string) => name === LEGACY_PASSWORDLESS_SESSION_COOKIE_NAME ? { value: token } : undefined);
    await expect(currentUser()).resolves.toBeNull();
    expect(mocks.sessionFindUnique).not.toHaveBeenCalled();
  });

  it("rejects database sessions created before the password-authentication cutover", async () => {
    mocks.sessionFindUnique.mockResolvedValue(validSession({ authVersion: 0 }));
    await expect(currentUser()).resolves.toBeNull();
  });

  it("rejects sessions issued by an incompatible authentication version", async () => {
    mocks.sessionFindUnique.mockResolvedValue(validSession({ authVersion: 1 }));
    await expect(currentUser()).resolves.toBeNull();
  });

  it("does not let a forged email-shaped cookie select a user", async () => {
    mocks.getCookie.mockReturnValue({ value: "admin@practice-b.demo" });
    await expect(currentUser()).resolves.toBeNull();
    expect(mocks.sessionFindUnique).not.toHaveBeenCalled();
  });

  it("resolves the user through a valid session using only the token hash", async () => {
    await expect(currentUser()).resolves.toEqual(user);
    expect(mocks.sessionFindUnique).toHaveBeenCalledWith({
      where: { tokenHash: hashSessionToken(token) },
      include: { user: { select: {
        id: true, email: true, displayName: true, role: true, active: true,
        practiceId: true, providerId: true, mustChangePassword: true,
        practice: { select: { id: true, name: true, timezone: true, createdAt: true } },
      } } },
    });
    expect(mocks.sessionFindUnique.mock.calls[0][0].where.tokenHash).not.toBe(token);
  });

  it("rejects an unknown session token", async () => {
    mocks.sessionFindUnique.mockResolvedValue(null);
    await expect(currentUser()).resolves.toBeNull();
  });

  it("rejects malformed session tokens before querying storage", async () => {
    mocks.getCookie.mockReturnValue({ value: "not-a-session-token" });
    await expect(currentUser()).resolves.toBeNull();
    expect(mocks.sessionFindUnique).not.toHaveBeenCalled();
    expect(isValidSessionToken("not-a-session-token")).toBe(false);
  });

  it("rejects expired sessions", async () => {
    mocks.sessionFindUnique.mockResolvedValue(validSession({ expiresAt: new Date(Date.now() - 1) }));
    await expect(currentUser()).resolves.toBeNull();
  });

  it("rejects revoked sessions", async () => {
    mocks.sessionFindUnique.mockResolvedValue(validSession({ revokedAt: new Date() }));
    await expect(currentUser()).resolves.toBeNull();
  });

  it("rejects inactive users even when their session is otherwise valid", async () => {
    mocks.sessionFindUnique.mockResolvedValue(validSession({ user: { ...user, active: false } }));
    await expect(currentUser()).resolves.toBeNull();
  });

  it("restricts temporary-password sessions to the password-change route", async () => {
    mocks.sessionFindUnique.mockResolvedValue(validSession({ user: { ...user, mustChangePassword: true } }));
    await expect(currentUser()).resolves.toBeNull();
    await expect(currentUser({ allowPasswordChange: true })).resolves.toEqual({ ...user, mustChangePassword: true });
  });

  it("derives role and practice from the validated server-side user record", async () => {
    const resolved = await currentUser();
    expect(resolved?.role).toBe("PROVIDER");
    expect(resolved?.practiceId).toBe("practice-b");
    expect(resolved?.email).toBe(user.email);
  });

  it("cannot select another practice by changing cookie contents", async () => {
    const otherToken = Buffer.alloc(32, 8).toString("base64url");
    mocks.getCookie.mockReturnValue({ value: otherToken });
    mocks.sessionFindUnique.mockResolvedValue(null);
    await expect(currentUser()).resolves.toBeNull();
    expect(mocks.sessionFindUnique).toHaveBeenCalledWith(expect.objectContaining({
      where: { tokenHash: hashSessionToken(otherToken) },
    }));
  });

  it("fails closed when session storage is unavailable", async () => {
    mocks.sessionFindUnique.mockRejectedValue(new Error("storage failure"));
    await expect(currentUser()).resolves.toBeNull();
  });

  it("issues a fresh 256-bit token and stores only its SHA-256 hash", async () => {
    const before = Date.now();
    const issued = await createUserSession("user-1");
    const after = Date.now();

    expect(isValidSessionToken(issued.token)).toBe(true);
    expect(issued.token).toHaveLength(43);
    expect(issued.expiresAt.getTime()).toBeGreaterThanOrEqual(before + SESSION_LIFETIME_SECONDS * 1000);
    expect(issued.expiresAt.getTime()).toBeLessThanOrEqual(after + SESSION_LIFETIME_SECONDS * 1000);
    expect(mocks.sessionCreate).toHaveBeenCalledWith({
      data: {
        tokenHash: createHash("sha256").update(issued.token, "utf8").digest("hex"),
        authVersion: 2,
        userId: "user-1",
        expiresAt: issued.expiresAt,
      },
    });
    expect(JSON.stringify(mocks.sessionCreate.mock.calls[0])).not.toContain(issued.token);
  });

  it("rotates an existing browser session by revoking its old hash atomically", async () => {
    const issued = await createUserSession("user-2", token);
    expect(mocks.sessionUpdateMany).toHaveBeenCalledWith({
      where: { tokenHash: hashSessionToken(token), revokedAt: null },
      data: { revokedAt: expect.any(Date) },
    });
    expect(mocks.sessionCreate).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        tokenHash: hashSessionToken(issued.token),
        userId: "user-2",
      }),
    }));
    expect(mocks.transaction).toHaveBeenCalledOnce();
    expect(issued.token).not.toBe(token);
  });

  it("allows multiple independent sessions for the same user", async () => {
    const firstDevice = await createUserSession("user-3");
    const secondDevice = await createUserSession("user-3");

    expect(firstDevice.token).not.toBe(secondDevice.token);
    expect(mocks.sessionCreate).toHaveBeenCalledTimes(2);
    expect(mocks.sessionCreate.mock.calls.map(([call]) => call.data)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ userId: "user-3", tokenHash: hashSessionToken(firstDevice.token) }),
        expect.objectContaining({ userId: "user-3", tokenHash: hashSessionToken(secondDevice.token) }),
      ]),
    );
    expect(mocks.sessionUpdateMany).not.toHaveBeenCalled();
  });

  it("logs out one device without revoking another device session", async () => {
    const currentDeviceToken = token;
    const otherDeviceToken = Buffer.alloc(32, 9).toString("base64url");
    const activeTokenHashes = new Set([
      hashSessionToken(currentDeviceToken),
      hashSessionToken(otherDeviceToken),
    ]);
    mocks.sessionUpdateMany.mockImplementation(async ({ where }: { where: { tokenHash: string } }) => {
      activeTokenHashes.delete(where.tokenHash);
      return { count: 1 };
    });

    await revokeUserSession(currentDeviceToken);

    expect(activeTokenHashes).toEqual(new Set([hashSessionToken(otherDeviceToken)]));
    expect(mocks.sessionUpdateMany).toHaveBeenCalledOnce();
    expect(mocks.sessionUpdateMany).toHaveBeenCalledWith({
      where: { tokenHash: hashSessionToken(currentDeviceToken), revokedAt: null },
      data: { revokedAt: expect.any(Date) },
    });
    expect(JSON.stringify(mocks.sessionUpdateMany.mock.calls)).not.toContain(
      hashSessionToken(otherDeviceToken),
    );
  });

  it("preserves unrelated sessions when rotating one device token", async () => {
    const unrelatedDeviceToken = Buffer.alloc(32, 10).toString("base64url");
    const activeTokenHashes = new Set([
      hashSessionToken(token),
      hashSessionToken(unrelatedDeviceToken),
    ]);
    mocks.sessionUpdateMany.mockImplementation(async ({ where }: { where: { tokenHash: string } }) => {
      activeTokenHashes.delete(where.tokenHash);
      return { count: 1 };
    });

    const rotatedSession = await createUserSession("user-4", token);

    expect(activeTokenHashes).toEqual(new Set([hashSessionToken(unrelatedDeviceToken)]));
    const updateWhere = mocks.sessionUpdateMany.mock.calls[0][0].where;
    expect(updateWhere).toEqual({ tokenHash: hashSessionToken(token), revokedAt: null });
    expect(updateWhere).not.toHaveProperty("userId");
    expect(JSON.stringify(updateWhere)).not.toContain(hashSessionToken(unrelatedDeviceToken));
    expect(mocks.sessionUpdateMany).toHaveBeenCalledOnce();
    expect(mocks.sessionCreate).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ tokenHash: hashSessionToken(rotatedSession.token) }),
    }));
  });

  it("revokes only a valid token by its hash", async () => {
    await revokeUserSession(token);
    expect(mocks.sessionUpdateMany).toHaveBeenCalledWith({
      where: { tokenHash: hashSessionToken(token), revokedAt: null },
      data: { revokedAt: expect.any(Date) },
    });
    mocks.sessionUpdateMany.mockClear();
    await revokeUserSession("forged");
    expect(mocks.sessionUpdateMany).not.toHaveBeenCalled();
  });
});
