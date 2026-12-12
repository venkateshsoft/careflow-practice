import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Prisma, PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const enabled = process.env.CAREFLOW_RUN_PG_INTEGRATION === "1";
const integrationDescribe = enabled ? describe : describe.skip;
const expectedHost = "ep-winter-star-bih7m6jz-pooler.c-5.ap-southeast-1.aws.neon.tech";
const rollbackSignal = new Error("ROLLBACK_SYNTHETIC_PAYMENT_ALLOCATION_FIXTURE");

let prisma: PrismaClient | undefined;

function loadTestDatabaseUrl(): string {
  const contents = readFileSync(join(process.cwd(), ".env.test.local"), "utf8");
  const line = contents
    .split(/\r?\n/)
    .find((entry) => /^\s*(?:export\s+)?TEST_DATABASE_URL\s*=/.test(entry));
  if (!line) throw new Error("TEST_DATABASE_URL is not configured in .env.test.local");

  const raw = line.replace(/^\s*(?:export\s+)?TEST_DATABASE_URL\s*=\s*/, "").trim();
  const value = raw.startsWith("\"") && raw.endsWith("\"")
    ? raw.slice(1, -1)
    : raw.startsWith("'") && raw.endsWith("'")
      ? raw.slice(1, -1)
      : raw;
  const url = new URL(value);

  if (
    url.hostname !== expectedHost ||
    url.pathname !== "/neondb" ||
    url.searchParams.get("sslmode") !== "require"
  ) {
    throw new Error("Integration test refused: TEST_DATABASE_URL is not the confirmed test branch endpoint");
  }

  return value;
}

function db(): PrismaClient {
  if (!prisma) throw new Error("Integration test database has not been initialized");
  return prisma;
}

async function rollbackFixture(
  callback: (tx: Prisma.TransactionClient) => Promise<void>,
): Promise<void> {
  try {
    await db().$transaction(async (tx) => {
      await callback(tx);
      throw rollbackSignal;
    });
  } catch (error) {
    if (error !== rollbackSignal) throw error;
  }
}

async function expectDatabaseCode(
  operation: () => Promise<unknown>,
  expectedCode: "P2002" | "P2003" | "P2004",
): Promise<void> {
  let caught: unknown;
  try {
    await operation();
  } catch (error) {
    caught = error;
  }

  if (
    expectedCode === "P2004" &&
    caught instanceof Prisma.PrismaClientUnknownRequestError
  ) {
    expect(caught.message).toMatch(/PaymentAllocation_amount_reversal_sign_check/i);
    return;
  }

  expect(caught).toBeInstanceOf(Prisma.PrismaClientKnownRequestError);
  expect((caught as Prisma.PrismaClientKnownRequestError).code).toBe(expectedCode);
}

async function expectForeignKeyRejection(operation: () => Promise<unknown>): Promise<void> {
  let caught: unknown;
  try {
    await operation();
  } catch (error) {
    caught = error;
  }

  expect(caught).toBeDefined();
  expect(
    caught instanceof Prisma.PrismaClientKnownRequestError ||
      caught instanceof Prisma.PrismaClientUnknownRequestError,
  ).toBe(true);
}

async function fixture(tx: Prisma.TransactionClient) {
  const suffix = randomUUID();
  const practiceId = `cf6b-practice-${suffix}`;
  const otherPracticeId = `cf6b-other-practice-${suffix}`;
  await tx.practice.create({ data: { id: practiceId, name: "Synthetic CF-006-02 Billing", timezone: "UTC" } });
  await tx.practice.create({ data: { id: otherPracticeId, name: "Synthetic CF-006-02 Other Billing", timezone: "UTC" } });

  const user = await tx.user.create({
    data: {
      id: `cf6b-user-${suffix}`,
      email: `cf6b-${suffix}@example.invalid`,
      displayName: "Synthetic Billing Test User",
      role: "ADMIN",
      practiceId,
    },
  });
  const otherUser = await tx.user.create({
    data: {
      id: `cf6b-other-user-${suffix}`,
      email: `cf6b-other-${suffix}@example.invalid`,
      displayName: "Synthetic Other Practice Test User",
      role: "ADMIN",
      practiceId: otherPracticeId,
    },
  });

  const makePatient = (id: string, mrn: string, ownerPracticeId: string) => tx.patient.create({
    data: {
      id,
      mrn: `CF6B-${suffix}-${mrn}`,
      firstName: "Synthetic",
      lastName: "AllocationTest",
      dateOfBirth: new Date("1990-01-01T00:00:00.000Z"),
      phone: "5550000000",
      practiceId: ownerPracticeId,
    },
  });
  const makeProvider = (id: string, ownerPracticeId: string) => tx.provider.create({
    data: {
      id,
      displayName: "Synthetic Allocation Provider",
      specialty: "Test",
      credential: "TEST",
      practiceId: ownerPracticeId,
    },
  });

  const patientA = await makePatient(`cf6b-patient-a-${suffix}`, "A", practiceId);
  const patientB = await makePatient(`cf6b-patient-b-${suffix}`, "B", practiceId);
  const otherPatient = await makePatient(`cf6b-patient-x-${suffix}`, "X", otherPracticeId);
  const providerA = await makeProvider(`cf6b-provider-a-${suffix}`, practiceId);
  const providerOther = await makeProvider(`cf6b-provider-x-${suffix}`, otherPracticeId);

  async function makeCharge(
    label: string,
    ownerPracticeId: string,
    patientId: string,
    providerId: string,
    currency = "USD",
  ) {
    const appointment = await tx.appointment.create({
      data: {
        id: `cf6b-appointment-${label}-${suffix}`,
        startsAt: new Date("2026-12-03T12:00:00.000Z"),
        visitType: "Synthetic allocation test",
        practiceId: ownerPracticeId,
        patientId,
        providerId,
      },
    });
    const encounter = await tx.clinicalEncounter.create({
      data: {
        id: `cf6b-encounter-${label}-${suffix}`,
        appointmentId: appointment.id,
        practiceId: ownerPracticeId,
        patientId,
        providerId,
        authorId: null,
      },
    });
    return tx.charge.create({
      data: {
        id: `cf6b-charge-${label}-${suffix}`,
        encounterId: encounter.id,
        practiceId: ownerPracticeId,
        patientId,
        providerId,
        status: "POSTED",
        currency,
        subtotal: new Prisma.Decimal("100.00"),
        totalAmount: new Prisma.Decimal("100.00"),
        createdById: ownerPracticeId === practiceId ? user.id : otherUser.id,
      },
    });
  }

  async function makePayment(
    label: string,
    ownerPracticeId: string,
    patientId: string,
    currency = "USD",
    amount = "100.00",
    reversalOfPaymentId?: string,
  ) {
    return tx.payment.create({
      data: {
        id: `cf6b-payment-${label}-${suffix}`,
        practiceId: ownerPracticeId,
        patientId,
        source: "PATIENT",
        method: "CASH",
        status: "POSTED",
        amount: new Prisma.Decimal(amount),
        currency,
        receivedAt: new Date("2026-12-03T12:00:00.000Z"),
        createdById: ownerPracticeId === practiceId ? user.id : otherUser.id,
        reversalOfPaymentId,
      },
    });
  }

  const chargeA = await makeCharge("a", practiceId, patientA.id, providerA.id);
  const chargeB = await makeCharge("b", practiceId, patientB.id, providerA.id);
  const otherCharge = await makeCharge("x", otherPracticeId, otherPatient.id, providerOther.id);
  const paymentA = await makePayment("a", practiceId, patientA.id);
  const paymentB = await makePayment("b", practiceId, patientB.id);
  const otherPayment = await makePayment("x", otherPracticeId, otherPatient.id);

  return {
    suffix,
    practiceId,
    otherPracticeId,
    patientA,
    patientB,
    otherPatient,
    chargeA,
    chargeB,
    otherCharge,
    paymentA,
    paymentB,
    otherPayment,
    makeCharge,
    makePayment,
  };
}

function allocationData(input: {
  id: string;
  paymentId: string;
  chargeId: string;
  practiceId: string;
  patientId: string;
  currency: string;
  amount: string;
  reversalOfAllocationId?: string | null;
}) {
  return {
    ...input,
    amount: new Prisma.Decimal(input.amount),
  };
}

integrationDescribe("PostgreSQL PaymentAllocation tenant constraints", () => {
  beforeAll(() => {
    prisma = new PrismaClient({
      datasources: { db: { url: loadTestDatabaseUrl() } },
      log: [],
    });
  });

  afterAll(async () => {
    await prisma?.$disconnect();
    prisma = undefined;
  });

  it("accepts a valid same-practice, same-patient allocation", async () => {
    await rollbackFixture(async (tx) => {
      const f = await fixture(tx);
      const allocation = await tx.paymentAllocation.create({
        data: allocationData({
          id: `cf6b-allocation-${f.suffix}`,
          paymentId: f.paymentA.id,
          chargeId: f.chargeA.id,
          practiceId: f.practiceId,
          patientId: f.patientA.id,
          currency: "USD",
          amount: "50.00",
        }),
      });
      expect(allocation.amount.toFixed(2)).toBe("50.00");
    });
  });

  it("preserves the one-allocation-per-payment-and-charge unique key", async () => {
    await rollbackFixture(async (tx) => {
      const f = await fixture(tx);
      const row = allocationData({
        id: `cf6b-allocation-first-${f.suffix}`,
        paymentId: f.paymentA.id,
        chargeId: f.chargeA.id,
        practiceId: f.practiceId,
        patientId: f.patientA.id,
        currency: "USD",
        amount: "10.00",
      });
      await tx.paymentAllocation.create({ data: row });
      await expectDatabaseCode(() => tx.paymentAllocation.create({
        data: { ...row, id: `cf6b-allocation-duplicate-${f.suffix}` },
      }), "P2002");
    });
  });

  it.each([
    ["cross-practice", "practice"],
    ["cross-patient", "patient"],
  ])("rejects %s payment/charge allocation", async (_label, mismatch) => {
    await rollbackFixture(async (tx) => {
      const f = await fixture(tx);
      const payment = f.paymentA;
      const charge = mismatch === "practice" ? f.otherCharge : f.chargeB;
      await expectDatabaseCode(() => tx.paymentAllocation.create({
        data: allocationData({
          id: `cf6b-invalid-${mismatch}-${f.suffix}`,
          paymentId: payment.id,
          chargeId: charge.id,
          practiceId: f.practiceId,
          patientId: f.patientA.id,
          currency: "USD",
          amount: "10.00",
        }),
      }), "P2003");
    });
  });

  it.each(["payment", "charge"] as const)("rejects a missing %s reference", async (missing) => {
    await rollbackFixture(async (tx) => {
      const f = await fixture(tx);
      await expectDatabaseCode(() => tx.paymentAllocation.create({
        data: allocationData({
          id: `cf6b-missing-${missing}-${f.suffix}`,
          paymentId: missing === "payment" ? `missing-payment-${f.suffix}` : f.paymentA.id,
          chargeId: missing === "charge" ? `missing-charge-${f.suffix}` : f.chargeA.id,
          practiceId: f.practiceId,
          patientId: f.patientA.id,
          currency: "USD",
          amount: "10.00",
        }),
      }), "P2003");
    });
  });

  it("rejects a payment/charge currency mismatch", async () => {
    await rollbackFixture(async (tx) => {
      const f = await fixture(tx);
      const euroCharge = await f.makeCharge("euro", f.practiceId, f.patientA.id, `cf6b-provider-a-${f.suffix}`, "EUR");
      await expectDatabaseCode(() => tx.paymentAllocation.create({
        data: allocationData({
          id: `cf6b-currency-mismatch-${f.suffix}`,
          paymentId: f.paymentA.id,
          chargeId: euroCharge.id,
          practiceId: f.practiceId,
          patientId: f.patientA.id,
          currency: "USD",
          amount: "10.00",
        }),
      }), "P2003");
    });
  });

  it("accepts a negative reversal allocation and preserves the signed charge total", async () => {
    await rollbackFixture(async (tx) => {
      const f = await fixture(tx);
      const original = await tx.paymentAllocation.create({
        data: allocationData({
          id: `cf6b-original-allocation-${f.suffix}`,
          paymentId: f.paymentA.id,
          chargeId: f.chargeA.id,
          practiceId: f.practiceId,
          patientId: f.patientA.id,
          currency: "USD",
          amount: "40.00",
        }),
      });
      const reversalPayment = await f.makePayment(
        "reversal",
        f.practiceId,
        f.patientA.id,
        "USD",
        "-40.00",
        f.paymentA.id,
      );
      await tx.paymentAllocation.create({
        data: allocationData({
          id: `cf6b-reversal-allocation-${f.suffix}`,
          paymentId: reversalPayment.id,
          chargeId: f.chargeA.id,
          practiceId: f.practiceId,
          patientId: f.patientA.id,
          currency: "USD",
          amount: "-40.00",
          reversalOfAllocationId: original.id,
        }),
      });
      const aggregate = await tx.paymentAllocation.aggregate({
        where: { chargeId: f.chargeA.id },
        _sum: { amount: true },
      });
      expect(aggregate._sum.amount?.toFixed(2)).toBe("0.00");
    });
  });

  it("rejects a reversal that crosses patient ownership", async () => {
    await rollbackFixture(async (tx) => {
      const f = await fixture(tx);
      const original = await tx.paymentAllocation.create({
        data: allocationData({
          id: `cf6b-original-${f.suffix}`,
          paymentId: f.paymentA.id,
          chargeId: f.chargeA.id,
          practiceId: f.practiceId,
          patientId: f.patientA.id,
          currency: "USD",
          amount: "20.00",
        }),
      });
      await expectDatabaseCode(() => tx.paymentAllocation.create({
        data: allocationData({
          id: `cf6b-cross-patient-reversal-${f.suffix}`,
          paymentId: f.paymentB.id,
          chargeId: f.chargeB.id,
          practiceId: f.practiceId,
          patientId: f.patientB.id,
          currency: "USD",
          amount: "-20.00",
          reversalOfAllocationId: original.id,
        }),
      }), "P2003");
    });
  });

  it("rejects a reversal that crosses practice ownership", async () => {
    await rollbackFixture(async (tx) => {
      const f = await fixture(tx);
      const original = await tx.paymentAllocation.create({
        data: allocationData({
          id: `cf6b-original-cross-practice-${f.suffix}`,
          paymentId: f.paymentA.id,
          chargeId: f.chargeA.id,
          practiceId: f.practiceId,
          patientId: f.patientA.id,
          currency: "USD",
          amount: "20.00",
        }),
      });
      await expectDatabaseCode(() => tx.paymentAllocation.create({
        data: allocationData({
          id: `cf6b-cross-practice-reversal-${f.suffix}`,
          paymentId: f.otherPayment.id,
          chargeId: f.otherCharge.id,
          practiceId: f.otherPracticeId,
          patientId: f.otherPatient.id,
          currency: "USD",
          amount: "-20.00",
          reversalOfAllocationId: original.id,
        }),
      }), "P2003");
    });
  });

  it.each([
    ["positive", "20.00", true],
    ["negative", "-20.00", false],
    ["zero", "0.00", false],
  ] as const)("rejects an invalid %s amount/reference sign combination", async (_label, amount, isReversal) => {
    await rollbackFixture(async (tx) => {
      const f = await fixture(tx);
      let originalId: string | null = null;
      let paymentId = f.paymentA.id;
      if (isReversal) {
        const original = await tx.paymentAllocation.create({
          data: allocationData({
            id: `cf6b-original-sign-${f.suffix}`,
            paymentId: f.paymentA.id,
            chargeId: f.chargeA.id,
            practiceId: f.practiceId,
            patientId: f.patientA.id,
            currency: "USD",
            amount: "20.00",
          }),
        });
        originalId = original.id;
        const reversalPayment = await f.makePayment("sign-reversal", f.practiceId, f.patientA.id, "USD", "-20.00", f.paymentA.id);
        paymentId = reversalPayment.id;
      }
      await expectDatabaseCode(() => tx.paymentAllocation.create({
        data: allocationData({
          id: `cf6b-invalid-sign-${f.suffix}`,
          paymentId,
          chargeId: f.chargeA.id,
          practiceId: f.practiceId,
          patientId: f.patientA.id,
          currency: "USD",
          amount,
          reversalOfAllocationId: originalId,
        }),
      }), "P2004");
    });
  });

  it.each(["payment", "charge", "original allocation"] as const)(
    "preserves RESTRICT deletion behavior for a linked %s",
    async (target) => {
      await rollbackFixture(async (tx) => {
        const f = await fixture(tx);
        const original = await tx.paymentAllocation.create({
          data: allocationData({
            id: `cf6b-original-delete-${f.suffix}`,
            paymentId: f.paymentA.id,
            chargeId: f.chargeA.id,
            practiceId: f.practiceId,
            patientId: f.patientA.id,
            currency: "USD",
            amount: "20.00",
          }),
        });
        if (target === "original allocation") {
          const reversalPayment = await f.makePayment(
            "delete-reversal",
            f.practiceId,
            f.patientA.id,
            "USD",
            "-20.00",
            f.paymentA.id,
          );
          await tx.paymentAllocation.create({
            data: allocationData({
              id: `cf6b-reversal-delete-${f.suffix}`,
              paymentId: reversalPayment.id,
              chargeId: f.chargeA.id,
              practiceId: f.practiceId,
              patientId: f.patientA.id,
              currency: "USD",
              amount: "-20.00",
              reversalOfAllocationId: original.id,
            }),
          });
        }

        const deletion = target === "payment"
          ? () => tx.payment.delete({ where: { id: f.paymentA.id } })
          : target === "charge"
            ? () => tx.charge.delete({ where: { id: f.chargeA.id } })
            : () => tx.paymentAllocation.delete({ where: { id: original.id } });
        await expectForeignKeyRejection(deletion);
      });
    },
  );
});
