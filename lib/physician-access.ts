import { Prisma } from "@prisma/client";

export type PhysicianScopedUser = {
  role: string;
  practiceId: string;
  providerId: string | null;
};

export function physicianPatientScope(
  user: PhysicianScopedUser,
): Prisma.PatientWhereInput {
  if (user.role !== "PROVIDER") return {};
  if (!user.providerId) return { id: { in: [] } };

  return {
    AND: [
      {
        OR: [
          { appointments: { some: { practiceId: user.practiceId, providerId: user.providerId } } },
          { encounters: { some: { practiceId: user.practiceId, providerId: user.providerId } } },
        ],
      },
    ],
  };
}

export function physicianAppointmentScope(
  user: PhysicianScopedUser,
): Prisma.AppointmentWhereInput {
  if (user.role !== "PROVIDER") return {};
  return user.providerId
    ? { providerId: user.providerId, practiceId: user.practiceId }
    : { id: { in: [] } };
}

export function physicianChargeScope(
  user: PhysicianScopedUser,
): Prisma.ChargeWhereInput {
  if (user.role !== "PROVIDER") return {};
  return user.providerId
    ? { providerId: user.providerId, practiceId: user.practiceId }
    : { id: { in: [] } };
}

export function physicianPaymentScope(
  user: PhysicianScopedUser,
): Prisma.PaymentWhereInput {
  if (user.role !== "PROVIDER") return {};
  return user.providerId
    ? {
        allocations: {
          some: { charge: { practiceId: user.practiceId, providerId: user.providerId } },
        },
      }
    : { id: { in: [] } };
}
