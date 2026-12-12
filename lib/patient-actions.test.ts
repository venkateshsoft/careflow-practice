import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  currentUser: vi.fn(),
  redirect: vi.fn((path: string) => { throw new Error(`NEXT_REDIRECT:${path}`); }),
  patientFindFirst: vi.fn(),
  transaction: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({ currentUser: mocks.currentUser }));
vi.mock("@/lib/db", () => ({
  db: { patient: { findFirst: mocks.patientFindFirst }, $transaction: mocks.transaction },
}));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));

import { updatePatient } from "./patient-actions";

function form() {
  const data = new FormData();
  data.set("patientId", "patient-1");
  data.set("firstName", "Alex");
  data.set("lastName", "Sample");
  data.set("dateOfBirth", "1990-01-01");
  data.set("phone", "555-0100");
  return data;
}

describe("patient update authorization", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.patientFindFirst.mockResolvedValue({ id: "patient-1", mrn: "CF-TEST" });
    mocks.transaction.mockImplementation(async (callback: (tx: unknown) => unknown) =>
      callback({
        patient: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
        auditEvent: { create: vi.fn().mockResolvedValue({ id: "audit-1" }) },
      }),
    );
  });

  it("denies a physician from editing another provider's patient", async () => {
    mocks.currentUser.mockResolvedValue({
      id: "morgan-user",
      active: true,
      role: "PROVIDER",
      practiceId: "practice-1",
      providerId: "demo-provider-profile",
    });
    mocks.patientFindFirst.mockResolvedValue(null);

    await expect(updatePatient(form())).rejects.toThrow("/patients?error=notfound");
    expect(mocks.patientFindFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        id: "patient-1",
        practiceId: "practice-1",
        AND: expect.any(Array),
      }),
    }));
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it("preserves receptionist patient editing without provider scoping", async () => {
    mocks.currentUser.mockResolvedValue({
      id: "frontdesk-user",
      active: true,
      role: "RECEPTIONIST",
      practiceId: "practice-1",
      providerId: null,
    });

    await expect(updatePatient(form())).rejects.toThrow("?updated=1");
    expect(mocks.patientFindFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: "patient-1", practiceId: "practice-1" },
    }));
    expect(mocks.transaction).toHaveBeenCalledOnce();
  });

  it("continues to deny billing users patient demographic edits", async () => {
    mocks.currentUser.mockResolvedValue({
      id: "billing-user",
      active: true,
      role: "BILLING",
      practiceId: "practice-1",
      providerId: null,
    });

    await expect(updatePatient(form())).rejects.toThrow("/patients?error=unauthorized");
    expect(mocks.patientFindFirst).not.toHaveBeenCalled();
    expect(mocks.transaction).not.toHaveBeenCalled();
  });
});
