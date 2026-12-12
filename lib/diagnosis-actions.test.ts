import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  redirect: vi.fn((path: string) => { throw new Error(`NEXT_REDIRECT:${path}`); }),
  currentUser: vi.fn(),
  encounterFindFirst: vi.fn(),
  providerFindFirst: vi.fn(),
  diagnosisCodeFindMany: vi.fn(),
  diagnosisCodeFindFirst: vi.fn(),
  transaction: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({ currentUser: mocks.currentUser }));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));
vi.mock("@/lib/db", () => ({
  db: {
    $transaction: mocks.transaction,
    clinicalEncounter: { findFirst: mocks.encounterFindFirst },
    provider: { findFirst: mocks.providerFindFirst },
    diagnosisCode: {
      findMany: mocks.diagnosisCodeFindMany,
      findFirst: mocks.diagnosisCodeFindFirst,
    },
  },
}));

import { addEncounterDiagnosis, searchDiagnosisCodes } from "./diagnosis-actions";

describe("provider-scoped diagnosis authorization", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.currentUser.mockResolvedValue({
      id: "physician-user",
      active: true,
      role: "PROVIDER",
      practiceId: "practice-1",
      providerId: "demo-provider-elena",
      displayName: "Name changes do not grant access",
    });
    mocks.encounterFindFirst.mockResolvedValue({
      id: "encounter-1",
      status: "DRAFT",
      providerId: "demo-provider-elena",
      practiceId: "practice-1",
    });
    mocks.providerFindFirst.mockResolvedValue({ id: "demo-provider-elena" });
    mocks.diagnosisCodeFindMany.mockResolvedValue([{ id: "code-1" }]);
  });

  it("allows Elena's linked provider ID to search codes for her encounter", async () => {
    await expect(searchDiagnosisCodes("encounter-1", "I10")).resolves.toEqual([
      { id: "code-1" },
    ]);
    expect(mocks.providerFindFirst).toHaveBeenCalledWith({
      where: {
        id: "demo-provider-elena",
        practiceId: "practice-1",
        active: true,
      },
      select: { id: true },
    });
  });

  it("denies a physician mapped to another provider ID", async () => {
    mocks.currentUser.mockResolvedValue({
      id: "morgan-user",
      active: true,
      role: "PROVIDER",
      practiceId: "practice-1",
      providerId: "demo-provider-profile",
      displayName: "Dr. Elena Carter",
    });

    await expect(searchDiagnosisCodes("encounter-1", "I10")).resolves.toEqual([]);
    expect(mocks.providerFindFirst).not.toHaveBeenCalled();
    expect(mocks.diagnosisCodeFindMany).not.toHaveBeenCalled();
  });

  it("rechecks provider ownership after locking before adding a diagnosis", async () => {
    mocks.currentUser.mockResolvedValue({
      id: "morgan-user", active: true, role: "PROVIDER", practiceId: "practice-1",
      providerId: "demo-provider-profile", displayName: "Morgan",
    });
    mocks.encounterFindFirst.mockResolvedValue({
      id: "encounter-1", status: "DRAFT", providerId: "demo-provider-profile",
      practiceId: "practice-1",
    });
    mocks.providerFindFirst.mockResolvedValue({ id: "demo-provider-profile" });
    mocks.diagnosisCodeFindFirst.mockResolvedValue({
      id: "code-1", code: "I10", description: "Synthetic test code",
    });
    const tx = {
      $queryRaw: vi.fn().mockResolvedValue([{ id: "encounter-1" }]),
      clinicalEncounter: {
        findFirst: vi.fn().mockResolvedValue({
          id: "encounter-1", status: "DRAFT", providerId: "demo-provider-elena",
        }),
      },
    };
    mocks.transaction.mockImplementation(
      (callback: (transaction: typeof tx) => unknown) => callback(tx),
    );
    const form = new FormData();
    form.set("encounterId", "encounter-1");
    form.set("diagnosisCodeId", "code-1");

    await expect(addEncounterDiagnosis(form)).rejects.toThrow(
      "NEXT_REDIRECT:/clinical?error=provider-access",
    );
  });
});
