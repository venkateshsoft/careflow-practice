import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Prisma, PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const enabled = process.env.CAREFLOW_RUN_PG_INTEGRATION === "1";
const integrationDescribe = enabled ? describe : describe.skip;
const expectedHost = "ep-winter-star-bih7m6jz-pooler.c-5.ap-southeast-1.aws.neon.tech";
const rollbackSignal = new Error("ROLLBACK_SYNTHETIC_INTEGRATION_FIXTURE");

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
  expectedCode: "P2002" | "P2003",
): Promise<void> {
  let caught: unknown;
  try {
    await operation();
  } catch (error) {
    caught = error;
  }

  expect(caught).toBeInstanceOf(Prisma.PrismaClientKnownRequestError);
  expect((caught as Prisma.PrismaClientKnownRequestError).code).toBe(expectedCode);
}

async function expectRestrictedDelete(operation: () => Promise<unknown>): Promise<void> {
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
  const practiceId = `cf6a-practice-${suffix}`;
  const otherPracticeId = `cf6a-other-practice-${suffix}`;

  await tx.practice.create({ data: { id: practiceId, name: "Synthetic CF-006-02 Practice", timezone: "UTC" } });
  await tx.practice.create({ data: { id: otherPracticeId, name: "Synthetic CF-006-02 Other Practice", timezone: "UTC" } });

  const patient = async (id: string, practice: string, suffixPart: string) => tx.patient.create({
    data: {
      id,
      mrn: `CF6A-${suffix}-${suffixPart}`,
      firstName: "Synthetic",
      lastName: "TenantTest",
      dateOfBirth: new Date("1990-01-01T00:00:00.000Z"),
      phone: "5550000000",
      practiceId: practice,
    },
  });
  const provider = async (id: string, practice: string) => tx.provider.create({
    data: {
      id,
      displayName: "Synthetic Test Provider",
      specialty: "Test",
      credential: "TEST",
      practiceId: practice,
    },
  });

  const patientA = await patient(`cf6a-patient-a-${suffix}`, practiceId, "A");
  const patientB = await patient(`cf6a-patient-b-${suffix}`, practiceId, "B");
  const otherPatient = await patient(`cf6a-patient-x-${suffix}`, otherPracticeId, "X");
  const providerA = await provider(`cf6a-provider-a-${suffix}`, practiceId);
  const providerB = await provider(`cf6a-provider-b-${suffix}`, practiceId);
  const otherProvider = await provider(`cf6a-provider-x-${suffix}`, otherPracticeId);

  const appointment = await tx.appointment.create({
    data: {
      id: `cf6a-appointment-${suffix}`,
      startsAt: new Date("2026-12-02T12:00:00.000Z"),
      visitType: "Synthetic tenant test",
      patientId: patientA.id,
      providerId: providerA.id,
      practiceId,
    },
  });

  return {
    suffix,
    practiceId,
    otherPracticeId,
    patientA,
    patientB,
    otherPatient,
    providerA,
    providerB,
    otherProvider,
    appointment,
  };
}

function encounterData(
  values: {
    id: string;
    appointmentId: string;
    patientId: string;
    providerId: string;
    practiceId: string;
    authorId?: string | null;
  },
) {
  return {
    ...values,
    status: "DRAFT" as const,
  };
}

integrationDescribe("PostgreSQL clinical/scheduling tenant constraints", () => {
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

  it("accepts valid same-practice links and a null optional encounter author", async () => {
    await rollbackFixture(async (tx) => {
      const f = await fixture(tx);
      const encounter = await tx.clinicalEncounter.create({
        data: encounterData({
          id: `cf6a-encounter-${f.suffix}`,
          appointmentId: f.appointment.id,
          patientId: f.patientA.id,
          providerId: f.providerA.id,
          practiceId: f.practiceId,
          authorId: null,
        }),
      });
      expect(encounter.appointmentId).toBe(f.appointment.id);
      expect(encounter.authorId).toBeNull();
    });
  });

  it.each([
    ["cross-practice patient", "patient"],
    ["cross-practice provider", "provider"],
  ])("rejects an appointment with a %s", async (_label, invalidLink) => {
    await rollbackFixture(async (tx) => {
      const f = await fixture(tx);
      const data = {
        startsAt: new Date("2026-12-02T13:00:00.000Z"),
        visitType: "Synthetic tenant test",
        patientId: invalidLink === "patient" ? f.otherPatient.id : f.patientA.id,
        providerId: invalidLink === "provider" ? f.otherProvider.id : f.providerA.id,
        practiceId: f.practiceId,
      };
      await expectDatabaseCode(() => tx.appointment.create({ data }), "P2003");
    });
  });

  it("rejects an encounter whose appointment belongs to another practice", async () => {
    await rollbackFixture(async (tx) => {
      const f = await fixture(tx);
      await expectDatabaseCode(() => tx.clinicalEncounter.create({
        data: encounterData({
          id: `cf6a-encounter-${f.suffix}`,
          appointmentId: f.appointment.id,
          patientId: f.otherPatient.id,
          providerId: f.otherProvider.id,
          practiceId: f.otherPracticeId,
        }),
      }), "P2003");
    });
  });

  it.each([
    ["another patient in the same practice", "patient"],
    ["another provider in the same practice", "provider"],
    ["a patient from another practice", "cross-practice-patient"],
    ["a provider from another practice", "cross-practice-provider"],
  ])("rejects an encounter linked to %s", async (_label, invalidLink) => {
    await rollbackFixture(async (tx) => {
      const f = await fixture(tx);
      const patientId = invalidLink === "patient"
        ? f.patientB.id
        : invalidLink === "cross-practice-patient"
          ? f.otherPatient.id
          : f.patientA.id;
      const providerId = invalidLink === "provider"
        ? f.providerB.id
        : invalidLink === "cross-practice-provider"
          ? f.otherProvider.id
          : f.providerA.id;

      await expectDatabaseCode(() => tx.clinicalEncounter.create({
        data: encounterData({
          id: `cf6a-invalid-encounter-${f.suffix}`,
          appointmentId: f.appointment.id,
          patientId,
          providerId,
          practiceId: f.practiceId,
        }),
      }), "P2003");
    });
  });

  it("retains the one-encounter-per-appointment unique constraint", async () => {
    await rollbackFixture(async (tx) => {
      const f = await fixture(tx);
      await tx.clinicalEncounter.create({
        data: encounterData({
          id: `cf6a-encounter-first-${f.suffix}`,
          appointmentId: f.appointment.id,
          patientId: f.patientA.id,
          providerId: f.providerA.id,
          practiceId: f.practiceId,
        }),
      });
      await expectDatabaseCode(() => tx.clinicalEncounter.create({
        data: encounterData({
          id: `cf6a-encounter-second-${f.suffix}`,
          appointmentId: f.appointment.id,
          patientId: f.patientA.id,
          providerId: f.providerA.id,
          practiceId: f.practiceId,
        }),
      }), "P2002");
    });
  });

  it.each(["patient", "provider", "appointment"] as const)(
    "retains RESTRICT deletion behavior for a linked %s",
    async (parent) => {
      await rollbackFixture(async (tx) => {
        const f = await fixture(tx);
        if (parent === "patient") {
          await expectRestrictedDelete(() => tx.patient.delete({ where: { id: f.patientA.id } }));
        } else if (parent === "provider") {
          await expectRestrictedDelete(() => tx.provider.delete({ where: { id: f.providerA.id } }));
        } else {
          await tx.clinicalEncounter.create({
            data: encounterData({
              id: `cf6a-encounter-${f.suffix}`,
              appointmentId: f.appointment.id,
              patientId: f.patientA.id,
              providerId: f.providerA.id,
              practiceId: f.practiceId,
            }),
          });
          await expectRestrictedDelete(() => tx.appointment.delete({ where: { id: f.appointment.id } }));
        }
      });
    },
  );

  it("preserves authorId SET NULL deletion behavior", async () => {
    await rollbackFixture(async (tx) => {
      const f = await fixture(tx);
      const author = await tx.user.create({
        data: {
          id: `cf6a-author-${f.suffix}`,
          email: `cf6a-${f.suffix}@example.invalid`,
          displayName: "Synthetic Test Author",
          role: "ADMIN",
          practiceId: f.practiceId,
        },
      });
      const encounter = await tx.clinicalEncounter.create({
        data: encounterData({
          id: `cf6a-encounter-${f.suffix}`,
          appointmentId: f.appointment.id,
          patientId: f.patientA.id,
          providerId: f.providerA.id,
          practiceId: f.practiceId,
          authorId: author.id,
        }),
      });

      await tx.user.delete({ where: { id: author.id } });
      const afterDelete = await tx.clinicalEncounter.findUniqueOrThrow({
        where: { id: encounter.id },
        select: { authorId: true },
      });
      expect(afterDelete.authorId).toBeNull();
    });
  });
});
