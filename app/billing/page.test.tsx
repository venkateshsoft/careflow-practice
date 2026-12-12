import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  currentUser: vi.fn(),
  redirect: vi.fn((path: string) => { throw new Error(`NEXT_REDIRECT:${path}`); }),
  chargeFindMany: vi.fn(),
  patientFindMany: vi.fn(),
  paymentFindMany: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({ currentUser: mocks.currentUser }));
vi.mock("@/lib/db", () => ({
  db: {
    charge: { findMany: mocks.chargeFindMany },
    patient: { findMany: mocks.patientFindMany },
    payment: { findMany: mocks.paymentFindMany },
  },
}));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));
vi.mock("next/link", () => ({ default: ({ children }: { children: React.ReactNode }) => children }));
vi.mock("@/components/AppShell", () => ({ default: ({ children }: { children: React.ReactNode }) => children }));
vi.mock("@/lib/payment-actions", () => ({
  createPayment: vi.fn(), reviewPayment: vi.fn(), postPayment: vi.fn(), voidPayment: vi.fn(),
}));
vi.mock("@/lib/payment-allocation-actions", () => ({ allocatePayment: vi.fn() }));

import BillingPage from "./page";

describe("billing list role scope", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.chargeFindMany.mockResolvedValue([]);
    mocks.patientFindMany.mockResolvedValue([]);
    mocks.paymentFindMany.mockResolvedValue([]);
  });

  it.each([
    ["Morgan", "demo-provider-profile"],
    ["Elena", "demo-provider-elena"],
  ])("limits %s to charges attached to their provider ID", async (_name, providerId) => {
    mocks.currentUser.mockResolvedValue({
      id: `user-${providerId}`, active: true, role: "PROVIDER", providerId,
      practiceId: "practice-1", displayName: "A non-authoritative name",
    });

    await BillingPage({ searchParams: Promise.resolve({}) });

    expect(mocks.chargeFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { practiceId: "practice-1", providerId },
    }));
    expect(mocks.patientFindMany).not.toHaveBeenCalled();
    expect(mocks.paymentFindMany).not.toHaveBeenCalled();
  });

  it.each(["ADMIN", "BILLING"])("preserves full practice billing access for %s", async (role) => {
    mocks.currentUser.mockResolvedValue({
      id: `${role.toLowerCase()}-user`, active: true, role,
      practiceId: "practice-1", providerId: null,
    });

    await BillingPage({ searchParams: Promise.resolve({}) });

    expect(mocks.chargeFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { practiceId: "practice-1" },
    }));
    expect(mocks.patientFindMany).toHaveBeenCalledOnce();
    expect(mocks.paymentFindMany).toHaveBeenCalledOnce();
  });

  it("continues to exclude receptionists from billing", async () => {
    mocks.currentUser.mockResolvedValue({
      id: "frontdesk-user", active: true, role: "RECEPTIONIST",
      practiceId: "practice-1", providerId: null,
    });

    await expect(BillingPage({ searchParams: Promise.resolve({}) }))
      .rejects.toThrow("NEXT_REDIRECT:/?error=unauthorized");
    expect(mocks.chargeFindMany).not.toHaveBeenCalled();
  });
});
