import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  deleteMany: vi.fn(), findMany: vi.fn(), findUnique: vi.fn(), upsert: vi.fn(), queryRaw: vi.fn(), transaction: vi.fn(),
}));
vi.mock("@/lib/db", () => ({
  db: {
    loginThrottle: { deleteMany: mocks.deleteMany, findMany: mocks.findMany, findUnique: mocks.findUnique },
    $transaction: mocks.transaction,
  },
}));

import { isLoginBlocked, loginThrottleKeys, normalizedClientAddress, recordFailedLogin, reserveAccountLoginAttempt, type ThrottleKey } from "./login-throttle";

const rows = new Map<string, { keyHash: string; failures: number; windowStartedAt: Date; blockedUntil: Date | null; expiresAt: Date }>();
const lockTails = new Map<string, Promise<void>>();

describe("server-side login throttling", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    rows.clear();
    lockTails.clear();
    mocks.deleteMany.mockResolvedValue({ count: 0 });
    mocks.findMany.mockResolvedValue([]);
    mocks.findUnique.mockImplementation(async ({ where }: { where: { keyHash: string } }) => rows.get(where.keyHash) ?? null);
    mocks.upsert.mockImplementation(async ({ where, create, update }: { where: { keyHash: string }; create: { keyHash: string } & Record<string, unknown>; update: Record<string, unknown> }) => {
      const row = { ...rows.get(where.keyHash), ...create, ...update } as { keyHash: string; failures: number; windowStartedAt: Date; blockedUntil: Date | null; expiresAt: Date };
      rows.set(where.keyHash, row);
      return row;
    });
    mocks.transaction.mockImplementation(async (callback: (tx: unknown) => unknown) => {
      const releases: Array<() => void> = [];
      const tx = {
        $queryRaw: async (_query: unknown, keyHash: string) => {
          const prior = lockTails.get(keyHash) ?? Promise.resolve();
          let release!: () => void;
          const current = new Promise<void>((resolve) => { release = resolve; });
          lockTails.set(keyHash, prior.then(() => current));
          await prior;
          releases.push(release);
          return mocks.queryRaw();
        },
        loginThrottle: { findUnique: mocks.findUnique, upsert: mocks.upsert },
      };
      try { return await callback(tx); }
      finally { for (const release of releases.reverse()) release(); }
    });
  });

  it("normalizes trusted address metadata and hashes account/address keys", () => {
    expect(normalizedClientAddress("192.0.2.1")).toBe("192.0.2.1");
    expect(normalizedClientAddress(null)).toBe("unknown");
    expect(normalizedClientAddress("not-an-ip")).toBe("unknown");
    const keys = loginThrottleKeys("Admin@CareFlow.demo", "192.0.2.1");
    expect(keys).toHaveLength(3);
    expect(keys[0].keyHash).toMatch(/^[a-f0-9]{64}$/);
    expect(keys.map((key) => key.keyHash).join()).not.toContain("admin@careflow.demo");
    expect(keys[1].limit).toBeLessThan(keys[2].limit);
    const anotherAddress = loginThrottleKeys("admin@careflow.demo", "192.0.2.2");
    expect(keys[0].keyHash).toBe(anotherAddress[0].keyHash);
    expect(keys[1].keyHash).not.toBe(anotherAddress[1].keyHash);
    expect(loginThrottleKeys("admin@careflow.demo", "unknown")).toHaveLength(2);
  });

  it("blocks a key until its progressive delay expires", async () => {
    const now = new Date();
    const key: ThrottleKey = { keyHash: "a".repeat(64), limit: 2, windowMs: 60_000, baseDelayMs: 1_000, maxDelayMs: 10_000 };
    mocks.findMany.mockResolvedValue([{ blockedUntil: new Date(now.getTime() + 10_000) }]);
    await expect(isLoginBlocked([key], now)).resolves.toBe(true);
    expect(mocks.findMany).toHaveBeenCalledWith({ where: { keyHash: { in: [key.keyHash] }, expiresAt: { gt: now } }, select: { blockedUntil: true } });
  });

  it("applies progressively longer delays after repeated failures", async () => {
    const now = new Date();
    const key: ThrottleKey = { keyHash: "b".repeat(64), limit: 2, windowMs: 60_000, baseDelayMs: 1_000, maxDelayMs: 10_000 };
    await recordFailedLogin([key], now);
    expect(rows.get(key.keyHash)?.blockedUntil).toBeNull();
    await recordFailedLogin([key], new Date(now.getTime() + 1));
    expect(rows.get(key.keyHash)?.blockedUntil?.getTime()).toBe(now.getTime() + 1 + 1_000);
    await recordFailedLogin([key], new Date(now.getTime() + 1_002));
    expect(rows.get(key.keyHash)?.blockedUntil?.getTime()).toBe(now.getTime() + 1_002 + 2_000);
    expect(rows.get(key.keyHash)?.expiresAt.getTime()).toBeGreaterThan(now.getTime() + 24 * 60 * 60 * 1000 - 5_000);
  });

  it("tracks distributed account risk without hard-locking a correct login", async () => {
    const first = loginThrottleKeys("doctor@example.test", "192.0.2.10");
    const second = loginThrottleKeys("doctor@example.test", "198.51.100.8");
    for (let index = 0; index < 5; index += 1) {
      await reserveAccountLoginAttempt(first[0], new Date(Date.now() + index));
      await recordFailedLogin(first, new Date(Date.now() + index));
      await reserveAccountLoginAttempt(second[0], new Date(Date.now() + index));
      await recordFailedLogin(second, new Date(Date.now() + index));
    }
    const risk = first.find((key) => key.scope === "account-risk")!;
    expect(rows.get(risk.keyHash)?.failures).toBe(10);
    await expect(isLoginBlocked([risk])).resolves.toBe(false);
    const delay = await reserveAccountLoginAttempt(risk);
    expect(delay).toBeGreaterThan(0);
    expect(delay).toBeLessThanOrEqual(4_000);
  });

  it("serializes concurrent failed attempts so account counters cannot be lost", async () => {
    const keys = loginThrottleKeys("concurrent@example.test", "203.0.113.4");
    const delays = await Promise.all(Array.from({ length: 12 }, (_, index) => reserveAccountLoginAttempt(keys[0], new Date(Date.now() + index))));
    const risk = keys.find((key) => key.scope === "account-risk")!;
    expect(rows.get(risk.keyHash)?.failures).toBe(12);
    expect(delays.filter((delay) => delay >= 250).length).toBeGreaterThan(1);
    expect(Math.max(...delays)).toBeLessThanOrEqual(4_000);
    await expect(isLoginBlocked([risk])).resolves.toBe(false);
  });

  it("stagger account attempts from different addresses without creating an account lock", async () => {
    const firstAddress = loginThrottleKeys("shared@example.test", "192.0.2.10");
    const secondAddress = loginThrottleKeys("shared@example.test", "198.51.100.20");
    const risk = firstAddress.find((key) => key.scope === "account-risk")!;

    const firstDelay = await reserveAccountLoginAttempt(risk, new Date(1_000_000));
    const secondDelay = await reserveAccountLoginAttempt(
      secondAddress.find((key) => key.scope === "account-risk")!,
      new Date(1_000_001),
    );

    expect(firstDelay).toBe(0);
    expect(secondDelay).toBeGreaterThan(200);
    await expect(isLoginBlocked([risk])).resolves.toBe(false);
    expect(rows.get(risk.keyHash)?.blockedUntil?.getTime()).toBeLessThanOrEqual(1_004_001);
  });
});
