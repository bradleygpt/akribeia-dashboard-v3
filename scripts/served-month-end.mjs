// The latest served month-end: the one month-end the Prolepsis predictions (V2's mlpred.json,
// written byte-for-byte into apps/dashboard/public/data/mlpred.json by the point-in-time
// refresh) must have reached by `now`.
//
// It is the last calendar month-end that ended at least GRACE_DAYS before `now`. V2's bake
// counts a month-end as current only after the same 5-day grace, which leaves room for the
// month's final prices to settle and the monthly scoring to run. Compared at month
// granularity: from Dec 6 (UTC) an effective date anywhere in November passes; on Dec 1-5
// October is still the requirement.
//
// Shared by the page's freshness test (apps/dashboard/tests/prolepsis.node.mjs) and the
// data-freshness dead-man (scripts/data-freshness.node.mjs), so both apply one rule.

export const GRACE_DAYS = 5;
const DAY_MS = 86_400_000;
const pad = (value) => String(value).padStart(2, "0");

/**
 * @param {Date} [now]
 * @returns {{ month: string, monthEnd: string }} e.g. { month: "2026-11", monthEnd: "2026-11-30" }
 */
export function latestServedMonthEnd(now = new Date()) {
  const time = now.getTime();
  if (!Number.isFinite(time)) throw new Error("latestServedMonthEnd needs a valid date");
  let year = now.getUTCFullYear();
  let month = now.getUTCMonth(); // 0-based: the current month
  // Step back to the newest month whose end (the next month's first instant) is GRACE_DAYS old.
  do {
    month -= 1;
    if (month < 0) {
      month = 11;
      year -= 1;
    }
  } while (Date.UTC(year, month + 1, 1) + GRACE_DAYS * DAY_MS > time);
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return {
    month: `${year}-${pad(month + 1)}`,
    monthEnd: `${year}-${pad(month + 1)}-${pad(lastDay)}`,
  };
}

/**
 * Whether an effective date (YYYY-MM-DD) has reached the latest served month-end, by month.
 * A missing or malformed date is stale.
 * @param {unknown} effectiveDate
 * @param {Date} [now]
 * @returns {{ stale: boolean, required: { month: string, monthEnd: string } }}
 */
export function prolepsisMonthVerdict(effectiveDate, now = new Date()) {
  const required = latestServedMonthEnd(now);
  const usable = typeof effectiveDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(effectiveDate);
  return { stale: !usable || effectiveDate.slice(0, 7) < required.month, required };
}
