import { describe, expect, it } from "vitest";
// @ts-expect-error -- plain ESM script without type declarations
import { latestServedMonthEnd, prolepsisMonthVerdict } from "../../scripts/served-month-end.mjs";

// The one rule the Prolepsis page test and the data-freshness dead-man share: the last
// calendar month-end that ended at least 5 days before now, compared by month.
describe("latest served month-end", () => {
  it.each([
    ["2026-12-18T15:00:00Z", "2026-11", "2026-11-30"],
    ["2026-12-06T00:00:00Z", "2026-11", "2026-11-30"],
    ["2026-12-05T23:59:59Z", "2026-10", "2026-10-31"],
    ["2026-12-01T00:00:00Z", "2026-10", "2026-10-31"],
    ["2026-11-30T23:59:59Z", "2026-10", "2026-10-31"],
    ["2027-01-03T12:00:00Z", "2026-11", "2026-11-30"],
    ["2027-01-06T00:00:00Z", "2026-12", "2026-12-31"],
    ["2028-03-06T00:00:00Z", "2028-02", "2028-02-29"],
    ["2027-03-05T00:00:00Z", "2027-01", "2027-01-31"],
  ])("at %s it is %s (%s)", (now, month, monthEnd) => {
    expect(latestServedMonthEnd(new Date(now))).toEqual({ month, monthEnd });
  });

  it("refuses an invalid date rather than guessing", () => {
    expect(() => latestServedMonthEnd(new Date("not a date"))).toThrow();
  });
});

describe("Prolepsis month verdict", () => {
  const december18 = new Date("2026-12-18T15:00:00Z");

  it("passes any date in the required month or later", () => {
    for (const date of ["2026-11-30", "2026-11-28", "2026-11-01", "2026-12-17"]) {
      expect(prolepsisMonthVerdict(date, december18).stale, date).toBe(false);
    }
  });

  it("fails an older month, however close to the boundary", () => {
    for (const date of ["2026-10-31", "2026-07-31", "2025-11-30"]) {
      expect(prolepsisMonthVerdict(date, december18).stale, date).toBe(true);
    }
  });

  it("fails a missing or malformed date", () => {
    for (const date of [undefined, null, "", "2026-11", "11/30/2026", 20261130]) {
      expect(prolepsisMonthVerdict(date, december18).stale, String(date)).toBe(true);
    }
  });

  it("on Dec 1-5 still accepts October", () => {
    expect(prolepsisMonthVerdict("2026-10-31", new Date("2026-12-03T12:00:00Z"))).toEqual({
      stale: false,
      required: { month: "2026-10", monthEnd: "2026-10-31" },
    });
  });
});
