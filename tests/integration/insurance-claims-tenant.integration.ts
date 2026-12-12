import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Prisma, PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const enabled = process.env.CAREFLOW_RUN_PG_INTEGRATION === "1";
const integrationDescribe = enabled ? describe : describe.skip;
const expectedHost = "ep-winter-star-bih7m6jz-pooler.c-5.ap-southeast-1.aws.neon.tech";
const rollbackSignal = new Error("ROLLBACK_SYNTHETIC_CLAIM_FIXTURE");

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

async function expectForeignKeyRejection(operation: () => Promise<unknown>): Promise<void> {
  let caught: unknown;
  try {
    await operation();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeDefined();
  if (caught instanceof Prisma.PrismaClientKnownRequestError) {
    expect(caught.code).toBe("P2003");
  } else {
    expect(caught).toBeInstanceOf(Prisma.PrismaClientUnknownRequestError);
    expect((caught as Error).message).toMatch(/23503|foreign key/i);
  }
}

async function fixture(tx: Prisma.TransactionClient) {
  const suffix = randomUUID();
  const practiceA = `cf6d-practice-a-${suffix}`;
  const practiceB = `cf6d-practice-b-${suffix}`;
  await tx.practice.create({ data: { id: practiceA, name: "Synthetic Claims Test A", timezone: "UTC" } });
  await tx.practice.create({ data: { id: practiceB, name: "Synthetic Claims Test B", timezone: "UTC" } });

  const userA = await tx.user.create({
    data: {
      id: `cf6d-user-a-${suffix}`,
      email: `cf6d-a-${suffix}@example.invalid`,
      displayName: "Synthetic Claims Test User A",
      role: "ADMIN",
      practiceId: practiceA,
    },
  });
  const userB = await tx.user.create({
    data: {
      id: `cf6d-user-b-${suffix}`,
      email: `cf6d-b-${suffix}@example.invalid`,
      displayName: "Synthetic Claims Test User B",
      role: "ADMIN",
      practiceId: practiceB,
    },
  });

  const makePatient = (label: string, practiceId: string) => tx.patient.create({
    data: {
      id: `cf6d-patient-${label}-${suffix}`,
      mrn: `CF6D-${label}-${suffix}`,
      firstName: "Synthetic",
      lastName: "ClaimsTest",
      dateOfBirth: new Date("1990-01-01T00:00:00.000Z"),
      phone: "5550000000",
      practiceId,
    },
  });
  const makeProvider = (label: string, practiceId: string) => tx.provider.create({
    data: {
      id: `cf6d-provider-${label}-${suffix}`,
      displayName: "Synthetic Claims Test Provider",
      specialty: "Test",
      credential: "TEST",
      practiceId,
    },
  });

  const patientA = await makePatient("a", practiceA);
  const patientB = await makePatient("b", practiceA);
  const patientX = await makePatient("x", practiceB);
  const providerA = await makeProvider("a", practiceA);
  const providerB = await makeProvider("b", practiceA);
  const providerX = await makeProvider("x", practiceB);

  const payerA = await tx.insurancePayer.create({
    data: { id: `cf6d-payer-a-${suffix}`, practiceId: practiceA, payerCode: `A-${suffix}`, name: "Synthetic Payer A" },
  });
  const payerX = await tx.insurancePayer.create({
    data: { id: `cf6d-payer-x-${suffix}`, practiceId: practiceB, payerCode: `X-${suffix}`, name: "Synthetic Payer X" },
  });

  async function makeCharge(label: string, practiceId: string, patientId: string, providerId: string, createdById: string) {
    const appointment = await tx.appointment.create({
      data: {
        id: `cf6d-appointment-${label}-${suffix}`,
        startsAt: new Date("2026-12-04T12:00:00.000Z"),
        visitType: "Synthetic claims test",
        practiceId,
        patientId,
        providerId,
      },
    });
    const encounter = await tx.clinicalEncounter.create({
      data: {
        id: `cf6d-encounter-${label}-${suffix}`,
        appointmentId: appointment.id,
        practiceId,
        patientId,
        providerId,
        authorId: null,
      },
    });
    const charge = await tx.charge.create({
      data: {
        id: `cf6d-charge-${label}-${suffix}`,
        encounterId: encounter.id,
        practiceId,
        patientId,
        providerId,
        status: "POSTED",
        currency: "USD",
        subtotal: new Prisma.Decimal("100.00"),
        totalAmount: new Prisma.Decimal("100.00"),
        createdById,
      },
    });
    const line = await tx.chargeLine.create({
      data: {
        id: `cf6d-charge-line-${label}-${suffix}`,
        chargeId: charge.id,
        procedureCodeId: procedure.id,
        sequence: 1,
        codeSnapshot: "SYNTHETIC-TEST",
        descriptionSnapshot: "Synthetic claims test line",
        units: 1,
        unitPrice: new Prisma.Decimal("100.00"),
        lineTotal: new Prisma.Decimal("100.00"),
      },
    });
    return { charge, line };
  }

  const procedure = await tx.procedureCode.create({
    data: {
      id: `cf6d-procedure-${suffix}`,
      code: `CF6D${suffix.replaceAll("-", "").slice(0, 8)}`,
      description: "Synthetic test procedure",
      category: "TEST",
    },
  });

  const chargeA = await makeCharge("a", practiceA, patientA.id, providerA.id, userA.id);
  const chargeB = await makeCharge("b", practiceA, patientB.id, providerB.id, userA.id);
  const chargeX = await makeCharge("x", practiceB, patientX.id, providerX.id, userB.id);

  async function makeClaim(label: string, practiceId: string, patientId: string, payerId: string) {
    return tx.insuranceClaim.create({
      data: {
        id: `cf6d-claim-${label}-${suffix}`,
        practiceId,
        patientId,
        payerId,
        patientControlNumber: `CF6D-${label}-${suffix}`,
        status: "DRAFT",
        totalBilled: new Prisma.Decimal("100.00"),
      },
    });
  }

  const claimA = await makeClaim("a", practiceA, patientA.id, payerA.id);
  const claimB = await makeClaim("b", practiceA, patientB.id, payerA.id);
  const claimX = await makeClaim("x", practiceB, patientX.id, payerX.id);

  const makeClaimLine = (label: string, claimId: string, chargeId: string, chargeLineId: string, practiceId: string, patientId: string) =>
    tx.insuranceClaimLine.create({
      data: {
        id: `cf6d-claim-line-${label}-${suffix}`,
        claimId,
        chargeId,
        chargeLineId,
        practiceId,
        patientId,
        submittedAmount: new Prisma.Decimal("100.00"),
        units: null,
        serviceDateFrom: null,
        serviceDateThrough: null,
      },
    });

  const claimLineA = await makeClaimLine("a", claimA.id, chargeA.charge.id, chargeA.line.id, practiceA, patientA.id);
  const claimLineB = await makeClaimLine("b", claimB.id, chargeB.charge.id, chargeB.line.id, practiceA, patientB.id);
  const claimLineX = await makeClaimLine("x", claimX.id, chargeX.charge.id, chargeX.line.id, practiceB, patientX.id);

  return {
    suffix,
    practiceA,
    practiceB,
    userA,
    userB,
    patientA,
    patientB,
    patientX,
    payerA,
    payerX,
    chargeA,
    chargeB,
    chargeX,
    claimA,
    claimB,
    claimX,
    claimLineA,
    claimLineB,
    claimLineX,
  };
}

async function eraFixture(tx: Prisma.TransactionClient, f: Awaited<ReturnType<typeof fixture>>) {
  const makeImport = (label: string, practiceId: string, importedById: string, payerId: string) =>
    tx.eraImport.create({
      data: {
        id: `cf6e-era-import-${label}-${f.suffix}`,
        practiceId,
        payerId,
        fileName: `synthetic-${label}.835`,
        fileHash: `cf6e-${label}-${f.suffix}`,
        rawContent: "SYNTHETIC ERA FIXTURE",
        importedById,
      },
    });
  const importA = await makeImport("a", f.practiceA, f.userA.id, f.payerA.id);
  const importX = await makeImport("x", f.practiceB, f.userB.id, f.payerX.id);

  const makeEraClaim = (
    label: string,
    eraImportId: string,
    practiceId: string,
    patientId: string,
    insuranceClaimId: string,
  ) => tx.eraClaim.create({
    data: {
      id: `cf6e-era-claim-${label}-${f.suffix}`,
      eraImportId,
      practiceId,
      patientId,
      insuranceClaimId,
      patientControlNumber: `CF6E-${label}-${f.suffix}`,
      claimStatusCode: "1",
      totalChargeAmount: new Prisma.Decimal("100.00"),
      paymentAmount: new Prisma.Decimal("90.00"),
      patientResponsibilityAmount: new Prisma.Decimal("10.00"),
    },
  });
  const claimA = await makeEraClaim("a", importA.id, f.practiceA, f.patientA.id, f.claimA.id);
  const claimB = await makeEraClaim("b", importA.id, f.practiceA, f.patientB.id, f.claimB.id);
  const claimX = await makeEraClaim("x", importX.id, f.practiceB, f.patientX.id, f.claimX.id);

  const makeServiceLine = (
    label: string,
    eraClaimId: string,
    eraImportId: string,
    practiceId: string,
    patientId: string | null,
    chargeId: string | null,
    insuranceClaimLineId: string | null,
    chargeLineId: string | null,
  ) => tx.eraServiceLine.create({
    data: {
      id: `cf6e-era-line-${label}-${f.suffix}`,
      eraClaimId,
      eraImportId,
      practiceId,
      patientId,
      chargeId,
      insuranceClaimLineId,
      chargeLineId,
      procedureCode: "SYNTHETIC-TEST",
      lineChargeAmount: new Prisma.Decimal("100.00"),
      linePaymentAmount: new Prisma.Decimal("90.00"),
    },
  });
  const serviceLineA = await makeServiceLine(
    "a", claimA.id, importA.id, f.practiceA, f.patientA.id,
    f.chargeA.charge.id, f.claimLineA.id, f.chargeA.line.id,
  );
  const serviceLineB = await makeServiceLine(
    "b", claimB.id, importA.id, f.practiceA, f.patientB.id,
    f.chargeB.charge.id, f.claimLineB.id, f.chargeB.line.id,
  );
  const serviceLineX = await makeServiceLine(
    "x", claimX.id, importX.id, f.practiceB, f.patientX.id,
    f.chargeX.charge.id, f.claimLineX.id, f.chargeX.line.id,
  );

  return { importA, importX, claimA, claimB, claimX, serviceLineA, serviceLineB, serviceLineX };
}

integrationDescribe("PostgreSQL insurance claim tenant constraints", () => {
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

  it("accepts valid same-practice claim and claim-line links with optional line details null", async () => {
    await rollbackFixture(async (tx) => {
      const f = await fixture(tx);
      expect(f.claimLineA.units).toBeNull();
      expect(f.claimLineA.serviceDateFrom).toBeNull();
      expect(f.claimLineA.practiceId).toBe(f.practiceA);
      expect(f.claimLineA.patientId).toBe(f.patientA.id);
      expect(f.claimLineA.chargeId).toBe(f.chargeA.charge.id);
    });
  });

  it("rejects a claim linked to a Patient from another practice", async () => {
    await rollbackFixture(async (tx) => {
      const f = await fixture(tx);
      await expectForeignKeyRejection(() => tx.insuranceClaim.create({
        data: {
          id: `cf6d-cross-patient-claim-${f.suffix}`,
          practiceId: f.practiceA,
          patientId: f.patientX.id,
          payerId: f.payerA.id,
          patientControlNumber: `CF6D-CROSS-${f.suffix}`,
          totalBilled: new Prisma.Decimal("1.00"),
        },
      }));
    });
  });

  it("rejects a claim linked to a Payer from another practice", async () => {
    await rollbackFixture(async (tx) => {
      const f = await fixture(tx);
      await expectForeignKeyRejection(() => tx.insuranceClaim.create({
        data: {
          id: `cf6d-cross-payer-claim-${f.suffix}`,
          practiceId: f.practiceA,
          patientId: f.patientA.id,
          payerId: f.payerX.id,
          patientControlNumber: `CF6D-PAYER-CROSS-${f.suffix}`,
          totalBilled: new Prisma.Decimal("1.00"),
        },
      }));
    });
  });

  it("rejects a claim line whose Charge belongs to another practice", async () => {
    await rollbackFixture(async (tx) => {
      const f = await fixture(tx);
      await expectForeignKeyRejection(() => tx.insuranceClaimLine.create({
        data: {
          id: `cf6d-cross-practice-line-${f.suffix}`,
          claimId: f.claimA.id,
          chargeId: f.chargeX.charge.id,
          chargeLineId: f.chargeX.line.id,
          practiceId: f.practiceA,
          patientId: f.patientA.id,
          submittedAmount: new Prisma.Decimal("1.00"),
        },
      }));
    });
  });

  it("rejects a claim line whose Charge belongs to another patient in the same practice", async () => {
    await rollbackFixture(async (tx) => {
      const f = await fixture(tx);
      await expectForeignKeyRejection(() => tx.insuranceClaimLine.create({
        data: {
          id: `cf6d-cross-patient-line-${f.suffix}`,
          claimId: f.claimA.id,
          chargeId: f.chargeB.charge.id,
          chargeLineId: f.chargeB.line.id,
          practiceId: f.practiceA,
          patientId: f.patientA.id,
          submittedAmount: new Prisma.Decimal("1.00"),
        },
      }));
    });
  });

  it("rejects a claim line that disagrees with its claim patient", async () => {
    await rollbackFixture(async (tx) => {
      const f = await fixture(tx);
      await expectForeignKeyRejection(() => tx.insuranceClaimLine.create({
        data: {
          id: `cf6d-line-claim-patient-mismatch-${f.suffix}`,
          claimId: f.claimA.id,
          chargeId: f.chargeB.charge.id,
          chargeLineId: f.chargeB.line.id,
          practiceId: f.practiceA,
          patientId: f.patientB.id,
          submittedAmount: new Prisma.Decimal("1.00"),
        },
      }));
    });
  });

  it("rejects a ChargeLine paired with a different Charge", async () => {
    await rollbackFixture(async (tx) => {
      const f = await fixture(tx);
      await expectForeignKeyRejection(() => tx.insuranceClaimLine.create({
        data: {
          id: `cf6d-line-charge-line-mismatch-${f.suffix}`,
          claimId: f.claimA.id,
          chargeId: f.chargeA.charge.id,
          chargeLineId: f.chargeB.line.id,
          practiceId: f.practiceA,
          patientId: f.patientA.id,
          submittedAmount: new Prisma.Decimal("1.00"),
        },
      }));
    });
  });

  it("retains RESTRICT deletion for required claim and payer parents", async () => {
    await rollbackFixture(async (tx) => {
      const f = await fixture(tx);
      await expectForeignKeyRejection(() => tx.insuranceClaim.delete({ where: { id: f.claimA.id } }));
    });
    await rollbackFixture(async (tx) => {
      const f = await fixture(tx);
      await expectForeignKeyRejection(() => tx.insurancePayer.delete({ where: { id: f.payerA.id } }));
    });
  });

  it("retains RESTRICT deletion for required claim-line, Charge, and ChargeLine parents", async () => {
    await rollbackFixture(async (tx) => {
      const f = await fixture(tx);
      await expectForeignKeyRejection(() => tx.chargeLine.delete({ where: { id: f.chargeA.line.id } }));
    });
    await rollbackFixture(async (tx) => {
      const f = await fixture(tx);
      await expectForeignKeyRejection(() => tx.charge.delete({ where: { id: f.chargeA.charge.id } }));
    });
  });

  it("accepts a valid ERA import, matched claim and line, adjustment, exception, and posting chain", async () => {
    await rollbackFixture(async (tx) => {
      const f = await fixture(tx);
      const era = await eraFixture(tx, f);
      const adjustment = await tx.eraAdjustment.create({
        data: {
          eraClaimId: era.claimA.id,
          practiceId: f.practiceA,
          eraServiceLineId: era.serviceLineA.id,
          adjustmentSequence: 1,
          groupCode: "PR",
          reasonCode: "1",
          amount: new Prisma.Decimal("10.00"),
        },
      });
      const exception = await tx.eraException.create({
        data: {
          practiceId: f.practiceA,
          eraImportId: era.importA.id,
          eraClaimId: era.claimA.id,
          eraServiceLineId: era.serviceLineA.id,
          category: "TEST",
          message: "Synthetic ERA tenant constraint fixture",
          resolvedById: f.userA.id,
        },
      });
      const batch = await tx.eraPostingBatch.create({
        data: {
          practiceId: f.practiceA,
          eraImportId: era.importA.id,
          preparedById: f.userA.id,
        },
      });
      const postingClaim = await tx.eraPostingClaim.create({
        data: {
          batchId: batch.id,
          eraImportId: era.importA.id,
          practiceId: f.practiceA,
          eraClaimId: era.claimA.id,
          insuranceClaimId: f.claimA.id,
          patientId: f.patientA.id,
          currency: "USD",
        },
      });
      const postingItem = await tx.eraPostingItem.create({
        data: {
          postingClaimId: postingClaim.id,
          practiceId: f.practiceA,
          patientId: f.patientA.id,
          chargeId: f.chargeA.charge.id,
          currency: "USD",
        },
      });
      await tx.eraServiceLine.update({
        where: { id: era.serviceLineA.id },
        data: { postingItemId: postingItem.id },
      });
      expect(adjustment.practiceId).toBe(f.practiceA);
      expect(exception.eraImportId).toBe(era.importA.id);
      expect(postingItem.practiceId).toBe(f.practiceA);
    });
  });

  it("rejects ERA imports with a payer or importer from another practice", async () => {
    await rollbackFixture(async (tx) => {
      const f = await fixture(tx);
      await expectForeignKeyRejection(() => tx.eraImport.create({
        data: {
          practiceId: f.practiceA,
          payerId: f.payerX.id,
          importedById: f.userA.id,
          fileName: "synthetic-cross-payer.835",
          fileHash: `cf6e-cross-payer-${f.suffix}`,
          rawContent: "SYNTHETIC",
        },
      }));
    });
    await rollbackFixture(async (tx) => {
      const f = await fixture(tx);
      await expectForeignKeyRejection(() => tx.eraImport.create({
        data: {
          practiceId: f.practiceA,
          payerId: f.payerA.id,
          importedById: f.userB.id,
          fileName: "synthetic-cross-user.835",
          fileHash: `cf6e-cross-user-${f.suffix}`,
          rawContent: "SYNTHETIC",
        },
      }));
    });
  });

  it("rejects ERA claims whose import, patient, or internal claim crosses ownership", async () => {
    await rollbackFixture(async (tx) => {
      const f = await fixture(tx);
      const era = await eraFixture(tx, f);
      await expectForeignKeyRejection(() => tx.eraClaim.create({
        data: {
          eraImportId: era.importA.id,
          practiceId: f.practiceA,
          patientId: f.patientX.id,
          patientControlNumber: `CF6E-CROSS-PATIENT-${f.suffix}`,
          claimStatusCode: "1",
          totalChargeAmount: new Prisma.Decimal("1.00"),
          paymentAmount: new Prisma.Decimal("1.00"),
        },
      }));
    });
    await rollbackFixture(async (tx) => {
      const f = await fixture(tx);
      const era = await eraFixture(tx, f);
      await expectForeignKeyRejection(() => tx.eraClaim.create({
        data: {
          eraImportId: era.importA.id,
          practiceId: f.practiceA,
          patientId: f.patientB.id,
          insuranceClaimId: f.claimA.id,
          patientControlNumber: `CF6E-CLAIM-PATIENT-${f.suffix}`,
          claimStatusCode: "1",
          totalChargeAmount: new Prisma.Decimal("1.00"),
          paymentAmount: new Prisma.Decimal("1.00"),
        },
      }));
    });
  });

  it("rejects service-line and adjustment links that disagree with the ERA claim", async () => {
    await rollbackFixture(async (tx) => {
      const f = await fixture(tx);
      const era = await eraFixture(tx, f);
      await expectForeignKeyRejection(() => tx.eraServiceLine.create({
        data: {
          eraClaimId: era.claimA.id,
          eraImportId: era.importA.id,
          practiceId: f.practiceA,
          patientId: f.patientX.id,
          chargeId: f.chargeX.charge.id,
          insuranceClaimLineId: f.claimLineX.id,
          chargeLineId: f.chargeX.line.id,
          lineChargeAmount: new Prisma.Decimal("1.00"),
          linePaymentAmount: new Prisma.Decimal("1.00"),
        },
      }));
    });
    await rollbackFixture(async (tx) => {
      const f = await fixture(tx);
      const era = await eraFixture(tx, f);
      await expectForeignKeyRejection(() => tx.eraAdjustment.create({
        data: {
          eraClaimId: era.claimA.id,
          practiceId: f.practiceA,
          eraServiceLineId: era.serviceLineB.id,
          adjustmentSequence: 1,
          groupCode: "CO",
          reasonCode: "45",
          amount: new Prisma.Decimal("1.00"),
        },
      }));
    });
  });

  it("scopes ERA exceptions and resolvers to the same import, claim, service line, and practice", async () => {
    await rollbackFixture(async (tx) => {
      const f = await fixture(tx);
      const era = await eraFixture(tx, f);
      await expectForeignKeyRejection(() => tx.eraException.create({
        data: {
          practiceId: f.practiceA,
          eraImportId: era.importA.id,
          eraClaimId: era.claimA.id,
          eraServiceLineId: era.serviceLineB.id,
          category: "TEST",
          message: "Synthetic mismatched ERA service line",
        },
      }));
    });
    await rollbackFixture(async (tx) => {
      const f = await fixture(tx);
      const era = await eraFixture(tx, f);
      await expectForeignKeyRejection(() => tx.eraException.create({
        data: {
          practiceId: f.practiceA,
          eraImportId: era.importA.id,
          category: "TEST",
          message: "Synthetic cross-practice resolver",
          resolvedById: f.userB.id,
        },
      }));
    });
  });

  it("scopes posting batches, reversals, claims, and items to their ERA owners", async () => {
    await rollbackFixture(async (tx) => {
      const f = await fixture(tx);
      const era = await eraFixture(tx, f);
      await expectForeignKeyRejection(() => tx.eraPostingBatch.create({
        data: {
          practiceId: f.practiceA,
          eraImportId: era.importA.id,
          preparedById: f.userB.id,
        },
      }));
    });
    await rollbackFixture(async (tx) => {
      const f = await fixture(tx);
      const era = await eraFixture(tx, f);
      const batch = await tx.eraPostingBatch.create({
        data: { practiceId: f.practiceA, eraImportId: era.importA.id, preparedById: f.userA.id },
      });
      await expectForeignKeyRejection(() => tx.eraPostingReversal.create({
        data: { batchId: batch.id, practiceId: f.practiceB, reversedById: f.userB.id, note: "Synthetic" },
      }));
    });
    await rollbackFixture(async (tx) => {
      const f = await fixture(tx);
      const era = await eraFixture(tx, f);
      const batch = await tx.eraPostingBatch.create({
        data: { practiceId: f.practiceA, eraImportId: era.importA.id, preparedById: f.userA.id },
      });
      await expectForeignKeyRejection(() => tx.eraPostingClaim.create({
        data: {
          batchId: batch.id,
          eraImportId: era.importA.id,
          practiceId: f.practiceA,
          eraClaimId: era.claimX.id,
          patientId: f.patientX.id,
          currency: "USD",
        },
      }));
    });
    await rollbackFixture(async (tx) => {
      const f = await fixture(tx);
      const era = await eraFixture(tx, f);
      const batch = await tx.eraPostingBatch.create({
        data: { practiceId: f.practiceA, eraImportId: era.importA.id, preparedById: f.userA.id },
      });
      const postingClaim = await tx.eraPostingClaim.create({
        data: {
          batchId: batch.id,
          eraImportId: era.importA.id,
          practiceId: f.practiceA,
          eraClaimId: era.claimA.id,
          insuranceClaimId: f.claimA.id,
          patientId: f.patientA.id,
          currency: "USD",
        },
      });
      await expectForeignKeyRejection(() => tx.eraPostingItem.create({
        data: {
          postingClaimId: postingClaim.id,
          practiceId: f.practiceA,
          patientId: f.patientA.id,
          chargeId: f.chargeB.charge.id,
          currency: "USD",
        },
      }));
    });
  });
});
