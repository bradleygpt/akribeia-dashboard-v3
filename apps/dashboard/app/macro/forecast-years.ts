/**
 * The forecast table's year columns, taken from the published consensus (2026-12-18).
 *
 * V2's bake publishes `consensus.years`: the current calendar year and the next two, kept only
 * where a forecaster has a value. The table used to hard-code 2026, 2027 and 2028, so from the
 * first bake of 2027 its 2026 column would have been empty and 2029 would never have shown.
 * Anything that is not a four-digit year is ignored; no year is ever inferred.
 */
const YEAR = /^\d{4}$/;

export function forecastYears(consensus: unknown): string[] {
  if (typeof consensus !== "object" || consensus === null) return [];
  const years = (consensus as { years?: unknown }).years;
  if (!Array.isArray(years)) return [];
  const seen = new Set<string>();
  for (const year of years) {
    if (typeof year === "string" && YEAR.test(year)) seen.add(year);
  }
  return [...seen].toSorted();
}
