import { describe, expect, it } from "vitest";
import { realizedVol, runMonteCarlo } from "../../apps/dashboard/app/portfolio/monte-carlo.js";

// A year of closes whose daily simple returns alternate +r / -r: realized volatility is
// r * sqrt(252) (sample standard deviation of +/-r around a mean near 0), while the 1/3/6/12-month
// period returns stay small, so the period-return estimate alone would understate it.
function alternating(r: number, n = 253, start = 50): number[] {
  const closes = [start];
  for (let i = 1; i < n; i++) closes.push((closes[i - 1] ?? start) * (i % 2 ? 1 + r : 1 - r));
  return closes;
}

function fundVol(closes: number[] | null): number {
  const mc = runMonteCarlo(
    [{ ticker: "SOXL", weight: 1, marketCapB: 12, isEtf: true, closes }],
    1000,
    { sims: 200, horizonDays: 21, scenario: "Base", seed: 42 },
  );
  return mc?.holdingDetails[0]?.volPct ?? Number.NaN;
}

describe("Monte Carlo volatility (2026-12-21)", () => {
  it("measures realized volatility from a year of daily closes", () => {
    const rv = realizedVol(alternating(0.104));
    expect(rv).not.toBeNull();
    expect(rv ?? 0).toBeCloseTo(0.104 * Math.sqrt(252), 1);
    expect(realizedVol(alternating(0.05, 21))).toBeNull();
    expect(realizedVol(null)).toBeNull();
  });

  it("uses only the last year of a longer series", () => {
    const calmYear = alternating(0.001, 253, 100);
    const wildFirst = alternating(0.2, 150, 100);
    expect(realizedVol([...wildFirst, ...calmYear])).toBeCloseTo(realizedVol(calmYear) ?? 0, 10);
  });

  it("never sets a holding below its realized volatility (SOXL: 89.9% modelled, 164.9% realized)", () => {
    // 0.104 daily swings ≈ 165% a year, SOXL's realized one-year volatility on 2026-12-18
    expect(fundVol(alternating(0.104))).toBeGreaterThan(160);
  });

  it("caps volatility at 200%, not 100%", () => {
    expect(fundVol(alternating(0.104))).toBeGreaterThan(100);
    expect(fundVol(alternating(0.2))).toBe(200);
  });

  it("leaves the no-series fallback unchanged (the parity contract path)", () => {
    expect(fundVol(null)).toBe(30);
  });
});
