import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Prisma, PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const enabled = process.env.CAREFLOW_RUN_PG_INTEGRATION === "1";
const integrationDescribe = enabled ? describe : describe.skip;
const expectedHost = "ep-winter-star-bih7m6jz-pooler.c-5.ap-southeast-1.aws.neon.tech";
const rollbackSignal = new Error("ROLLBACK_SYNTHETIC_PAYMENT_CHARGE_FIXTURE");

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

async function rollbackFixture(callback: (tx: Prisma.TransactionClient) => Promise<void>) {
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
  code: "P2003",
): Promise<void> {
  let caught: unknown;
  try {
    await operation();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(Prisma.PrismaClientKnownRequestError);
  expect((caught as Prisma.PrismaClientKnownRequestError).code).toBe(code);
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
  const practiceA = `cf6c-practice-a-${suffix}`;
  const practiceB = `cf6c-practice-b-${suffix}`;
  await tx.practice.create({ data: { id: practiceA, name: "Synthetic CF-006-02 Phase 2C A", timezone: "UTC" } });
  await tx.practice.create({ data: { id: practiceB, name: "Synthetic CF-006-02 Phase 2C B", timezone: "UTC" } });

  const makeUser = (label: string, practiceId: string) => tx.user.create({
    data: {
      id: `cf6c-user-${label}-${suffix}`,
      email: `cf6c-${label}-${suffix}@example.invalid`,
      displayName: "Synthetic Ownership Test User",
      role: "ADMIN",
      practiceId,
    },
  });
  const creator = await makeUser("creator", practiceA);
  const optionalActor = await makeUser("actor", practiceA);
  const otherUser = await makeUser("other", practiceB);

  const makePatient = (label: string, practiceId: string) => tx.patient.create({
    data: {
      id: `cf6c-patient-${label}-${suffix}`,
      mrn: `CF6C-${suffix}-${label}`,
      firstName: "Synthetic",
      lastName: "OwnershipTest",
      dateOfBirth: new Date("1990-01-01T00:00:00.000Z"),
      phone: "5550000000",
      practiceId,
    },
  });
  const patientA = await makePatient("a", practiceA);
  const patientB = await makePatient("b", practiceA);
  const patientX = await makePatient("x", practiceB);

  const makeProvider = (label: string, practiceId: string) => tx.provider.create({
    data: {
      id: `cf6c-provider-${label}-${suffix}`,
      displayName: "Synthetic Ownership Test Provider",
      specialty: "Test",
      credential: "TEST",
      practiceId,
    },
  });
  const providerA = await makeProvider("a", practiceA);
  const providerB = await makeProvider("b", practiceA);
  const providerX = await makeProvider("x", practiceB);

  const feeA = await tx.feeSchedule.create({
    data: {
      id: `cf6c-fee-a-${suffix}`,
      name: "Synthetic Phase 2C Fee Schedule A",
      practiceId: practiceA,
      effectiveFrom: new Date("2026-01-01T00:00:00.000Z"),
    },
  });
  const feeX = await tx.feeSchedule.create({
    data: {
      id: `cf6c-fee-x-${suffix}`,
      name: "Synthetic Phase 2C Fee Schedule X",
      practiceId: practiceB,
      effectiveFrom: new Date("2026-01-01T00:00:00.000Z"),
    },
  });

  async function makeEncounter(label: string, practiceId: string, patientId: string, providerId: string) {
    const appointment = await tx.appointment.create({
      data: {
        id: `cf6c-appointment-${label}-${suffix}`,
        startsAt: new Date("2026-12-03T12:00:00.000Z"),
        visitType: "Synthetic ownership test",
        practiceId,
        patientId,
        providerId,
      },
    });
    return tx.clinicalEncounter.create({
      data: {
        id: `cf6c-encounter-${label}-${suffix}`,
        appointmentId: appointment.id,
        practiceId,
        patientId,
        providerId,
        authorId: null,
      },
    });
  }
  const encounterA = await makeEncounter("a", practiceA, patientA.id, providerA.id);
  const encounterB = await makeEncounter("b", practiceA, patientB.id, providerB.id);
  const encounterX = await makeEncounter("x", practiceB, patientX.id, providerX.id);

  const chargeData: Prisma.ChargeUncheckedCreateInput = {
    id: `cf6c-charge-a-${suffix}`,
    encounterId: encounterA.id,
    practiceId: practiceA,
    patientId: patientA.id,
    providerId: providerA.id,
    feeScheduleId: feeA.id,
    status: "DRAFT",
    currency: "USD",
    subtotal: new Prisma.Decimal("100.00"),
    totalAmount: new Prisma.Decimal("100.00"),
    createdById: creator.id,
  };
  const charge = await tx.charge.create({ data: chargeData });

  const paymentData: Prisma.PaymentUncheckedCreateInput = {
    id: `cf6c-payment-a-${suffix}`,
    practiceId: practiceA,
    patientId: patientA.id,
    source: "PATIENT",
    method: "CASH",
    status: "DRAFT",
    amount: new Prisma.Decimal("100.00"),
    currency: "USD",
    receivedAt: new Date("2026-12-03T12:00:00.000Z"),
    createdById: creator.id,
  };
  const payment = await tx.payment.create({ data: paymentData });

  return {
    suffix,
    practiceA,
    practiceB,
    creator,
    optionalActor,
    otherUser,
    patientA,
    patientB,
    patientX,
    providerA,
    providerB,
    providerX,
    feeA,
    feeX,
    encounterA,
    encounterB,
    encounterX,
    charge,
    chargeData,
    payment,
    paymentData,
  };
}

integrationDescribe("PostgreSQL Payment and Charge ownership constraints", () => {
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

  it("accepts valid same-practice Payment and Charge rows with optional fields null", async () => {
    await rollbackFixture(async (tx) => {
      const f = await fixture(tx);
      const payment = await tx.payment.create({
        data: { ...f.paymentData, id: `cf6c-payment-null-optional-${f.suffix}`, reviewedById: null, postedById: null },
      });
      const charge = await tx.charge.create({
        data: {
          ...f.chargeData,
          id: `cf6c-charge-null-optional-${f.suffix}`,
          encounterId: f.encounterB.id,
          patientId: f.patientB.id,
          providerId: f.providerB.id,
          feeScheduleId: null,
          reviewedById: null,
          postedById: null,
          voidedById: null,
        },
      });
      expect(payment.reviewedById).toBeNull();
      expect(charge.feeScheduleId).toBeNull();
    });
  });

  it("rejects a Payment linked to a Patient from another practice", async () => {
    await rollbackFixture(async (tx) => {
      const f = await fixture(tx);
      await expectDatabaseCode(() => tx.payment.create({
        data: { ...f.paymentData, id: `cf6c-payment-cross-patient-${f.suffix}`, patientId: f.patientX.id },
      }), "P2003");
    });
  });

  it.each(["createdById", "reviewedById", "postedById"] as const)(
    "rejects a Payment with a cross-practice %s User",
    async (actorField) => {
      await rollbackFixture(async (tx) => {
        const f = await fixture(tx);
        const data = { ...f.paymentData, id: `cf6c-payment-${actorField}-${f.suffix}` } as Prisma.PaymentUncheckedCreateInput;
        (data as unknown as Record<string, unknown>)[actorField] = f.otherUser.id;
        await expectDatabaseCode(() => tx.payment.create({ data }), "P2003");
      });
    },
  );

  it("rejects a Charge linked to an Encounter from another practice", async () => {
    await rollbackFixture(async (tx) => {
      const f = await fixture(tx);
      await expectDatabaseCode(() => tx.charge.create({
        data: { ...f.chargeData, id: `cf6c-charge-cross-encounter-${f.suffix}`, encounterId: f.encounterX.id },
      }), "P2003");
    });
  });

  it("rejects a Charge Patient from another practice", async () => {
    await rollbackFixture(async (tx) => {
      const f = await fixture(tx);
      await expectDatabaseCode(() => tx.charge.create({
        data: {
          ...f.chargeData,
          id: `cf6c-charge-cross-patient-${f.suffix}`,
          encounterId: f.encounterB.id,
          patientId: f.patientX.id,
          providerId: f.providerB.id,
        },
      }), "P2003");
    });
  });

  it("rejects a Charge with a same-practice Encounter for another patient/provider", async () => {
    await rollbackFixture(async (tx) => {
      const f = await fixture(tx);
      await expectDatabaseCode(() => tx.charge.create({
        data: { ...f.chargeData, id: `cf6c-charge-cross-encounter-patient-${f.suffix}`, encounterId: f.encounterB.id },
      }), "P2003");
    });
    await rollbackFixture(async (tx) => {
      const f = await fixture(tx);
      await expectDatabaseCode(() => tx.charge.create({
        data: {
          ...f.chargeData,
          id: `cf6c-charge-cross-provider-${f.suffix}`,
          encounterId: f.encounterB.id,
          patientId: f.patientB.id,
          providerId: f.providerA.id,
        },
      }), "P2003");
    });
  });

  it("rejects a Charge Provider from another practice", async () => {
    await rollbackFixture(async (tx) => {
      const f = await fixture(tx);
      await expectDatabaseCode(() => tx.charge.create({
        data: {
          ...f.chargeData,
          id: `cf6c-charge-cross-provider-practice-${f.suffix}`,
          encounterId: f.encounterB.id,
          patientId: f.patientB.id,
          providerId: f.providerX.id,
        },
      }), "P2003");
    });
  });

  it("accepts a ChargeAdjustment whose Charge, Patient, and practice agree", async () => {
    await rollbackFixture(async (tx) => {
      const f = await fixture(tx);
      const adjustment = await tx.chargeAdjustment.create({
        data: {
          id: `cf6c-adjustment-valid-${f.suffix}`,
          chargeId: f.charge.id,
          practiceId: f.practiceA,
          patientId: f.patientA.id,
          type: "CREDIT",
          amount: new Prisma.Decimal("1.00"),
          reason: "Synthetic ownership fixture",
          createdById: f.creator.id,
        },
      });
      expect(adjustment.patientId).toBe(f.patientA.id);
    });
  });

  it("rejects a ChargeAdjustment Patient from another practice", async () => {
    await rollbackFixture(async (tx) => {
      const f = await fixture(tx);
      await expectDatabaseCode(() => tx.chargeAdjustment.create({
        data: {
          id: `cf6c-adjustment-cross-practice-${f.suffix}`,
          chargeId: f.charge.id,
          practiceId: f.practiceA,
          patientId: f.patientX.id,
          type: "CREDIT",
          amount: new Prisma.Decimal("1.00"),
          reason: "Synthetic cross-practice rejection",
          createdById: f.creator.id,
        },
      }), "P2003");
    });
  });

  it("rejects a ChargeAdjustment Patient that differs from its Charge Patient", async () => {
    await rollbackFixture(async (tx) => {
      const f = await fixture(tx);
      await expectDatabaseCode(() => tx.chargeAdjustment.create({
        data: {
          id: `cf6c-adjustment-cross-patient-${f.suffix}`,
          chargeId: f.charge.id,
          practiceId: f.practiceA,
          patientId: f.patientB.id,
          type: "CREDIT",
          amount: new Prisma.Decimal("1.00"),
          reason: "Synthetic cross-patient rejection",
          createdById: f.creator.id,
        },
      }), "P2003");
    });
  });

  it("rejects a FeeSchedule from another practice", async () => {
    await rollbackFixture(async (tx) => {
      const f = await fixture(tx);
      await expectDatabaseCode(() => tx.charge.create({
        data: {
          ...f.chargeData,
          id: `cf6c-charge-cross-fee-${f.suffix}`,
          encounterId: f.encounterB.id,
          patientId: f.patientB.id,
          providerId: f.providerB.id,
          feeScheduleId: f.feeX.id,
        },
      }), "P2003");
    });
  });

  it.each(["createdById", "reviewedById", "postedById", "voidedById"] as const)(
    "rejects a Charge with a cross-practice %s User",
    async (actorField) => {
      await rollbackFixture(async (tx) => {
        const f = await fixture(tx);
        const data = {
          ...f.chargeData,
          id: `cf6c-charge-${actorField}-${f.suffix}`,
          encounterId: f.encounterB.id,
          patientId: f.patientB.id,
          providerId: f.providerB.id,
        } as Prisma.ChargeUncheckedCreateInput;
        (data as unknown as Record<string, unknown>)[actorField] = f.otherUser.id;
        await expectDatabaseCode(() => tx.charge.create({ data }), "P2003");
      });
    },
  );

  it("sets only feeScheduleId null when its optional parent is deleted", async () => {
    await rollbackFixture(async (tx) => {
      const f = await fixture(tx);
      await tx.feeSchedule.delete({ where: { id: f.feeA.id } });
      const result = await tx.charge.findUniqueOrThrow({
        where: { id: f.charge.id },
        select: { feeScheduleId: true, practiceId: true },
      });
      expect(result.feeScheduleId).toBeNull();
      expect(result.practiceId).toBe(f.practiceA);
    });
  });

  it("preserves optional actor SET NULL behavior without clearing practiceId", async () => {
    await rollbackFixture(async (tx) => {
      const f = await fixture(tx);
      await tx.payment.update({
        where: { id: f.payment.id },
        data: { reviewedById: f.optionalActor.id, postedById: f.optionalActor.id },
      });
      await tx.charge.update({
        where: { id: f.charge.id },
        data: {
          reviewedById: f.optionalActor.id,
          postedById: f.optionalActor.id,
          voidedById: f.optionalActor.id,
        },
      });
      await tx.user.delete({ where: { id: f.optionalActor.id } });
      const payment = await tx.payment.findUniqueOrThrow({
        where: { id: f.payment.id },
        select: { reviewedById: true, postedById: true, practiceId: true },
      });
      const charge = await tx.charge.findUniqueOrThrow({
        where: { id: f.charge.id },
        select: { reviewedById: true, postedById: true, voidedById: true, practiceId: true },
      });
      expect(payment).toMatchObject({ reviewedById: null, postedById: null, practiceId: f.practiceA });
      expect(charge).toMatchObject({ reviewedById: null, postedById: null, voidedById: null, practiceId: f.practiceA });
    });
  });

  it("preserves RESTRICT behavior for required creator ownership", async () => {
    await rollbackFixture(async (tx) => {
      const f = await fixture(tx);
      await expectForeignKeyRejection(() => tx.user.delete({ where: { id: f.creator.id } }));
    });
  });

  it("preserves Charge-to-Encounter RESTRICT deletion behavior", async () => {
    await rollbackFixture(async (tx) => {
      const f = await fixture(tx);
      await expectForeignKeyRejection(() => tx.clinicalEncounter.delete({ where: { id: f.encounterA.id } }));
    });
  });
});
