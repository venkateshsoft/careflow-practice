import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  currentUser: vi.fn(),
  providerFindMany: vi.fn(),
  appointmentFindMany: vi.fn(),
  redirect: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({ currentUser: mocks.currentUser }));
vi.mock("@/lib/db", () => ({
  db: {
    provider: { findMany: mocks.providerFindMany },
    appointment: { findMany: mocks.appointmentFindMany },
  },
}));
vi.mock("@/lib/appointment-actions", () => ({ updateAppointmentStatus: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));
vi.mock("next/link", () => ({ default: ({ children }: { children: React.ReactNode }) => children }));
vi.mock("@/components/AppShell", () => ({
  default: ({ children }: { children: React.ReactNode }) => children,
}));

import SchedulePage from "./page";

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

describe("Schedule appointment status errors", () => {
  beforeEach(() => {
    vi.stubGlobal("React", React);
    mocks.currentUser.mockResolvedValue({
      id: "admin-1", active: true, role: "ADMIN", practiceId: "practice-1",
      practice: { timezone: "America/New_York" },
    });
    mocks.providerFindMany.mockResolvedValue([]);
    mocks.appointmentFindMany.mockResolvedValue([]);
  });

  it("shows the signed encounter requirement for rejected completion", async () => {
    const page = await SchedulePage({ searchParams: Promise.resolve({ error: "encounter-required" }) });
    expect(textContent(page)).toContain("A signed clinical encounter is required before this appointment can be completed.");
  });

  it("preserves the existing invalid-transition message", async () => {
    const page = await SchedulePage({ searchParams: Promise.resolve({ error: "invalid-transition" }) });
    expect(textContent(page)).toContain("This appointment has already changed status or this transition is not allowed.");
  });

  it.each(["demo-provider-profile", "demo-provider-elena"])(
    "limits physician schedule queries to provider %s",
    async (providerId) => {
      mocks.currentUser.mockResolvedValue({
        id: `user-${providerId}`,
        active: true,
        role: "PROVIDER",
        providerId,
        practiceId: "practice-1",
        practice: { timezone: "America/New_York" },
      });
      mocks.providerFindMany.mockResolvedValue([{
        id: providerId,
        displayName: "Provider",
        specialty: "Family Medicine",
        credential: "MD",
      }]);

      await SchedulePage({ searchParams: Promise.resolve({ provider: "another-provider" }) });

      expect(mocks.providerFindMany).toHaveBeenCalledWith(expect.objectContaining({
        where: expect.objectContaining({ id: providerId, practiceId: "practice-1" }),
      }));
      expect(mocks.appointmentFindMany).toHaveBeenCalledWith(expect.objectContaining({
        where: expect.objectContaining({ providerId: { in: [providerId] } }),
      }));
    },
  );

  it("keeps receptionist schedule visibility across the practice", async () => {
    mocks.currentUser.mockResolvedValue({
      id: "frontdesk",
      active: true,
      role: "RECEPTIONIST",
      practiceId: "practice-1",
      practice: { timezone: "America/New_York" },
    });
    mocks.providerFindMany.mockResolvedValue([]);

    await SchedulePage({ searchParams: Promise.resolve({}) });

    expect(mocks.providerFindMany).toHaveBeenCalledWith({
      where: { practiceId: "practice-1", active: true },
      orderBy: { displayName: "asc" },
    });
  });
});
