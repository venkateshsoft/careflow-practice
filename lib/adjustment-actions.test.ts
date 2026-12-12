import { AdjustmentType, AdjustmentStatus, ChargeStatus, Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  currentUser: vi.fn(),
  redirect: vi.fn((path: string) => { throw new Error(`NEXT_REDIRECT:${path}`); }),
  revalidatePath: vi.fn(),
  db: { $transaction: vi.fn() },
}));

vi.mock("@/lib/auth", () => ({ currentUser: mocks.currentUser }));
vi.mock("@/lib/db", () => ({ db: mocks.db }));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));

import { postChargeAdjustment } from "./adjustment-actions";

const decimal = (value: string) => new Prisma.Decimal(value);

function setup(input: {
  chargeAmount?: string;
  candidateType?: AdjustmentType;
  candidateAmount?: string;
  postedAdjustments?: Array<{ type: AdjustmentType; amount: Prisma.Decimal }>;
  allocations?: Array<{
    amount: Prisma.Decimal;
    payment: { practiceId: string; patientId: string; currency: string };
  }>;
}) {
  const adjustment = {
    id: "adjustment-new",
    chargeId: "charge-1",
    type: input.candidateType ?? AdjustmentType.CREDIT,
    amount: decimal(input.candidateAmount ?? "30.00"),
    status: AdjustmentStatus.DRAFT,
    reviewedAt: new Date("2026-11-30T12:00:00Z"),
    reviewedById: "reviewer-1",
  };
  const charge = {
    id: "charge-1",
    practiceId: "practice-1",
    patientId: "patient-1",
    currency: "USD",
    status: ChargeStatus.POSTED,
    totalAmount: decimal(input.chargeAmount ?? "100.00"),
  };
  const tx = {
    $queryRaw: vi.fn().mockResolvedValue([{ id: "locked" }]),
    chargeAdjustment: {
      findFirst: vi.fn()
        .mockResolvedValueOnce({ id: adjustment.id, chargeId: charge.id })
        .mockResolvedValueOnce(adjustment),
      findMany: vi.fn().mockResolvedValue(input.postedAdjustments ?? []),
      update: vi.fn().mockResolvedValue({ ...adjustment, status: AdjustmentStatus.POSTED }),
    },
    charge: { findFirst: vi.fn().mockResolvedValue(charge) },
    paymentAllocation: {
      findMany: vi.fn().mockResolvedValue(input.allocations ?? []),
    },
    auditEvent: { create: vi.fn().mockResolvedValue({ id: "audit-1" }) },
  };
  mocks.db.$transaction.mockImplementation((callback: (value: typeof tx) => unknown) => callback(tx));
  return { tx, adjustment };
}

function form() {
  const data = new FormData();
  data.set("adjustmentId", "adjustment-new");
  return data;
}

describe("postChargeAdjustment", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.currentUser.mockResolvedValue({
      id: "billing-1",
      practiceId: "practice-1",
      role: "BILLING",
      active: true,
      email: "billing@careflow.demo",
    });
  });

  it("rejects a credit that exceeds the balance after posted allocations", async () => {
    const { tx } = setup({
      candidateAmount: "30.00",
      allocations: [{
        amount: decimal("80.00"),
        payment: {
          practiceId: "practice-1",
          patientId: "patient-1",
          currency: "USD",
        },
      }],
    });

    await expect(postChargeAdjustment(form())).rejects.toThrow(
      "NEXT_REDIRECT:/billing?result=negative-balance",
    );

    expect(tx.paymentAllocation.findMany).toHaveBeenCalledWith({
      where: {
        chargeId: "charge-1",
        payment: { status: "POSTED" },
      },
      select: {
        amount: true,
        payment: {
          select: {
            practiceId: true,
            patientId: true,
            currency: true,
          },
        },
      },
    });
    expect(tx.chargeAdjustment.update).not.toHaveBeenCalled();
    expect(tx.auditEvent.create).not.toHaveBeenCalled();
  });

  it("posts a credit that exactly settles the remaining balance and audits it", async () => {
    const { tx } = setup({
      candidateAmount: "20.00",
      allocations: [{
        amount: decimal("80.00"),
        payment: {
          practiceId: "practice-1",
          patientId: "patient-1",
          currency: "USD",
        },
      }],
    });

    await expect(postChargeAdjustment(form())).rejects.toThrow(
      "NEXT_REDIRECT:/billing?result=adjustment-posted",
    );

    expect(tx.chargeAdjustment.update).toHaveBeenCalledWith({
      where: { id: "adjustment-new" },
      data: expect.objectContaining({ status: AdjustmentStatus.POSTED }),
    });
    expect(tx.auditEvent.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        action: "CHARGE_ADJUSTMENT_POSTED",
        metadata: expect.objectContaining({
          netChargeAmount: "80.00",
          remainingBalance: "0.00",
        }),
      }),
    }));
  });

  it("includes reversed posted adjustments and negative allocations when validating", async () => {
    const { tx } = setup({
      candidateType: AdjustmentType.CREDIT,
      candidateAmount: "110.00",
      postedAdjustments: [
        { type: AdjustmentType.CREDIT, amount: decimal("20.00") },
        // ERA adjustment reversal: same positive amount, opposite type.
        { type: AdjustmentType.DEBIT, amount: decimal("20.00") },
      ],
      allocations: [
        {
          amount: decimal("80.00"),
          payment: {
            practiceId: "practice-1",
            patientId: "patient-1",
            currency: "USD",
          },
        },
        // ERA payment reversal: negative allocation remains on a posted payment.
        {
          amount: decimal("-80.00"),
          payment: {
            practiceId: "practice-1",
            patientId: "patient-1",
            currency: "USD",
          },
        },
      ],
    });

    await expect(postChargeAdjustment(form())).rejects.toThrow(
      "NEXT_REDIRECT:/billing?result=negative-balance",
    );
    expect(tx.chargeAdjustment.update).not.toHaveBeenCalled();
  });

  it("permits a debit adjustment to increase the balance of a fully paid charge", async () => {
    const { tx } = setup({
      candidateType: AdjustmentType.DEBIT,
      candidateAmount: "15.00",
      allocations: [{
        amount: decimal("100.00"),
        payment: {
          practiceId: "practice-1",
          patientId: "patient-1",
          currency: "USD",
        },
      }],
    });

    await expect(postChargeAdjustment(form())).rejects.toThrow(
      "NEXT_REDIRECT:/billing?result=adjustment-posted",
    );
    expect(tx.auditEvent.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        metadata: expect.objectContaining({ remainingBalance: "15.00" }),
      }),
    }));
  });

  it("fails closed when an allocation's payment belongs to another practice", async () => {
    const { tx } = setup({
      allocations: [{
        amount: decimal("10.00"),
        payment: {
          practiceId: "practice-2",
          patientId: "patient-1",
          currency: "USD",
        },
      }],
    });

    await expect(postChargeAdjustment(form())).rejects.toThrow(
      "NEXT_REDIRECT:/billing?result=invalid-allocation-integrity",
    );
    expect(tx.chargeAdjustment.update).not.toHaveBeenCalled();
    expect(tx.auditEvent.create).not.toHaveBeenCalled();
  });

  it("fails closed when an allocation's payment belongs to another patient", async () => {
    const { tx } = setup({
      allocations: [{
        amount: decimal("10.00"),
        payment: {
          practiceId: "practice-1",
          patientId: "patient-2",
          currency: "USD",
        },
      }],
    });

    await expect(postChargeAdjustment(form())).rejects.toThrow(
      "NEXT_REDIRECT:/billing?result=invalid-allocation-integrity",
    );
    expect(tx.chargeAdjustment.update).not.toHaveBeenCalled();
    expect(tx.auditEvent.create).not.toHaveBeenCalled();
  });

  it("fails closed when an allocation's payment currency differs from the charge", async () => {
    const { tx } = setup({
      allocations: [{
        amount: decimal("10.00"),
        payment: {
          practiceId: "practice-1",
          patientId: "patient-1",
          currency: "CAD",
        },
      }],
    });

    await expect(postChargeAdjustment(form())).rejects.toThrow(
      "NEXT_REDIRECT:/billing?result=invalid-allocation-integrity",
    );
    expect(tx.chargeAdjustment.update).not.toHaveBeenCalled();
    expect(tx.auditEvent.create).not.toHaveBeenCalled();
  });

  it("includes a valid negative ERA reversal allocation when checking the balance", async () => {
    const { tx } = setup({
      candidateAmount: "100.00",
      allocations: [
        {
          amount: decimal("80.00"),
          payment: {
            practiceId: "practice-1",
            patientId: "patient-1",
            currency: "USD",
          },
        },
        {
          amount: decimal("-80.00"),
          payment: {
            practiceId: "practice-1",
            patientId: "patient-1",
            currency: "USD",
          },
        },
      ],
    });

    await expect(postChargeAdjustment(form())).rejects.toThrow(
      "NEXT_REDIRECT:/billing?result=adjustment-posted",
    );
    expect(tx.chargeAdjustment.update).toHaveBeenCalled();
    expect(tx.auditEvent.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        metadata: expect.objectContaining({ remainingBalance: "0.00" }),
      }),
    }));
  });
});
