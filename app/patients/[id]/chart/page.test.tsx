import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  currentUser: vi.fn(),
  patientFindFirst: vi.fn(),
  appointmentFindMany: vi.fn(),
  encounterFindMany: vi.fn(),
  notFound: vi.fn(() => { throw new Error("NEXT_NOT_FOUND"); }),
  redirect: vi.fn((path: string) => { throw new Error(`NEXT_REDIRECT:${path}`); }),
}));

vi.mock("@/lib/auth", () => ({ currentUser: mocks.currentUser }));
vi.mock("@/lib/db", () => ({
  db: {
    patient: { findFirst: mocks.patientFindFirst },
    appointment: { findMany: mocks.appointmentFindMany },
    clinicalEncounter: { findMany: mocks.encounterFindMany },
  },
}));
vi.mock("next/navigation", () => ({ notFound: mocks.notFound, redirect: mocks.redirect }));
vi.mock("next/link", () => ({ default: ({ children }: { children: React.ReactNode }) => children }));
vi.mock("@/components/AppShell", () => ({ default: ({ children }: { children: React.ReactNode }) => children }));

import PatientChartPage from "./page";

const patient = {
  id: "patient-1",
  practiceId: "practice-1",
  firstName: "Alex",
  lastName: "Sample",
  mrn: "CF-TEST",
  dateOfBirth: new Date("1990-01-01T00:00:00Z"),
  phone: "555-0100",
  status: "ACTIVE",
};

async function renderChart(providerId: string, assignedProviderId: string) {
  mocks.currentUser.mockResolvedValue({
    id: `user-${providerId}`,
    active: true,
    role: "PROVIDER",
    practiceId: "practice-1",
    providerId,
    displayName: "Name is not authorization",
    practice: { timezone: "America/New_York" },
  });
  mocks.patientFindFirst.mockImplementation(async ({ where }) => {
    const ids = where.AND?.[0]?.OR?.flatMap((condition: Record<string, unknown>) =>
      Object.values(condition).flatMap((relation: unknown) =>
        (relation as { some?: { providerId?: string } }).some?.providerId ?? [],
      ),
    );
    return ids?.includes(assignedProviderId) ? patient : null;
  });
  mocks.appointmentFindMany.mockResolvedValue([]);
  mocks.encounterFindMany.mockResolvedValue([]);
  return PatientChartPage({ params: Promise.resolve({ id: patient.id }) });
}

describe("server-side physician patient-chart access", () => {
  beforeEach(() => vi.clearAllMocks());

  it.each([
    ["Morgan", "demo-provider-profile"],
    ["Elena", "demo-provider-elena"],
  ])("allows %s to open an assigned patient chart", async (_name, providerId) => {
    await expect(renderChart(providerId, providerId)).resolves.toBeTruthy();
    expect(mocks.patientFindFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        id: patient.id,
        practiceId: "practice-1",
        AND: expect.any(Array),
      }),
    }));
  });

  it("denies Morgan access to a patient assigned only to Elena", async () => {
    await expect(renderChart("demo-provider-profile", "demo-provider-elena"))
      .rejects.toThrow("NEXT_NOT_FOUND");
    expect(mocks.appointmentFindMany).not.toHaveBeenCalled();
    expect(mocks.encounterFindMany).not.toHaveBeenCalled();
  });
});
