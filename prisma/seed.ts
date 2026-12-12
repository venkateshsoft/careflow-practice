import { PrismaClient, Role, AppointmentStatus } from "@prisma/client";

const DEMO_PRACTICE_ID = "demo-practice";
const DEMO_PRACTICE_NAME = "Harborview Family Medicine";
const DEMO_PRACTICE_TIMEZONE = "America/New_York";
const SEED_OPT_IN = "CAREFLOW_ALLOW_SYNTHETIC_SEED";

// Endpoint allowlist for Neon project careflow-practice-dev (super-resonance-28879152), branch careflow-auth-test-temp (br-square-scene-bioxlibc).
const APPROVED_TEST_TARGET = {
  projectName: "careflow-practice-dev",
  projectId: "super-resonance-28879152",
  branchName: "careflow-auth-test-temp",
  branchId: "br-square-scene-bioxlibc",
  endpointHost: "ep-winter-star-bih7m6jz-pooler.c-5.ap-southeast-1.aws.neon.tech",
  database: "neondb",
  sslmode: "require",
} as const;

const DEMO_USERS = [
  {
    id: "demo-admin",
    email: "admin@careflow.demo",
    displayName: "Jordan Lee",
    role: Role.ADMIN,
    providerId: null,
  },
  {
    id: "demo-provider",
    email: "provider@careflow.demo",
    displayName: "Dr. Morgan Reyes",
    role: Role.PROVIDER,
    providerId: "demo-provider-profile",
  },
  {
    id: "demo-provider-elena-user",
    email: "elena.provider@careflow.demo",
    displayName: "Dr. Elena Carter",
    role: Role.PROVIDER,
    providerId: "demo-provider-elena",
  },
  {
    id: "demo-frontdesk",
    email: "frontdesk@careflow.demo",
    displayName: "Avery Chen",
    role: Role.RECEPTIONIST,
    providerId: null,
  },
  {
    id: "demo-billing",
    email: "billing@careflow.demo",
    displayName: "Taylor Morgan",
    role: Role.BILLING,
    providerId: null,
  },
] as const;

const DEMO_PROVIDERS = [
  {
    id: "demo-provider-profile",
    displayName: "Dr. Morgan Reyes",
    specialty: "Family Medicine",
    credential: "MD",
  },
  {
    id: "demo-provider-elena",
    displayName: "Dr. Elena Carter",
    specialty: "Internal Medicine",
    credential: "MD",
  },
  {
    id: "demo-provider-james",
    displayName: "Dr. James Wilson",
    specialty: "Pediatrics",
    credential: "MD",
  },
] as const;

const SYNTHETIC_PATIENTS = [
  {
    mrn: "CF-10001",
    firstName: "Taylor",
    lastName: "Nguyen",
    dateOfBirth: "1988-04-12",
    phone: "(555) 010-0142",
  },
  {
    mrn: "CF-10002",
    firstName: "Riley",
    lastName: "Brooks",
    dateOfBirth: "1975-09-28",
    phone: "(555) 010-0188",
  },
  {
    mrn: "CF-10003",
    firstName: "Casey",
    lastName: "Patel",
    dateOfBirth: "1996-11-03",
    phone: "(555) 010-0127",
  },
] as const;

class SeedGuardError extends Error {}

function getTestDatabaseUrl(): string {
  if (process.env.NODE_ENV === "production") {
    throw new SeedGuardError("seeding is disabled when NODE_ENV is production");
  }

  if (process.env[SEED_OPT_IN] !== "1") {
    throw new SeedGuardError(`set ${SEED_OPT_IN}=1 to explicitly opt in`);
  }

  const value = process.env.TEST_DATABASE_URL?.trim();
  if (!value) {
    throw new SeedGuardError("TEST_DATABASE_URL is required; no fallback is permitted");
  }

  try {
    const parsed = new URL(value);
    if (
      !["postgres:", "postgresql:"].includes(parsed.protocol) ||
      parsed.hostname !== APPROVED_TEST_TARGET.endpointHost ||
      parsed.pathname !== "/" + APPROVED_TEST_TARGET.database ||
      parsed.searchParams.get("sslmode") !== APPROVED_TEST_TARGET.sslmode
    ) {
      throw new Error();
    }
  } catch {
    throw new SeedGuardError(
      "TEST_DATABASE_URL does not match the approved test target careflow-practice-dev/careflow-auth-test-temp",
    );
  }

  return value;
}

function day(offset: number, hour: number): Date {
  const date = new Date();
  date.setHours(0, 0, 0, 0);
  date.setDate(date.getDate() + offset);
  date.setHours(hour);
  return date;
}

/**
 * Fail closed before writes if fixed demo identifiers are already owned by
 * another practice. Existing same-practice business data is left unchanged.
 */
async function assertNoCrossPracticeIdentityCollisions(
  prisma: PrismaClient,
): Promise<void> {
  const practice = await prisma.practice.findUnique({
    where: { id: DEMO_PRACTICE_ID },
    select: { name: true, timezone: true },
  });

  if (
    practice &&
    (practice.name !== DEMO_PRACTICE_NAME ||
      practice.timezone !== DEMO_PRACTICE_TIMEZONE)
  ) {
    throw new SeedGuardError("demo practice ID is already used by different practice data");
  }

  const [existingUsers, existingProviders, existingPatients] =
    await Promise.all([
      prisma.user.findMany({
        where: {
          OR: [
            { id: { in: DEMO_USERS.map((user) => user.id) } },
            { email: { in: DEMO_USERS.map((user) => user.email) } },
          ],
        },
        select: { id: true, email: true, practiceId: true, providerId: true },
      }),
      prisma.provider.findMany({
        where: { id: { in: DEMO_PROVIDERS.map((provider) => provider.id) } },
        select: { practiceId: true },
      }),
      prisma.patient.findMany({
        where: { mrn: { in: SYNTHETIC_PATIENTS.map((patient) => patient.mrn) } },
        select: { practiceId: true },
      }),
    ]);

  for (const expected of DEMO_USERS) {
    const byId = existingUsers.find((user) => user.id === expected.id);
    const byEmail = existingUsers.find((user) => user.email === expected.email);
    if (
      (byId || byEmail) &&
      (!byId ||
        !byEmail ||
        byId.id !== expected.id ||
        byId.email !== expected.email ||
        byId.practiceId !== DEMO_PRACTICE_ID ||
        byId.providerId !== expected.providerId ||
        byEmail.practiceId !== DEMO_PRACTICE_ID)
    ) {
      throw new SeedGuardError(
        "a demo user ID or email conflicts with another identity or practice",
      );
    }
  }

  if (
    existingProviders.some(
      (provider) => provider.practiceId !== DEMO_PRACTICE_ID,
    ) ||
    existingPatients.some(
      (patient) => patient.practiceId !== DEMO_PRACTICE_ID,
    )
  ) {
    throw new SeedGuardError(
      "a demo provider ID or patient MRN belongs to another practice",
    );
  }
}

async function seed(prisma: PrismaClient): Promise<void> {
  await assertNoCrossPracticeIdentityCollisions(prisma);

  const practice = await prisma.practice.upsert({
    where: { id: DEMO_PRACTICE_ID },
    update: {},
    create: {
      id: DEMO_PRACTICE_ID,
      name: DEMO_PRACTICE_NAME,
      timezone: DEMO_PRACTICE_TIMEZONE,
    },
  });

  const provider = await prisma.provider.upsert({
    where: { id: DEMO_PROVIDERS[0].id },
    update: {},
    create: {
      ...DEMO_PROVIDERS[0],
      practiceId: practice.id,
    },
  });

  for (const demoProvider of DEMO_PROVIDERS.slice(1)) {
    await prisma.provider.upsert({
      where: { id: demoProvider.id },
      update: {},
      create: {
        ...demoProvider,
        practiceId: practice.id,
      },
    });
  }

  await prisma.user.createMany({
    data: DEMO_USERS.map((user) => ({
      ...user,
      practiceId: practice.id,
    })),
    skipDuplicates: true,
  });

  const patients = await Promise.all(
    SYNTHETIC_PATIENTS.map((patient) =>
      prisma.patient.upsert({
        where: { mrn: patient.mrn },
        update: {},
        create: {
          ...patient,
          dateOfBirth: new Date(patient.dateOfBirth),
          practiceId: practice.id,
        },
      }),
    ),
  );

  if ((await prisma.appointment.count({
    where: { practiceId: practice.id },
  })) === 0) {
    await prisma.appointment.createMany({
      data: patients.map((patient, index) => ({
        startsAt: day(0, 9 + index * 2),
        visitType: ["Annual wellness", "Follow-up", "New patient"][index],
        status: AppointmentStatus.SCHEDULED,
        patientId: patient.id,
        providerId: provider.id,
        practiceId: practice.id,
      })),
    });
  }

  console.log("Seeded synthetic CareFlow demo data.");
}

async function run(): Promise<void> {
  const testDatabaseUrl = getTestDatabaseUrl();
  const prisma = new PrismaClient({
    datasources: {
      db: { url: testDatabaseUrl },
    },
  });

  try {
    await seed(prisma);
  } finally {
    await prisma.$disconnect();
  }
}

run().catch((error: unknown) => {
  if (error instanceof SeedGuardError) {
    console.error(`Seed refused: ${error.message}.`);
  } else {
    console.error("Seed failed; connection details and database errors were suppressed.");
  }
  process.exitCode = 1;
});
