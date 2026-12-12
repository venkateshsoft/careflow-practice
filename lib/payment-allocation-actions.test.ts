import { Prisma } from "@prisma/client";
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

import { allocatePayment } from "./payment-allocation-actions";

const decimal = (value: string) => new Prisma.Decimal(value);

function setup(input?: { paymentCurrency?: string; chargeCurrency?: string }) {
  const payment = {
    id: "payment-1",
    practiceId: "practice-1",
    patientId: "patient-1",
    currency: input?.paymentCurrency ?? "USD",
    status: "POSTED",
    amount: decimal("100.00"),
  };
  const charge = {
    id: "charge-1",
    practiceId: "practice-1",
    patientId: "patient-1",
    currency: input?.chargeCurrency ?? "USD",
    status: "POSTED",
    totalAmount: decimal("100.00"),
  };
  const tx = {
    $queryRaw: vi.fn().mockResolvedValue([{ id: "locked" }]),
    payment: { findFirst: vi.fn().mockResolvedValue(payment) },
    charge: { findFirst: vi.fn().mockResolvedValue(charge) },
    paymentAllocation: {
      aggregate: vi.fn().mockResolvedValue({ _sum: { amount: null } }),
      findUnique: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockResolvedValue({ id: "allocation-1" }),
      update: vi.fn(),
    },
    chargeAdjustment: { findMany: vi.fn().mockResolvedValue([]) },
    auditEvent: { create: vi.fn().mockResolvedValue({ id: "audit-1" }) },
  };
  mocks.db.$transaction.mockImplementation((callback: (value: typeof tx) => unknown) => callback(tx));
  return { tx };
}

function form() {
  const data = new FormData();
  data.set("paymentId", "payment-1");
  data.set("chargeId", "charge-1");
  data.set("amount", "25.00");
  return data;
}

describe("allocatePayment tenant and currency context", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.currentUser.mockResolvedValue({
      id: "billing-1",
      practiceId: "practice-1",
      role: "BILLING",
      active: true,
    });
  });

  it("rejects currency mismatches before writing an allocation", async () => {
    const { tx } = setup({ chargeCurrency: "EUR" });

    await expect(allocatePayment(form())).rejects.toThrow(
      "NEXT_REDIRECT:/billing?result=invalid-data",
    );

    expect(tx.paymentAllocation.create).not.toHaveBeenCalled();
    expect(tx.paymentAllocation.update).not.toHaveBeenCalled();
    expect(tx.auditEvent.create).not.toHaveBeenCalled();
  });

  it("writes verified practice, patient, and currency context on new allocations", async () => {
    const { tx } = setup();

    await expect(allocatePayment(form())).rejects.toThrow(
      "NEXT_REDIRECT:/billing?result=payment-allocated",
    );

    expect(tx.paymentAllocation.create).toHaveBeenCalledWith({
      data: {
        paymentId: "payment-1",
        chargeId: "charge-1",
        practiceId: "practice-1",
        patientId: "patient-1",
        currency: "USD",
        amount: decimal("25.00"),
      },
    });
  });
});
