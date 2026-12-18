import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { forecastYears } from "../../apps/dashboard/app/macro/forecast-years";

// 2026-12-18: the macro forecast table hard-coded 2026, 2027 and 2028. V2's bake publishes the
// current year and the next two in consensus.years, so from the first bake of 2027 the table
// would have shown an empty 2026 column and never 2029. It now renders the published years.
const workbenchSource = readFileSync(
  join(import.meta.dirname, "..", "..", "apps", "dashboard", "app", "macro", "macro-workbench.tsx"),
  "utf8",
);

describe("macro forecast year columns", () => {
  it("follow the published consensus years, including after the year turns", () => {
    expect(forecastYears({ years: ["2026", "2027", "2028"] })).toEqual(["2026", "2027", "2028"]);
    expect(forecastYears({ years: ["2027", "2028", "2029"] })).toEqual(["2027", "2028", "2029"]);
  });

  it("ignore anything that is not a four-digit year and never infer one", () => {
    expect(forecastYears({ years: ["2028", "LR", 2029, "27", "2027", "2028"] })).toEqual([
      "2027",
      "2028",
    ]);
    expect(forecastYears({})).toEqual([]);
    expect(forecastYears(null)).toEqual([]);
  });

  it("are not hard-coded in the workbench", () => {
    expect(workbenchSource).toContain("forecastYears(consensus)");
    expect(workbenchSource).not.toMatch(/["'`]20\d\d["'`]|\by20\d\d\b/);
  });
});
