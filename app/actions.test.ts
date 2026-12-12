import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getCookie: vi.fn(),
  deleteCookie: vi.fn(),
  revokeUserSession: vi.fn(),
  redirect: vi.fn((path: string) => { throw new Error(`NEXT_REDIRECT:${path}`); }),
}));

vi.mock("@/lib/auth", () => ({
  LEGACY_DEMO_COOKIE_NAME: "careflow_demo_user",
  LEGACY_PASSWORDLESS_SESSION_COOKIE_NAME: "careflow_session",
  revokeUserSession: mocks.revokeUserSession,
  SESSION_COOKIE_NAME: "careflow_session_v2",
}));
vi.mock("next/headers", () => ({ cookies: vi.fn(async () => ({
  get: mocks.getCookie,
  delete: mocks.deleteCookie,
})) }));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));

import { signOut } from "./actions";

describe("logout session revocation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getCookie.mockReturnValue({ value: "opaque-token" });
  });

  it("revokes the server session and clears current and legacy cookies", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(signOut()).rejects.toThrow("NEXT_REDIRECT:/login");
    expect(mocks.revokeUserSession).toHaveBeenCalledWith("opaque-token");
    expect(mocks.deleteCookie).toHaveBeenCalledWith("careflow_session_v2");
    expect(mocks.deleteCookie).toHaveBeenCalledWith("careflow_session");
    expect(mocks.deleteCookie).toHaveBeenCalledWith("careflow_demo_user");
    expect(errorSpy).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it("clears cookies and completes safely when the session cookie is missing", async () => {
    mocks.getCookie.mockReturnValue(undefined);
    await expect(signOut()).rejects.toThrow("NEXT_REDIRECT:/login");
    expect(mocks.revokeUserSession).not.toHaveBeenCalled();
    expect(mocks.deleteCookie).toHaveBeenCalledWith("careflow_session_v2");
    expect(mocks.deleteCookie).toHaveBeenCalledWith("careflow_session");
    expect(mocks.deleteCookie).toHaveBeenCalledWith("careflow_demo_user");
  });

  it("clears malformed session cookies safely", async () => {
    mocks.getCookie.mockReturnValue({ value: "malformed" });
    await expect(signOut()).rejects.toThrow("NEXT_REDIRECT:/login");
    expect(mocks.revokeUserSession).toHaveBeenCalledWith("malformed");
    expect(mocks.deleteCookie).toHaveBeenCalledWith("careflow_session_v2");
    expect(mocks.deleteCookie).toHaveBeenCalledWith("careflow_session");
    expect(mocks.deleteCookie).toHaveBeenCalledWith("careflow_demo_user");
  });

  it("keeps cookies and visibly reports failed server revocation without exposing details", async () => {
    const sensitiveToken = "session-token-must-not-be-logged";
    const sensitiveError = new Error(`storage failure for ${sensitiveToken}`);
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.getCookie.mockReturnValue({ value: sensitiveToken });
    mocks.revokeUserSession.mockRejectedValue(sensitiveError);

    await expect(signOut()).rejects.toThrow("NEXT_REDIRECT:/logout-error");

    expect(mocks.revokeUserSession).toHaveBeenCalledWith(sensitiveToken);
    expect(mocks.deleteCookie).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy).toHaveBeenCalledWith("Failed to revoke session during logout.");
    expect(JSON.stringify(errorSpy.mock.calls)).not.toContain(sensitiveToken);
    expect(JSON.stringify(errorSpy.mock.calls)).not.toContain("storage failure");
    errorSpy.mockRestore();
  });
});
