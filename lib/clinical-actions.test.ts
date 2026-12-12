import { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  currentUser: vi.fn(),
  redirect: vi.fn((path: string) => { throw new Error(`NEXT_REDIRECT:${path}`); }),
  db: {
    $transaction: vi.fn(),
    provider: { findFirst: vi.fn() },
    clinicalEncounter: { findFirst: vi.fn() },
  },
}));

vi.mock("@/lib/auth", () => ({ currentUser: mocks.currentUser }));
vi.mock("@/lib/db", () => ({ db: mocks.db }));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));

import {
  saveClinicalEncounter,
  signClinicalEncounter,
  startClinicalEncounter,
} from "./clinical-actions";

const baseAppointment = {
  id: "appointment-1",
  status: "CHECKED_IN",
  practiceId: "practice-1",
  patientId: "patient-1",
  providerId: "provider-1",
  patient: { id: "patient-1", practiceId: "practice-1" },
  provider: { id: "provider-1", practiceId: "practice-1", active: true },
  encounter: null,
};

function setup(options: {
  status?: string;
  user?: {
    id: string;
    active: boolean;
    role: string;
    practiceId: string;
    displayName: string;
    providerId: string | null;
  };
  providerAssignment?: { id: string } | null;
  encounterLookup?: { id: string; status: string; providerId: string } | null;
  lockedEncounterLookup?: {
    id: string;
    status: string;
    providerId: string;
    patientId: string;
    appointmentId: string;
    chiefComplaint: string;
    assessment: string;
    plan: string;
  } | null;
  appointment?: {
    id?: string;
    practiceId?: string;
    patientId?: string;
    providerId?: string;
    patient?: { id: string; practiceId: string };
    provider?: { id: string; practiceId: string; active: boolean };
    encounter?: null | {
      id: string;
      appointmentId: string;
      practiceId: string;
      patientId: string;
      providerId: string;
    };
  };
  lockRows?: Array<{ id: string }>;
  createError?: unknown;
} = {}) {
  const tx = {
    $queryRaw: vi.fn().mockResolvedValue(options.lockRows ?? [{ id: "appointment-1" }]),
    appointment: {
      findFirst: vi.fn().mockResolvedValue({
        ...baseAppointment,
        status: options.status ?? baseAppointment.status,
        ...options.appointment,
      }),
    },
    clinicalEncounter: {
      findFirst: vi.fn().mockResolvedValue(options.lockedEncounterLookup ?? null),
      update: vi.fn(),
      create: vi.fn().mockImplementation(async () => {
        if (options.createError) throw options.createError;
        return { id: "encounter-1" };
      }),
    },
    auditEvent: { create: vi.fn().mockResolvedValue({ id: "audit-1" }) },
  };
  mocks.db.$transaction.mockImplementation((callback: (arg: typeof tx) => unknown) => callback(tx));
  mocks.db.provider.findFirst.mockResolvedValue(options.providerAssignment ?? null);
  mocks.db.clinicalEncounter.findFirst.mockResolvedValue(options.encounterLookup ?? {
    id: "encounter-1", status: "DRAFT", providerId: "demo-provider-elena",
  });
  mocks.currentUser.mockResolvedValue(options.user ?? {
    id: "admin-1", active: true, role: "ADMIN", practiceId: "practice-1", displayName: "Admin", providerId: null,
  });
  return { tx };
}

function form() {
  const data = new FormData();
  data.set("appointmentId", "appointment-1");
  return data;
}

function encounterForm() {
  const data = new FormData();
  data.set("encounterId", "encounter-1");
  for (const field of [
    "chiefComplaint", "historyOfPresentIllness", "reviewOfSystems",
    "physicalExam", "assessment", "diagnosis", "plan",
  ]) data.set(field, "");
  for (const field of [
    "systolic", "diastolic", "pulse", "temperature", "respiratoryRate",
    "oxygenSaturation", "heightCm", "weightKg",
  ]) data.set(field, "");
  return data;
}

describe("startClinicalEncounter appointment integrity", () => {
  beforeEach(() => vi.clearAllMocks());

  it.each(["CANCELLED", "COMPLETED"])("rejects an appointment in %s status after locking", async (status) => {
    const { tx } = setup({ status });
    await expect(startClinicalEncounter(form())).rejects.toThrow("error=not-checked-in");
    expect(tx.$queryRaw).toHaveBeenCalledOnce();
    expect(tx.clinicalEncounter.create).not.toHaveBeenCalled();
    expect(tx.auditEvent.create).not.toHaveBeenCalled();
  });

  it("creates and audits an encounter for a valid checked-in appointment", async () => {
    const { tx } = setup();
    await expect(startClinicalEncounter(form())).rejects.toThrow("/clinical/encounter-1");
    expect(tx.clinicalEncounter.create).toHaveBeenCalledWith({
      data: {
        appointmentId: "appointment-1",
        patientId: "patient-1",
        providerId: "provider-1",
        practiceId: "practice-1",
        authorId: "admin-1",
        status: "DRAFT",
      },
    });
    expect(tx.auditEvent.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ action: "ENCOUNTER_CREATED" }),
    }));
  });

  it.each([
    ["Dr. Morgan Reyes", "demo-provider-profile"],
    ["Dr. Elena Carter", "demo-provider-elena"],
  ])("allows %s to start an encounter for their provider ID", async (displayName, providerId) => {
    const { tx } = setup({
      user: {
        id: `user-${providerId}`,
        active: true,
        role: "PROVIDER",
        practiceId: "practice-1",
        displayName,
        providerId,
      },
      providerAssignment: { id: providerId },
      appointment: {
        providerId,
        provider: { id: providerId, practiceId: "practice-1", active: true },
      },
    });

    await expect(startClinicalEncounter(form())).rejects.toThrow("/clinical/encounter-1");
    expect(mocks.db.provider.findFirst).toHaveBeenCalledWith({
      where: { id: providerId, practiceId: "practice-1", active: true },
      select: { id: true },
    });
    expect(tx.clinicalEncounter.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ providerId }),
    }));
  });

  it("denies a physician from starting another physician's encounter", async () => {
    const { tx } = setup({
      user: {
        id: "morgan-user",
        active: true,
        role: "PROVIDER",
        practiceId: "practice-1",
        displayName: "Dr. Morgan Reyes",
        providerId: "demo-provider-profile",
      },
      appointment: {
        providerId: "demo-provider-elena",
        provider: { id: "demo-provider-elena", practiceId: "practice-1", active: true },
      },
    });

    await expect(startClinicalEncounter(form())).rejects.toThrow("error=provider-access");
    expect(mocks.db.provider.findFirst).not.toHaveBeenCalled();
    expect(tx.clinicalEncounter.create).not.toHaveBeenCalled();
    expect(tx.auditEvent.create).not.toHaveBeenCalled();
  });

  it("denies Morgan from saving Elena's encounter", async () => {
    const { tx } = setup({
      user: {
        id: "morgan-user", active: true, role: "PROVIDER", practiceId: "practice-1",
        displayName: "Dr. Morgan Reyes", providerId: "demo-provider-profile",
      },
      encounterLookup: { id: "encounter-1", status: "DRAFT", providerId: "demo-provider-elena" },
    });

    await expect(saveClinicalEncounter(encounterForm())).rejects.toThrow("error=provider-access");
    expect(mocks.db.provider.findFirst).not.toHaveBeenCalled();
    expect(tx.clinicalEncounter.create).not.toHaveBeenCalled();
    expect(mocks.db.$transaction).not.toHaveBeenCalled();
  });

  it("rechecks provider ownership under lock before saving", async () => {
    const { tx } = setup({
      user: {
        id: "morgan-user", active: true, role: "PROVIDER", practiceId: "practice-1",
        displayName: "Dr. Morgan Reyes", providerId: "demo-provider-profile",
      },
      providerAssignment: { id: "demo-provider-profile" },
      encounterLookup: { id: "encounter-1", status: "DRAFT", providerId: "demo-provider-profile" },
      lockedEncounterLookup: {
        id: "encounter-1", status: "DRAFT", providerId: "demo-provider-elena",
        patientId: "patient-1", appointmentId: "appointment-1",
        chiefComplaint: "Concern", assessment: "Assessment", plan: "Plan",
      },
    });

    await expect(saveClinicalEncounter(encounterForm())).rejects.toThrow("error=provider-access");
    expect(tx.clinicalEncounter.update).not.toHaveBeenCalled();
  });

  it("denies Morgan from signing Elena's encounter", async () => {
    const { tx } = setup({
      user: {
        id: "morgan-user", active: true, role: "PROVIDER", practiceId: "practice-1",
        displayName: "Dr. Morgan Reyes", providerId: "demo-provider-profile",
      },
      encounterLookup: { id: "encounter-1", status: "DRAFT", providerId: "demo-provider-elena" },
    });

    await expect(signClinicalEncounter(encounterForm())).rejects.toThrow("error=provider-access");
    expect(mocks.db.provider.findFirst).not.toHaveBeenCalled();
    expect(mocks.db.$transaction).not.toHaveBeenCalled();
  });

  it("rechecks provider ownership under lock before signing", async () => {
    const { tx } = setup({
      user: {
        id: "morgan-user", active: true, role: "PROVIDER", practiceId: "practice-1",
        displayName: "Dr. Morgan Reyes", providerId: "demo-provider-profile",
      },
      providerAssignment: { id: "demo-provider-profile" },
      encounterLookup: { id: "encounter-1", status: "DRAFT", providerId: "demo-provider-profile" },
      lockedEncounterLookup: {
        id: "encounter-1", status: "DRAFT", providerId: "demo-provider-elena",
        patientId: "patient-1", appointmentId: "appointment-1",
        chiefComplaint: "Concern", assessment: "Assessment", plan: "Plan",
      },
    });

    await expect(signClinicalEncounter(encounterForm())).rejects.toThrow("error=provider-access");
    expect(tx.clinicalEncounter.update).not.toHaveBeenCalled();
  });

  it("returns the existing matching encounter without creating a duplicate", async () => {
    const { tx } = setup({ appointment: { encounter: {
      id: "encounter-existing",
      appointmentId: "appointment-1",
      practiceId: "practice-1",
      patientId: "patient-1",
      providerId: "provider-1",
    } } });
    await expect(startClinicalEncounter(form())).rejects.toThrow("/clinical/encounter-existing");
    expect(tx.clinicalEncounter.create).not.toHaveBeenCalled();
    expect(tx.auditEvent.create).not.toHaveBeenCalled();
  });

  it("handles a concurrent duplicate insert with the unique-constraint result", async () => {
    const duplicateError = new Prisma.PrismaClientKnownRequestError("duplicate", {
      code: "P2002",
      clientVersion: "test",
    });
    const { tx } = setup({ createError: duplicateError });
    await expect(startClinicalEncounter(form())).rejects.toThrow("error=encounter-exists");
    expect(tx.auditEvent.create).not.toHaveBeenCalled();
  });

  it.each([
    ["appointment practice", { practiceId: "practice-other" }],
    ["patient ownership", { patient: { id: "patient-1", practiceId: "practice-other" } }],
    ["provider ownership", { provider: { id: "provider-1", practiceId: "practice-other", active: true } }],
    ["provider reference", { provider: { id: "provider-other", practiceId: "practice-1", active: true } }],
  ])("rejects invalid %s before writing", async (_label, mismatch) => {
    const { tx } = setup({ appointment: mismatch });
    await expect(startClinicalEncounter(form())).rejects.toThrow("error=invalid-appointment");
    expect(tx.clinicalEncounter.create).not.toHaveBeenCalled();
    expect(tx.auditEvent.create).not.toHaveBeenCalled();
  });

  it("acquires the appointment lock before re-reading its current state", async () => {
    const { tx } = setup();
    await expect(startClinicalEncounter(form())).rejects.toThrow("/clinical/encounter-1");
    expect(tx.appointment.findFirst.mock.invocationCallOrder[0]).toBeGreaterThan(
      tx.$queryRaw.mock.invocationCallOrder[0],
    );
    expect(tx.appointment.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: "appointment-1", practiceId: "practice-1" },
    }));
  });

  it("rejects when the practice-scoped lock finds no appointment", async () => {
    const { tx } = setup({ lockRows: [] });
    await expect(startClinicalEncounter(form())).rejects.toThrow("error=not-checked-in");
    expect(tx.appointment.findFirst).not.toHaveBeenCalled();
    expect(tx.clinicalEncounter.create).not.toHaveBeenCalled();
  });
});
