// Shared test helper: derive the governed universe count from the CURRENT
// point-in-time observation plus the governed exclusion registry — the same
// derivation the application performs — so count assertions track each
// scheduled observation instead of freezing a literal.
import { readFile } from "node:fs/promises";

const universeUrl = new URL(
  "../../../data/observations/current/universe_floor0.json",
  import.meta.url,
);
const exclusionsUrl = new URL(
  "../../../data/reference/governed-security-exclusions.json",
  import.meta.url,
);

const universe = JSON.parse(await readFile(universeUrl, "utf8"));
const exclusions = JSON.parse(await readFile(exclusionsUrl, "utf8"));

const excluded = new Set(exclusions.exclusions.map((e) => e.ticker.toUpperCase()));

export const governedTotal = universe.rows.filter(
  (row) => !excluded.has(row.ticker.trim().toUpperCase()),
).length;

export const governedTotalFormatted = governedTotal.toLocaleString("en-US");

export const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export const governedStocks = universe.rows.filter(
  (row) => !excluded.has(row.ticker.trim().toUpperCase()) && row.sector !== "ETF",
).length;
export const governedEtfs = governedTotal - governedStocks;
export const governedStocksFormatted = governedStocks.toLocaleString("en-US");
export const governedEtfsFormatted = governedEtfs.toLocaleString("en-US");

// The research workbench's first row under its default view (every security,
// equal-weight model, "Score: high to low"), derived the way the application
// derives it: governed rows only; an ETF scores null (no 5-pillar stock grade)
// and sorts last; the equal preset's composite descending, ties by ticker.
// Asserting this ticker keeps the check exact while following each scheduled
// observation, where a literal ticker drops out of the top page whenever the
// market moves (NVDA, 2026-12-18).
const researchRanked = universe.rows
  .filter((row) => !excluded.has(row.ticker.trim().toUpperCase()))
  .map((row) => ({
    ticker: row.ticker,
    composite: row.sector === "ETF" ? null : (row.byPreset?.equal?.c ?? null),
  }))
  .toSorted((left, right) => {
    if (left.composite === null && right.composite === null) {
      return left.ticker.localeCompare(right.ticker);
    }
    if (left.composite === null) return 1;
    if (right.composite === null) return -1;
    return right.composite - left.composite || left.ticker.localeCompare(right.ticker);
  });
if (researchRanked.length === 0 || researchRanked[0].composite === null) {
  throw new Error("The current observation has no scored research row to rank first.");
}
export const topScoredResearchTicker = researchRanked[0].ticker;

const provenance = JSON.parse(
  await readFile(
    new URL("../../../data/observations/current/provenance.json", import.meta.url),
    "utf8",
  ),
);
export const floor0Sha256 = provenance.files["universe_floor0.json"].sha256;
