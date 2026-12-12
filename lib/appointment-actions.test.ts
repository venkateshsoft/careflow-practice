import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  currentUser: vi.fn(),
  redirect: vi.fn((path: string) => { throw new Error(`NEXT_REDIRECT:${path}`); }),
  db: {
    appointment: { findFirst: vi.fn() },
    $transaction: vi.fn(),
  },
}));

vi.mock("@/lib/auth", () => ({ currentUser: mocks.currentUser }));
vi.mock("@/lib/db", () => ({ db: mocks.db }));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));

import { updateAppointmentStatus } from "./appointment-actions";

const appointment = {
  id: "appointment-1",
  status: "CHECKED_IN",
  practiceId: "practice-1",
  patientId: "patient-1",
  providerId: "provider-1",
};

function setup(options: {
  status?: string;
  initialStatus?: string;
  encounter?: null | {
    id: string;
    appointmentId: string;
    practiceId: string;
    patientId: string;
    providerId: string;
    status: string;
  };
  lockedRows?: Array<{ id: string }>;
} = {}) {
  const current = {
    ...appointment,
    status: options.status ?? "CHECKED_IN",
    encounter: options.encounter ?? null,
  };
  const tx = {
    $queryRaw: vi.fn().mockResolvedValue(options.lockedRows ?? [{ id: appointment.id }]),
    appointment: {
      findFirst: vi.fn().mockResolvedValue(current),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    auditEvent: { create: vi.fn().mockResolvedValue({ id: "audit-1" }) },
  };
  mocks.db.appointment.findFirst.mockResolvedValue({
    id: appointment.id,
    status: options.initialStatus ?? options.status ?? "CHECKED_IN",
    startsAt: new Date("2026-11-30T15:00:00Z"),
  });
  mocks.db.$transaction.mockImplementation((callback: (arg: typeof tx) => unknown) => callback(tx));
  return { tx };
}

function form(status: string) {
  const data = new FormData();
  data.set("appointmentId", appointment.id);
  data.set("status", status);
  return data;
}

const signedEncounter = {
  id: "encounter-1",
  appointmentId: appointment.id,
  practiceId: appointment.practiceId,
  patientId: appointment.patientId,
  providerId: appointment.providerId,
  status: "SIGNED",
};

describe("updateAppointmentStatus clinical integrity", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.currentUser.mockResolvedValue({
      id: "admin-1", active: true, role: "ADMIN", practiceId: "practice-1",
      practice: { timezone: "America/New_York" },
    });
  });

  it("continues rejecting protected status actions without an authenticated session", async () => {
    mocks.currentUser.mockResolvedValue(null);
    await expect(updateAppointmentStatus(form("CHECKED_IN"))).rejects.toThrow("NEXT_REDIRECT:/login");
    expect(mocks.db.appointment.findFirst).not.toHaveBeenCalled();
    expect(mocks.db.$transaction).not.toHaveBeenCalled();
  });

  it("rejects completion without an encounter and writes neither status nor audit", async () => {
    const { tx } = setup();
    await expect(updateAppointmentStatus(form("COMPLETED"))).rejects.toThrow("error=encounter-required");
    expect(tx.appointment.updateMany).not.toHaveBeenCalled();
    expect(tx.auditEvent.create).not.toHaveBeenCalled();
  });

  it.each(["DRAFT", "IN_PROGRESS"])("rejects completion with a %s encounter", async (status) => {
    const { tx } = setup({ encounter: { ...signedEncounter, status } });
    await expect(updateAppointmentStatus(form("COMPLETED"))).rejects.toThrow("error=encounter-not-signed");
    expect(tx.appointment.updateMany).not.toHaveBeenCalled();
    expect(tx.auditEvent.create).not.toHaveBeenCalled();
  });

  it("completes and audits when the linked encounter is signed and consistent", async () => {
    const { tx } = setup({ encounter: signedEncounter });
    await expect(updateAppointmentStatus(form("COMPLETED"))).rejects.toThrow("updated=1");
    expect(tx.appointment.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ status: "CHECKED_IN" }),
      data: { status: "COMPLETED" },
    }));
    expect(tx.auditEvent.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ action: "APPOINTMENT_COMPLETED" }),
    }));
  });

  it.each([
    ["appointment", { appointmentId: "appointment-other" }],
    ["practice", { practiceId: "practice-other" }],
    ["patient", { patientId: "patient-other" }],
    ["provider", { providerId: "provider-other" }],
  ])("fails closed when encounter %s ownership does not match", async (_label, mismatch) => {
    const { tx } = setup({ encounter: { ...signedEncounter, ...mismatch } });
    await expect(updateAppointmentStatus(form("COMPLETED"))).rejects.toThrow("error=encounter-integrity");
    expect(tx.appointment.updateMany).not.toHaveBeenCalled();
    expect(tx.auditEvent.create).not.toHaveBeenCalled();
  });

  it("rejects cancellation when any encounter exists", async () => {
    const { tx } = setup({ encounter: { ...signedEncounter, status: "DRAFT" } });
    await expect(updateAppointmentStatus(form("CANCELLED"))).rejects.toThrow("error=encounter-exists");
    expect(tx.appointment.updateMany).not.toHaveBeenCalled();
    expect(tx.auditEvent.create).not.toHaveBeenCalled();
  });

  it("allows cancellation without an encounter and audits the transition", async () => {
    const { tx } = setup();
    await expect(updateAppointmentStatus(form("CANCELLED"))).rejects.toThrow("updated=1");
    expect(tx.appointment.updateMany).toHaveBeenCalled();
    expect(tx.auditEvent.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ action: "APPOINTMENT_CANCELLED" }),
    }));
  });

  it("locks and re-reads the practice-scoped appointment before deciding", async () => {
    const { tx } = setup({ status: "SCHEDULED", initialStatus: "CHECKED_IN" });
    await expect(updateAppointmentStatus(form("COMPLETED"))).rejects.toThrow("invalid-transition");
    expect(tx.$queryRaw).toHaveBeenCalledOnce();
    expect(tx.appointment.findFirst.mock.invocationCallOrder[0]).toBeGreaterThan(
      tx.$queryRaw.mock.invocationCallOrder[0],
    );
    expect(tx.appointment.updateMany).not.toHaveBeenCalled();
  });

  it("preserves practice scoping for the initial appointment lookup", async () => {
    setup();
    await expect(updateAppointmentStatus(form("COMPLETED"))).rejects.toThrow("error=encounter-required");
    expect(mocks.db.appointment.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: appointment.id, practiceId: "practice-1" },
    }));
  });

  it("denies a physician attempting to cancel another provider's appointment", async () => {
    mocks.currentUser.mockResolvedValue({
      id: "morgan-user", active: true, role: "PROVIDER", practiceId: "practice-1",
      providerId: "demo-provider-profile",
    });
    mocks.db.appointment.findFirst.mockResolvedValue(null);

    await expect(updateAppointmentStatus(form("CANCELLED")))
      .rejects.toThrow("NEXT_REDIRECT:/schedule?error=notfound");

    expect(mocks.db.appointment.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        id: appointment.id,
        practiceId: "practice-1",
        providerId: "demo-provider-profile",
      },
    }));
    expect(mocks.db.$transaction).not.toHaveBeenCalled();
  });
});
