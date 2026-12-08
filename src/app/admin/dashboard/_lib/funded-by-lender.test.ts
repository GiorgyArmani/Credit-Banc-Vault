import { describe, expect, it } from "vitest";
import { group_funded_by_lender, LENDER_NOT_RECORDED } from "./funded-by-lender";

describe("group_funded_by_lender", () => {
  it("totals deals and dollars per lender, biggest first, ignoring case and spacing", () => {
    const stats = group_funded_by_lender([
      { amount: 50_000, lender: "Credibly" },
      { amount: 100_000, lender: "Fundkite" },
      { amount: 25_000, lender: " credibly " },
      { amount: 25_000, lender: null },
    ]);
    expect(stats).toEqual([
      { lender: "Fundkite", deals: 1, amount: 100_000, share: 0.5 },
      { lender: "Credibly", deals: 2, amount: 75_000, share: 0.375 },
      { lender: LENDER_NOT_RECORDED, deals: 1, amount: 25_000, share: 0.125 },
    ]);
  });

  it("returns nothing for an empty period and never divides by zero", () => {
    expect(group_funded_by_lender([])).toEqual([]);
    expect(group_funded_by_lender([{ amount: 0, lender: "A" }])[0].share).toBe(0);
  });
});
