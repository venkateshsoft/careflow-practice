import { beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";

const mocks = vi.hoisted(() => ({
  currentUser: vi.fn(),
  redirect: vi.fn(),
  revalidatePath: vi.fn(),
  db: { $transaction: vi.fn() },
}));

vi.mock("@/lib/auth", () => ({ currentUser: mocks.currentUser }));
vi.mock("@/lib/db", () => ({ db: mocks.db }));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));

import { matchEraImport } from "@/lib/era/matching-actions";

const decimal = (value: string) => new Prisma.Decimal(value);

function buildTransaction(options?: {
  linePracticeId?: string;
  linePatientId?: string;
  chargePracticeId?: string;
  chargePatientId?: string;
  claimPracticeId?: string;
  claimPatientPracticeId?: string;
}) {
  const serviceLine = {
    id: "era-service-line-001",
    procedureCode: "SYNTHETIC-CODE",
    lineChargeAmount: decimal("100.00"),
    unitsPaid: decimal("1"),
  };
  const claimLine = {
    id: "insurance-claim-line-001",
    claimId: "insurance-claim-001",
    chargeId: "charge-001",
    practiceId: options?.linePracticeId ?? "practice-001",
    patientId: options?.linePatientId ?? "patient-001",
    chargeLineId: "charge-line-001",
    submittedAmount: decimal("100.00"),
    units: decimal("1"),
    chargeLine: {
      id: "charge-line-001",
      chargeId: "charge-001",
      codeSnapshot: "SYNTHETIC-CODE",
      charge: {
        id: "charge-001",
        practiceId: options?.chargePracticeId ?? "practice-001",
        patientId: options?.chargePatientId ?? "patient-001",
      },
    },
  };
  const claim = {
    id: "insurance-claim-001",
    practiceId: options?.claimPracticeId ?? "practice-001",
    patientId: options?.linePatientId ?? "patient-001",
    patient: {
      id: options?.linePatientId ?? "patient-001",
      practiceId: options?.claimPatientPracticeId ?? "practice-001",
    },
    payerId: "payer-001",
    patientControlNumber: "PCN-001",
    payerClaimControlNumber: null,
    totalBilled: decimal("100.00"),
    lines: [claimLine],
  };
  const tx = {
    $queryRaw: vi.fn().mockResolvedValue([{ id: "era-import-001" }]),
    eraImport: {
      findFirst: vi.fn().mockResolvedValue({
        id: "era-import-001",
        practiceId: "practice-001",
        payerId: "payer-001",
        status: "VALIDATED",
        claims: [{
          id: "era-claim-001",
          patientControlNumber: "PCN-001",
          payerClaimControlNumber: null,
          totalChargeAmount: decimal("100.00"),
          insuranceClaimId: null,
          serviceLines: [serviceLine],
        }],
      }),
      update: vi.fn().mockResolvedValue({}),
    },
    auditEvent: {
      findFirst: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockResolvedValue({}),
    },
    eraClaim: {
      findFirst: vi.fn().mockResolvedValue(null),
      update: vi.fn().mockResolvedValue({}),
      count: vi.fn().mockResolvedValue(0),
    },
    insuranceClaim: { findMany: vi.fn().mockResolvedValue([claim]) },
    eraServiceLine: { update: vi.fn().mockResolvedValue({}) },
    eraException: { create: vi.fn().mockResolvedValue({}) },
  };
  return { tx, claim, claimLine, serviceLine };
}

function makeFormData() {
  const formData = new FormData();
  formData.set("importId", "era-import-001");
  return formData;
}

describe("ERA claim matching ownership guard", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.currentUser.mockResolvedValue({
      id: "billing-user-001",
      active: true,
      role: "BILLING",
      practiceId: "practice-001",
    });
    mocks.redirect.mockImplementation((path: string) => {
      throw new Error(`REDIRECT:${path}`);
    });
  });

  async function run(transaction: ReturnType<typeof buildTransaction>) {
    mocks.db.$transaction.mockImplementation(
      async (callback: (tx: typeof transaction.tx) => Promise<unknown>) => callback(transaction.tx),
    );
    await expect(matchEraImport(makeFormData())).rejects.toThrow(
      "REDIRECT:/billing/era/era-import-001?result=matching-complete",
    );
  }

  it("links a matching same-practice, same-patient ChargeLine", async () => {
    const transaction = buildTransaction();
    await run(transaction);

    expect(transaction.tx.eraServiceLine.update).toHaveBeenCalledWith({
      where: { id: "era-service-line-001" },
      data: expect.objectContaining({
        insuranceClaimLineId: transaction.claimLine.id,
        chargeLineId: transaction.claimLine.chargeLineId,
        matchStatus: "MATCHED",
      }),
    });
  });

  it.each([
    ["practice", { chargePracticeId: "other-practice" }],
    ["patient", { chargePatientId: "other-patient" }],
    ["claim-line practice", { linePracticeId: "other-practice" }],
    ["claim-line patient", { linePatientId: "other-patient" }],
  ] as const)("does not link a ChargeLine with mismatched %s ownership", async (_label, options) => {
    const transaction = buildTransaction(options);
    await run(transaction);

    const lineUpdates = transaction.tx.eraServiceLine.update.mock.calls.map((call) => call[0]);
    expect(lineUpdates).toHaveLength(1);
    expect(lineUpdates[0].data).not.toHaveProperty("insuranceClaimLineId");
    expect(lineUpdates[0].data.matchStatus).toBe("EXCEPTION");
    expect(transaction.tx.eraException.create).toHaveBeenCalled();
  });

  it("does not match a claim whose Patient relationship is inconsistent", async () => {
    const transaction = buildTransaction({ claimPatientPracticeId: "other-practice" });
    await run(transaction);

    expect(transaction.tx.eraServiceLine.update).not.toHaveBeenCalled();
    expect(transaction.tx.eraClaim.update).not.toHaveBeenCalled();
  });
});
