import { AdjustmentType, Prisma } from "@prisma/client";

export type BalanceAdjustment = {
  type: AdjustmentType;
  amount: Prisma.Decimal;
};

export type BalanceAllocation = {
  amount: Prisma.Decimal;
};

/**
 * Returns the signed remaining balance for a charge.
 * Debit adjustments increase the balance, credits decrease it, and posted
 * allocations decrease it by their signed amount. In particular, a negative
 * reversal allocation adds the reversed payment back to the balance.
 */
export function calculateChargeBalance(
  chargeAmount: Prisma.Decimal,
  adjustments: readonly BalanceAdjustment[],
  allocations: readonly BalanceAllocation[],
): Prisma.Decimal {
  let balance = new Prisma.Decimal(chargeAmount);

  for (const adjustment of adjustments) {
    balance = adjustment.type === AdjustmentType.CREDIT
      ? balance.minus(adjustment.amount)
      : balance.plus(adjustment.amount);
  }

  for (const allocation of allocations) {
    balance = balance.minus(allocation.amount);
  }

  return balance;
}
