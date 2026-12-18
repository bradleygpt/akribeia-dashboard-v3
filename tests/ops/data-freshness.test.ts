import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
// @ts-expect-error -- plain ESM script without type declarations
import { freshnessVerdict, prolepsisFreshnessVerdict } from "../../scripts/data-freshness.node.mjs";
// @ts-expect-error -- plain ESM script without type declarations
import { latestServedMonthEnd } from "../../scripts/served-month-end.mjs";

const DAY = 86_400_000;
const recipe = {
  buildId: "preview-20261020-pipeline-v5-example",
  observedAt: "2026-10-20T10:52:57Z",
  dataAsOf: "2026-10-17T00:00:00Z",
  maxAgeSeconds: 604_800,
};

describe("data-freshness dead-man", () => {
  it("ages the files' data date, not the observation run", () => {
    const verdict = freshnessVerdict(recipe, new Date(Date.parse(recipe.dataAsOf) + 6 * DAY));

    expect(verdict.stale).toBe(false);
    expect(verdict.ageSeconds).toBe(6 * 86_400);
    expect(verdict.message).toContain("data as of 2026-10-17 (files' data date) is 6.0 days old");
  });

  it("fires once the data is past the window even though the run is recent", () => {
    const verdict = freshnessVerdict(
      recipe,
      new Date(Date.parse(recipe.dataAsOf) + 7 * DAY + 1000),
    );

    expect(verdict.stale).toBe(true);
    expect(verdict.message).toMatch(/STALE\.$/);
  });

  it("falls back to the observation date for builds that predate dataAsOf", () => {
    const { dataAsOf: _unused, ...legacy } = recipe;
    void _unused;
    const verdict = freshnessVerdict(legacy, new Date(Date.parse(legacy.observedAt) + 8 * DAY));

    expect(verdict.stale).toBe(true);
    expect(verdict.message).toContain("(observation date)");
  });

  it("treats an unparseable date as stale rather than fresh", () => {
    expect(freshnessVerdict({ ...recipe, dataAsOf: "not-a-date" }).stale).toBe(true);
  });
});

// The Prolepsis page read a July file into December and nothing alerted (2026-12-18). The
// dead-man now also fails when the page's effective date lags the latest served month-end
// (scripts/served-month-end.mjs, the rule the page's own test applies).
describe("Prolepsis month-end dead-man", () => {
  const now = new Date("2026-12-18T15:00:00Z");

  it("passes predictions for the latest served month-end and reports P(beat)'s date", () => {
    const verdict = prolepsisFreshnessVerdict(
      { effective_date: "2026-11-30", c78q_as_of: "2026-11-28" },
      now,
    );

    expect(verdict.stale).toBe(false);
    expect(verdict.requiredMonthEnd).toBe("2026-11-30");
    expect(verdict.message).toBe(
      "Prolepsis predictions: effective date 2026-11-30 (P(beat) as of 2026-11-28); " +
        "the latest served month-end is 2026-11-30.",
    );
  });

  it("fires when the page still shows an older month", () => {
    const verdict = prolepsisFreshnessVerdict({ effective_date: "2026-07-31" }, now);

    expect(verdict.stale).toBe(true);
    expect(verdict.message).toContain("(P(beat) as of not stated)");
    expect(verdict.message).toMatch(/STALE\.$/);
  });

  it("gives a month-end five days before it is required", () => {
    const october = { effective_date: "2026-10-31" };

    expect(prolepsisFreshnessVerdict(october, new Date("2026-12-05T23:59:59Z")).stale).toBe(false);
    expect(prolepsisFreshnessVerdict(october, new Date("2026-12-06T00:00:00Z")).stale).toBe(true);
  });

  it("treats a missing or malformed effective date as stale", () => {
    expect(prolepsisFreshnessVerdict({}, now).stale).toBe(true);
    expect(prolepsisFreshnessVerdict(null, now).stale).toBe(true);
    expect(prolepsisFreshnessVerdict({ effective_date: "Nov 30" }, now).stale).toBe(true);
  });

  it("runs from the CLI with --prolepsis and exits 1 on a stale page", () => {
    const root = mkdtempSync(join(tmpdir(), "akribeia-freshness-"));
    try {
      const dataDir = join(root, "apps/dashboard/public/data");
      mkdirSync(dataDir, { recursive: true });
      const run = (effectiveDate: string) => {
        writeFileSync(
          join(dataDir, "mlpred.json"),
          JSON.stringify({ effective_date: effectiveDate, n: 0, rows: [] }),
        );
        return spawnSync(
          process.execPath,
          [resolve("scripts/data-freshness.node.mjs"), "--prolepsis"],
          { cwd: root, encoding: "utf8" },
        );
      };

      const stale = run("2020-01-31");
      expect(stale.status).toBe(1);
      expect(stale.stdout).toMatch(
        /^Prolepsis predictions: effective date 2020-01-31 .*STALE\.\n$/,
      );

      const current = run(latestServedMonthEnd().monthEnd);
      expect(current.status, current.stdout + current.stderr).toBe(0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("is a problem block of the daily dead-man workflow", () => {
    const workflow = readFileSync(".github/workflows/data-freshness.yml", "utf8");

    expect(workflow).toMatch(
      /if ! prolepsis=\$\(node scripts\/data-freshness\.node\.mjs --prolepsis\); then\n\s+echo "- \$prolepsis" >> "\$problems"\n\s+fi/,
    );
  });
});
