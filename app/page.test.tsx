import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  currentUser: vi.fn(),
  patientCount: vi.fn(),
  appointmentCount: vi.fn(),
  appointmentFindMany: vi.fn(),
  providerCount: vi.fn(),
  redirect: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({ currentUser: mocks.currentUser }));
vi.mock("@/lib/db", () => ({
  db: {
    patient: { count: mocks.patientCount },
    appointment: {
      count: mocks.appointmentCount,
      findMany: mocks.appointmentFindMany,
    },
    provider: { count: mocks.providerCount },
  },
}));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));
vi.mock("@/components/AppShell", () => ({ default: () => null }));

import Home from "./page";

describe("dashboard today's appointments query", () => {
  beforeEach(() => {
    vi.stubGlobal("React", React);
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-02-15T23:30:00.000Z"));
    mocks.currentUser.mockResolvedValue({
      id: "user-1",
      active: true,
      displayName: "Demo User",
      role: "ADMIN",
      practiceId: "practice-1",
      practice: { name: "Demo Practice", timezone: "Asia/Tokyo" },
    });
    mocks.patientCount.mockResolvedValue(0);
    mocks.appointmentCount.mockResolvedValue(0);
    mocks.appointmentFindMany.mockResolvedValue([]);
    mocks.providerCount.mockResolvedValue(0);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it("filters by practice and the practice-local half-open day without changing statuses", async () => {
    await Home();

    expect(mocks.appointmentCount).toHaveBeenCalledWith({
      where: {
        practiceId: "practice-1",
        startsAt: {
          gte: new Date("2026-02-15T15:00:00.000Z"),
          lt: new Date("2026-02-16T15:00:00.000Z"),
        },
      },
    });
  });

  it.each(["demo-provider-profile", "demo-provider-elena"])(
    "limits physician dashboard data to provider %s",
    async (providerId) => {
      mocks.currentUser.mockResolvedValue({
        id: `user-${providerId}`,
        active: true,
        role: "PROVIDER",
        providerId,
        practiceId: "practice-1",
        displayName: "Different display names do not affect scope",
        practice: { name: "Demo Practice", timezone: "Asia/Tokyo" },
      });

      await Home();

      expect(mocks.appointmentCount).toHaveBeenCalledWith(expect.objectContaining({
        where: expect.objectContaining({ providerId, practiceId: "practice-1" }),
      }));
      expect(mocks.appointmentFindMany).toHaveBeenCalledWith(expect.objectContaining({
        where: expect.objectContaining({ providerId, practiceId: "practice-1" }),
      }));
      expect(mocks.providerCount).toHaveBeenCalledWith(expect.objectContaining({
        where: expect.objectContaining({ id: providerId }),
      }));
    },
  );

  it("keeps the administrator dashboard practice-wide", async () => {
    await Home();
    expect(mocks.appointmentFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.not.objectContaining({ providerId: expect.anything() }),
    }));
  });
});
