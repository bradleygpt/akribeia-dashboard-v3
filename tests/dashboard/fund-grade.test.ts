import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  loadResearchUniverse,
  type IndexGrade,
  type ResearchRow,
} from "../../apps/dashboard/app/research-data.js";
import { analyzePortfolio } from "../../apps/dashboard/app/portfolio/portfolio-contract.js";
import { FundGradeSection } from "../../apps/dashboard/app/etfs/[ticker]/fund-grade-section.js";

const grade: IndexGrade = {
  index: "Nasdaq-100",
  label: "Grade of the Nasdaq-100, the index TQQQ tracks at 3x daily — not a grade of the fund",
  composite: 8.12,
  grade: "B+",
  pillars: {
    Valuation: 6.1,
    Growth: 9.2,
    Profitability: 10.4,
    Momentum: 7.7,
    "EPS Revisions": 8.1,
  },
  grades: {
    Valuation: "C+",
    Growth: "B+",
    Profitability: "A-",
    Momentum: "B-",
    "EPS Revisions": "B",
  },
  leverage: 3,
  dailyReset: true,
  realizedVol1y: 0.718,
  weighting: "index",
  nConstituents: 100,
  nRated: 93,
  coverage: 0.951,
  notInUniverse: 0.013,
  notRated: 0.036,
  source: "https://accounts.profunds.com/etfdata/ByFund/TQQQ-psdlyhld.csv",
  issuer: "ProShares",
  asOf: "2026-12-18",
  stale: false,
  model: "equal",
};

function fundRow(ticker: string, extra: Partial<ResearchRow>): ResearchRow {
  const spy = loadResearchUniverse().rows.find((row) => row.ticker === "SPY");
  expect(spy).toBeDefined();
  return { ...spy!, ticker, name: `${ticker} fund`, ...extra };
}

describe("fund grades (2026-12-21)", () => {
  it("labels an index grade as the index's, with the fund's leverage and volatility", () => {
    const html = renderToStaticMarkup(
      createElement(FundGradeSection, { fund: fundRow("TQQQ", { indexGrade: grade }) }),
    );
    expect(html).toContain("GRADE OF THE UNDERLYING INDEX / NOT OF THE FUND");
    expect(html).toContain("not a grade of TQQQ");
    expect(html).toContain("3x daily leverage");
    expect(html).toContain("72%");
    expect(html).toContain("B+");
    expect(html).toContain("ProShares TQQQ daily holdings");
  });

  it("says what a bitcoin fund holds and gives it no grade", () => {
    const html = renderToStaticMarkup(
      createElement(FundGradeSection, { fund: fundRow("IBIT", { fundKind: "Bitcoin fund" }) }),
    );
    expect(html).toContain("Bitcoin fund");
    expect(html).toContain("Not graded.");
    expect(html).not.toMatch(/\/ 12/);
  });

  it("renders nothing for a fund with neither", () => {
    expect(
      renderToStaticMarkup(createElement(FundGradeSection, { fund: fundRow("XYZ", {}) })),
    ).toBe("");
  });

  it("carries the index grade to the portfolio position without rating the fund", () => {
    const rows = [
      ...loadResearchUniverse().rows.filter((r) => r.ticker !== "TQQQ"),
      fundRow("TQQQ", { indexGrade: grade }),
    ];
    const analysis = analyzePortfolio([{ ticker: "TQQQ", shares: 1, cost_basis: null }], rows);
    const position = analysis.positions.find((p) => p.ticker === "TQQQ");
    expect(position?.indexGrade?.grade).toBe("B+");
    expect(position?.rating).toBe("Not applicable (ETF)");
    expect(position?.composite).toBeNull();
  });
});
