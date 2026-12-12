import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  createUserSession: vi.fn(), cookieGet: vi.fn(), cookieSet: vi.fn(), cookieDelete: vi.fn(),
  userFindUnique: vi.fn(), verifyPassword: vi.fn(), redirect: vi.fn((path: string) => { throw new Error(`NEXT_REDIRECT:${path}`); }),
  isLoginBlocked: vi.fn(), reserveAccountLoginAttempt: vi.fn(), recordFailedLogin: vi.fn(), clearLoginFailures: vi.fn(),
  loginThrottleKeys: vi.fn(), normalizedClientAddress: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({
  createUserSession: mocks.createUserSession, LEGACY_DEMO_COOKIE_NAME: "careflow_demo_user",
  LEGACY_PASSWORDLESS_SESSION_COOKIE_NAME: "careflow_session",
  SESSION_COOKIE_NAME: "careflow_session_v2", SESSION_LIFETIME_SECONDS: 43200,
}));
vi.mock("@/lib/password", () => ({ verifyPassword: mocks.verifyPassword }));
vi.mock("@/lib/login-throttle", () => ({
  isLoginBlocked: mocks.isLoginBlocked, reserveAccountLoginAttempt: mocks.reserveAccountLoginAttempt, recordFailedLogin: mocks.recordFailedLogin,
  clearLoginFailures: mocks.clearLoginFailures, loginThrottleKeys: mocks.loginThrottleKeys,
  normalizedClientAddress: mocks.normalizedClientAddress,
}));
vi.mock("@/lib/db", () => ({ db: { user: { findUnique: mocks.userFindUnique } } }));
vi.mock("next/headers", () => ({
  cookies: vi.fn(async () => ({ get: mocks.cookieGet, set: mocks.cookieSet, delete: mocks.cookieDelete })),
  headers: vi.fn(async () => ({ get: (key: string) => key === "x-real-ip" ? "192.0.2.8" : null })),
}));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));

import LoginPage from "./page";

type ElementWithChildren = React.ReactElement<{ children?: React.ReactNode; action?: unknown }>;
function findFormAction(node: React.ReactNode): ((data: FormData) => Promise<unknown>) | null {
  if (Array.isArray(node)) { for (const child of node) { const result = findFormAction(child); if (result) return result; } return null; }
  if (!React.isValidElement(node)) return null;
  const element = node as ElementWithChildren;
  if (element.type === "form" && typeof element.props.action === "function") return element.props.action as (data: FormData) => Promise<unknown>;
  return findFormAction(element.props.children);
}
function form(email: string, password = "Synthetic-Only-Password-123") {
  const data = new FormData(); data.set("email", email); data.set("password", password); return data;
}

describe("password authenticated CareFlow login", () => {
  beforeEach(() => {
    vi.stubGlobal("React", React); vi.clearAllMocks();
    mocks.cookieGet.mockReturnValue(undefined);
    mocks.userFindUnique.mockResolvedValue({ id: "user-1", active: true, passwordHash: "stored-hash", mustChangePassword: false, passwordExpiresAt: null });
    mocks.verifyPassword.mockResolvedValue(true);
    mocks.isLoginBlocked.mockResolvedValue(false);
    mocks.loginThrottleKeys.mockReturnValue([{ keyHash: "risk-key", scope: "account-risk" }, { keyHash: "account-key", scope: "account-address" }, { keyHash: "address-key", scope: "address" }]);
    mocks.reserveAccountLoginAttempt.mockResolvedValue(0);
    mocks.normalizedClientAddress.mockReturnValue("192.0.2.8");
    mocks.createUserSession.mockResolvedValue({ token: "opaque.random.session.token", expiresAt: new Date("2026-12-01T12:00:00Z") });
  });

  it("verifies a password before creating a protected session", async () => {
    const action = findFormAction(await LoginPage({}));
    expect(action).toBeTypeOf("function");
    await expect(action!(form("ADMIN@careflow.demo"))).rejects.toThrow("NEXT_REDIRECT:/");
    expect(mocks.userFindUnique).toHaveBeenCalledWith({
      where: { email: "admin@careflow.demo" },
      select: { id: true, active: true, passwordHash: true, mustChangePassword: true, passwordExpiresAt: true },
    });
    expect(mocks.verifyPassword).toHaveBeenCalledWith("Synthetic-Only-Password-123", "stored-hash");
    expect(mocks.createUserSession).toHaveBeenCalledWith("user-1", undefined);
    expect(mocks.isLoginBlocked).toHaveBeenCalledWith([{ keyHash: "risk-key", scope: "account-risk" }, { keyHash: "account-key", scope: "account-address" }, { keyHash: "address-key", scope: "address" }]);
    expect(mocks.clearLoginFailures).toHaveBeenCalledWith([{ keyHash: "risk-key", scope: "account-risk" }, { keyHash: "account-key", scope: "account-address" }]);
    expect(mocks.cookieSet).toHaveBeenCalledWith("careflow_session_v2", "opaque.random.session.token", expect.objectContaining({ httpOnly: true, sameSite: "lax", path: "/", maxAge: 43200 }));
    expect(mocks.cookieDelete).toHaveBeenCalledWith("careflow_demo_user");
    expect(mocks.cookieDelete).toHaveBeenCalledWith("careflow_session");
  });

  it("routes a temporary-password account to mandatory password change", async () => {
    mocks.userFindUnique.mockResolvedValue({ id: "user-1", active: true, passwordHash: "stored-hash", mustChangePassword: true, passwordExpiresAt: null });
    const action = findFormAction(await LoginPage({}));
    await expect(action!(form("admin@careflow.demo"))).rejects.toThrow("NEXT_REDIRECT:/account/password?required=1");
  });

  it("rejects an incorrect password without issuing a session", async () => {
    mocks.verifyPassword.mockResolvedValue(false);
    const action = findFormAction(await LoginPage({}));
    await expect(action!(form("admin@careflow.demo"))).rejects.toThrow("error=signin");
    expect(mocks.createUserSession).not.toHaveBeenCalled();
    expect(mocks.cookieSet).not.toHaveBeenCalled();
    expect(mocks.recordFailedLogin).toHaveBeenCalledOnce();
  });

  it("does not authenticate an inactive account even with the correct password", async () => {
    mocks.userFindUnique.mockResolvedValue({ id: "user-1", active: false, passwordHash: "stored-hash", mustChangePassword: false, passwordExpiresAt: null });
    const action = findFormAction(await LoginPage({}));
    await expect(action!(form("admin@careflow.demo"))).rejects.toThrow("error=signin");
    expect(mocks.verifyPassword).toHaveBeenCalledWith("Synthetic-Only-Password-123", "stored-hash");
    expect(mocks.createUserSession).not.toHaveBeenCalled();
  });

  it("uses the same password verifier for unknown users and inactive accounts", async () => {
    mocks.userFindUnique.mockResolvedValue(null);
    const action = findFormAction(await LoginPage({}));
    await expect(action!(form("unknown@careflow.demo"))).rejects.toThrow("error=signin");
    expect(mocks.verifyPassword).toHaveBeenCalledWith("Synthetic-Only-Password-123", null);
    expect(mocks.createUserSession).not.toHaveBeenCalled();
  });

  it("blocks requests before credential lookup when backoff is active", async () => {
    mocks.isLoginBlocked.mockResolvedValue(true);
    const action = findFormAction(await LoginPage({}));
    await expect(action!(form("admin@careflow.demo"))).rejects.toThrow("error=signin");
    expect(mocks.userFindUnique).not.toHaveBeenCalled();
    expect(mocks.verifyPassword).not.toHaveBeenCalled();
  });

  it("allows a valid password through account-wide risk delay without locking the account", async () => {
    vi.useFakeTimers();
    try {
      mocks.reserveAccountLoginAttempt.mockResolvedValue(100);
      const action = findFormAction(await LoginPage({}));
      const pending = action!(form("admin@careflow.demo"));
      const redirected = expect(pending).rejects.toThrow("NEXT_REDIRECT:/");
      await vi.advanceTimersByTimeAsync(100);
      await redirected;
      expect(mocks.verifyPassword).toHaveBeenCalledOnce();
      expect(mocks.createUserSession).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it("rejects expired temporary passwords and counts them as failed attempts", async () => {
    mocks.userFindUnique.mockResolvedValue({ id: "user-1", active: true, passwordHash: "stored-hash", mustChangePassword: true, passwordExpiresAt: new Date(Date.now() - 1) });
    const action = findFormAction(await LoginPage({}));
    await expect(action!(form("admin@careflow.demo"))).rejects.toThrow("error=signin");
    expect(mocks.verifyPassword).toHaveBeenCalledOnce();
    expect(mocks.recordFailedLogin).toHaveBeenCalledOnce();
    expect(mocks.createUserSession).not.toHaveBeenCalled();
  });

  it("does not render a public fixed-role login picker", async () => {
    const tree = await LoginPage({});
    expect(JSON.stringify(tree)).not.toContain("Practice administrator");
    expect(JSON.stringify(tree)).toContain("password");
  });
});
