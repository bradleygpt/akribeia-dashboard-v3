// Data-freshness dead-man (audit 2026-10-20, finding E1).
//
// Ages the ACTIVE build's data on the checked-out branch against the build's own
// maxAgeSeconds window: the universe files' data date (recipe dataAsOf) when the build
// records one, else the observation date. Nothing alerted before this: main's data sat past
// its 7-day window for about 33 of the 54 days to 2026-10-20, 14 of them with every
// workflow green, and the only signal was GitHub's failure email for a scheduled run.
//
// --prolepsis (2026-12-18): checks the Prolepsis page's predictions instead. Their
// effective_date must reach the latest served month-end (scripts/served-month-end.mjs, the
// same rule the page's own test applies). Production showed July predictions in December
// because nothing rebuilt apps/dashboard/public/data/mlpred.json and nothing noticed.
//
// Usage: node scripts/data-freshness.node.mjs               (the active build)
//        node scripts/data-freshness.node.mjs --prolepsis  (the Prolepsis effective date)
// Each exits 1 with a STALE line when its check fails.

import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { prolepsisMonthVerdict } from "./served-month-end.mjs";

const RECIPE_PATH = "data/preview/vertical-slice-build.json";
const MLPRED_PATH = "apps/dashboard/public/data/mlpred.json";
const DAY_SECONDS = 86_400;

/** @param {{buildId: string, observedAt: string, dataAsOf?: string, maxAgeSeconds: number}} recipe */
export function freshnessVerdict(recipe, now = new Date()) {
  const basis = recipe.dataAsOf ?? recipe.observedAt;
  const basisLabel = recipe.dataAsOf === undefined ? "observation date" : "files' data date";
  const dataTime = Date.parse(basis);
  if (!Number.isFinite(dataTime) || !(recipe.maxAgeSeconds > 0)) {
    return {
      stale: true,
      ageSeconds: null,
      message: `Active build ${recipe.buildId} has no usable data date or freshness window.`,
    };
  }
  const ageSeconds = Math.max(0, Math.floor((now.getTime() - dataTime) / 1000));
  const stale = ageSeconds > recipe.maxAgeSeconds;
  const days = (seconds) => (seconds / DAY_SECONDS).toFixed(1);
  return {
    stale,
    ageSeconds,
    message:
      `Active build ${recipe.buildId}: data as of ${basis.slice(0, 10)} (${basisLabel}) is ` +
      `${days(ageSeconds)} days old; the window is ${days(recipe.maxAgeSeconds)} days` +
      (stale ? " -- STALE." : "."),
  };
}

/**
 * The Prolepsis page's predictions against the latest served month-end. The verdict is on the
 * predictions' effective date; P(beat)'s own as-of date is reported beside it.
 * @param {{effective_date?: unknown, c78q_as_of?: unknown} | null | undefined} mlpred
 */
export function prolepsisFreshnessVerdict(mlpred, now = new Date()) {
  const { stale, required } = prolepsisMonthVerdict(mlpred?.effective_date, now);
  const effective = typeof mlpred?.effective_date === "string" ? mlpred.effective_date : "missing";
  const pbeatAsOf = typeof mlpred?.c78q_as_of === "string" ? mlpred.c78q_as_of : "not stated";
  return {
    stale,
    requiredMonthEnd: required.monthEnd,
    message:
      `Prolepsis predictions: effective date ${effective} (P(beat) as of ${pbeatAsOf}); ` +
      `the latest served month-end is ${required.monthEnd}` +
      (stale ? " -- STALE." : "."),
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const verdict = process.argv.includes("--prolepsis")
    ? prolepsisFreshnessVerdict(JSON.parse(await readFile(MLPRED_PATH, "utf8")))
    : freshnessVerdict(JSON.parse(await readFile(RECIPE_PATH, "utf8")));
  process.stdout.write(`${verdict.message}\n`);
  process.exitCode = verdict.stale ? 1 : 0;
}
