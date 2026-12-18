import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  parseProlepsisPayload,
  pbeatAsOf,
  percentileIn,
  prolepsisCoverage,
  streamBreakdown,
  streamPools,
} from "../../apps/dashboard/app/prolepsis/prolepsis-model";

// The Prolepsis page reads V2's mlpred.json directly (2026-12-18). Older publishes carry no
// c78q_as_of and P(beat) on only a few rows; newer ones carry both. Neither may crash the page.
const row = (ticker: string, extra: Record<string, unknown> = {}) => ({
  ticker,
  sector: "Technology",
  market_cap: 1e9,
  price: 10,
  pred_12m_rank: 0.5,
  c78q_post: null,
  c78q_rank: null,
  c78q_top8: 0,
  n_active: 3,
  rsi14: 50,
  rsi2: 50,
  ret_5d: 0,
  ret_21d: 0,
  ret_63d: 0,
  ret_252d: 0,
  dd_52wh: -0.1,
  streams: {},
  ...extra,
});
const file = (rows: object[], extra: Record<string, unknown> = {}) => ({
  generated_at: null,
  effective_date: "2026-11-30",
  n: rows.length,
  streams_present: ["Pr1"],
  rows,
  ...extra,
});

describe("Prolepsis payload", () => {
  it("reads the committed V2 file and counts its coverage from the rows", () => {
    const raw = JSON.parse(readFileSync("apps/dashboard/public/data/mlpred.json", "utf8"));
    const payload = parseProlepsisPayload(raw);
    const coverage = prolepsisCoverage(payload.rows);

    expect(payload.rows).toHaveLength(raw.rows.length);
    expect(coverage).toEqual({
      total: raw.rows.length,
      // undated P(beat) (no c78q_as_of) is withheld, so it counts as no value
      withPbeat:
        typeof raw.c78q_as_of === "string"
          ? raw.rows.filter((r: { c78q_post: unknown }) => typeof r.c78q_post === "number").length
          : 0,
      withRanking: raw.rows.filter(
        (r: { pred_12m_rank: unknown }) => typeof r.pred_12m_rank === "number",
      ).length,
    });
  });

  it("withholds undated P(beat) values: dashes on every row, a dash for the as-of, and a note", () => {
    // the 2026-12-18 publish: 906 rows, 7 leftover P(beat) values, no c78q_as_of
    const payload = parseProlepsisPayload(
      file([
        row("AAA", { c78q_post: 0.82, c78q_rank: 1 }),
        row("BBB", { c78q_post: 0.79, c78q_rank: 2 }),
        row("CCC"),
      ]),
    );

    expect(payload.c78q_as_of).toBeNull();
    expect(pbeatAsOf(payload)).toEqual({
      label: "—",
      note: "This file does not state when P(beat) was computed, so its 2 P(beat) values are not shown.",
    });
    expect(payload.c78q_withheld).toBe(2);
    expect(payload.rows.map((r) => [r.c78q_post, r.c78q_rank])).toEqual([
      [null, null],
      [null, null],
      [null, null],
    ]);
    expect(prolepsisCoverage(payload.rows)).toEqual({ total: 3, withPbeat: 0, withRanking: 3 });
  });

  it("prints the as-of date and says so plainly when it differs from the effective date", () => {
    const rows = [row("AAA", { c78q_post: 0.6, c78q_rank: 3 })];

    expect(pbeatAsOf(parseProlepsisPayload(file(rows, { c78q_as_of: "2026-11-30" })))).toEqual({
      label: "2026-11-30",
      note: null,
    });
    expect(pbeatAsOf(parseProlepsisPayload(file(rows, { c78q_as_of: "2026-08-28" })))).toEqual({
      label: "2026-08-28",
      note: "P(beat) is as of 2026-08-28, older than the predictions' effective date 2026-11-30.",
    });
    expect(pbeatAsOf(parseProlepsisPayload(file([row("AAA")], { c78q_as_of: null })))).toEqual({
      label: "—",
      note: "This file states no P(beat) as-of date and carries no P(beat) values.",
    });
  });

  it("turns null or impossible values into null instead of crashing", () => {
    const payload = parseProlepsisPayload(
      file(
        [
          row("AAA", { c78q_post: 1.2, c78q_rank: 0, pred_12m_rank: -0.1, price: "12" }),
          row("BBB", { c78q_post: Number.NaN, c78q_rank: 2.5, n_active: null }),
          row("CCC", { c78q_post: 0.4, c78q_rank: 9 }),
        ],
        { c78q_as_of: "2026-11-30", c78q_ranked: 0 },
      ),
    );

    expect(payload.rows.map((r) => [r.c78q_post, r.c78q_rank, r.pred_12m_rank, r.price])).toEqual([
      [null, null, null, null],
      [null, null, 0.5, 10],
      [0.4, 9, 0.5, 10],
    ]);
    expect(payload.c78q_as_of).toBe("2026-11-30");
    expect(payload.c78q_ranked).toBeNull();
    // an impossible as-of date counts as none: the values are withheld, not shown undated
    const bad = parseProlepsisPayload(
      file([row("CCC", { c78q_post: 0.4, c78q_rank: 9 })], { c78q_as_of: "Nov 30" }),
    );
    expect(bad.c78q_as_of).toBeNull();
    expect(bad.rows[0]!.c78q_post).toBeNull();
    expect(bad.c78q_withheld).toBe(1);
    // the retired basket flag is not carried into the page's rows
    expect(Object.keys(payload.rows[0]!)).not.toContain("c78q_top8");
  });

  it.each([
    ["a row count that does not match n", { ...file([row("AAA")]), n: 2 }],
    ["no effective date", file([row("AAA")], { effective_date: "" })],
    ["a repeated ticker", file([row("AAA"), row("AAA")])],
    ["a row without a ticker", file([row("")])],
    ["no rows", { effective_date: "2026-11-30", n: 0 }],
  ])("refuses %s", (_label, raw) => {
    expect(() => parseProlepsisPayload(raw)).toThrow();
  });
});

describe("per-stream breakdown", () => {
  const rows = parseProlepsisPayload(
    file([
      row("AAA", { streams: { Pr1: { sig: 1.5, p12m: 0.3 }, F1: { sig: -0.2, p12m: 0.01 } } }),
      row("BBB", { streams: { Pr1: { sig: 0.1, p12m: 0.1 }, F1: { sig: 0.4, p12m: 0.05 } } }),
      row("CCC", { streams: { Pr1: { sig: null, p12m: 0.2 }, F1: { sig: 0.3, p12m: null } } }),
    ]),
  ).rows;
  const pools = streamPools(rows);

  it("shows each stream's 12-month output only as its percentile across the universe", () => {
    expect(streamBreakdown(rows[0]!, pools)).toEqual([
      { stream: "Pr1", signal: 1.5, percentile: 1 },
      { stream: "F1", signal: -0.2, percentile: 0.5 },
    ]);
    expect(Object.keys(streamBreakdown(rows[1]!, pools)[0]!)).not.toContain("p12m");
  });

  it("skips a stream without a finite signal or output", () => {
    expect(streamBreakdown(rows[2]!, pools)).toEqual([]);
  });

  it("ranks within the pool, at-or-below inclusive", () => {
    expect(percentileIn([0.1, 0.2, 0.3, 0.4], 0.2)).toBe(0.5);
    expect(percentileIn([0.1, 0.2, 0.3, 0.4], 0.05)).toBe(0);
    expect(percentileIn([], 0.2)).toBe(0);
  });
});
