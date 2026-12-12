import { describe, expect, it } from "vitest";
import {
  physicianAppointmentScope,
  physicianChargeScope,
  physicianPatientScope,
  physicianPaymentScope,
} from "./physician-access";

describe("physician ID scopes", () => {
  it.each([
    ["Morgan", "demo-provider-profile"],
    ["Elena", "demo-provider-elena"],
  ])("limits %s to their own provider ID", (_name, providerId) => {
    const user = { role: "PROVIDER", practiceId: "practice-1", providerId };
    expect(physicianAppointmentScope(user)).toMatchObject({ providerId, practiceId: "practice-1" });
    expect(physicianChargeScope(user)).toMatchObject({ providerId, practiceId: "practice-1" });
    expect(physicianPaymentScope(user)).toMatchObject({
      allocations: { some: { charge: { providerId, practiceId: "practice-1" } } },
    });
    expect(physicianPatientScope(user)).toMatchObject({
      AND: [{ OR: expect.arrayContaining([
        { appointments: { some: { providerId, practiceId: "practice-1" } } },
        { encounters: { some: { providerId, practiceId: "practice-1" } } },
      ]) }],
    });
  });

  it("fails closed when a physician has no linked provider", () => {
    const user = { role: "PROVIDER", practiceId: "practice-1", providerId: null };
    expect(physicianPatientScope(user)).toEqual({ id: { in: [] } });
    expect(physicianAppointmentScope(user)).toEqual({ id: { in: [] } });
    expect(physicianChargeScope(user)).toEqual({ id: { in: [] } });
    expect(physicianPaymentScope(user)).toEqual({ id: { in: [] } });
  });

  it.each(["ADMIN", "RECEPTIONIST", "BILLING", "CLINICAL_STAFF"])(
    "preserves practice-wide scopes for %s",
    (role) => {
      const user = { role, practiceId: "practice-1", providerId: null };
      expect(physicianPatientScope(user)).toEqual({});
      expect(physicianAppointmentScope(user)).toEqual({});
      expect(physicianChargeScope(user)).toEqual({});
      expect(physicianPaymentScope(user)).toEqual({});
    },
  );
});
