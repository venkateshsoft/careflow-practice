import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  currentUser: vi.fn(),
  appointmentFindMany: vi.fn(),
  redirect: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({ currentUser: mocks.currentUser }));
vi.mock("@/lib/db", () => ({ db: { appointment: { findMany: mocks.appointmentFindMany } } }));
vi.mock("@/lib/clinical-actions", () => ({ startClinicalEncounter: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));
vi.mock("next/link", () => ({ default: ({ children }: { children: React.ReactNode }) => children }));
vi.mock("@/components/AppShell", () => ({ default: ({ children }: { children: React.ReactNode }) => children }));

import ClinicalPage from "./page";

function textContent(node: React.ReactNode): string {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textContent).join(" ");
  if (!React.isValidElement(node)) return "";
  const element = node as React.ReactElement<{ children?: React.ReactNode }>;
  if (typeof element.type === "function") {
    return textContent((element.type as (props: typeof element.props) => React.ReactNode)(element.props));
  }
  return textContent(element.props.children);
}

describe("Clinical encounter action errors", () => {
  beforeEach(() => {
    vi.stubGlobal("React", React);
    mocks.currentUser.mockResolvedValue({
      id: "admin-1", active: true, role: "ADMIN", practiceId: "practice-1",
      practice: { timezone: "America/New_York" },
    });
    mocks.appointmentFindMany.mockResolvedValue([]);
  });

  it("explains that inconsistent appointment ownership could not be verified", async () => {
    const page = await ClinicalPage({ searchParams: Promise.resolve({ error: "invalid-appointment" }) });
    expect(textContent(page)).toContain(
      "This appointment's patient or provider information could not be verified. Please contact an administrator.",
    );
  });

  it.each([
    ["Morgan", "demo-provider-profile"],
    ["Elena", "demo-provider-elena"],
  ])("limits the %s worklist to the linked provider ID", async (_physician, providerId) => {
    mocks.currentUser.mockResolvedValue({
      id: `user-${providerId}`,
      active: true,
      role: "PROVIDER",
      practiceId: "practice-1",
      providerId,
      displayName: "A label that does not determine provider access",
      practice: { timezone: "America/New_York" },
    });

    await ClinicalPage({ searchParams: Promise.resolve({}) });

    expect(mocks.appointmentFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ providerId: { in: [providerId] } }),
    }));
  });

  it("fails closed for a physician account without a provider mapping", async () => {
    mocks.currentUser.mockResolvedValue({
      id: "unmapped-user",
      active: true,
      role: "PROVIDER",
      practiceId: "practice-1",
      providerId: null,
      displayName: "Unmapped Physician",
      practice: { timezone: "America/New_York" },
    });

    await ClinicalPage({ searchParams: Promise.resolve({}) });

    expect(mocks.appointmentFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ providerId: { in: [] } }),
    }));
  });
});
