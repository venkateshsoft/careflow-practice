import { AdjustmentType, Prisma } from "@prisma/client";
import { describe, expect, it } from "vitest";
import { calculateChargeBalance } from "./charge-balance";

const decimal = (value: string) => new Prisma.Decimal(value);

describe("calculateChargeBalance", () => {
  it.each([
    {
      name: "unpaid charge",
      adjustments: [],
      allocations: [],
      expected: "100.00",
    },
    {
      name: "partially paid charge",
      adjustments: [],
      allocations: [{ amount: decimal("40.00") }],
      expected: "60.00",
    },
    {
      name: "fully paid charge",
      adjustments: [],
      allocations: [{ amount: decimal("100.00") }],
      expected: "0.00",
    },
    {
      name: "existing debit and credit adjustments",
      adjustments: [
        { type: AdjustmentType.DEBIT, amount: decimal("20.00") },
        { type: AdjustmentType.CREDIT, amount: decimal("10.00") },
      ],
      allocations: [{ amount: decimal("40.00") }],
      expected: "70.00",
    },
    {
      name: "negative reversal allocation cancels its original allocation",
      adjustments: [],
      allocations: [
        { amount: decimal("80.00") },
        { amount: decimal("-80.00") },
      ],
      expected: "100.00",
    },
    {
      name: "opposite-type reversal adjustment cancels its original",
      adjustments: [
        { type: AdjustmentType.CREDIT, amount: decimal("10.00") },
        { type: AdjustmentType.DEBIT, amount: decimal("10.00") },
      ],
      allocations: [],
      expected: "100.00",
    },
  ])("calculates $name", ({ adjustments, allocations, expected }) => {
    expect(
      calculateChargeBalance(decimal("100.00"), adjustments, allocations).toFixed(2),
    ).toBe(expected);
  });

  it("preserves a negative balance instead of clamping it", () => {
    expect(
      calculateChargeBalance(
        decimal("100.00"),
        [],
        [{ amount: decimal("120.00") }],
      ).toFixed(2),
    ).toBe("-20.00");
  });
});
