// UI DECISIONS 2026-08-10 (Bradley): the 12-month prediction is displayed ONLY as a
// percentile ranking ("12-Month ML Ranking"). The return-space level is mechanically
// conservative (regression toward the mean compresses the output range to ~27% max when
// true annual winners run multiples of that), so it must never be presented as an
// expected return or price target. The ranking preserves what the model actually
// delivers — which stocks are most attractive relative to the universe. pred_3m and all
// target_* price columns are removed (no validated fenced signal / level-based). The same
// rule covers each stream's 12-month output: it is shown only as that stream's percentile
// across the universe, never as a return.
//
// DATA CONTRACT 2026-12-18: /data/mlpred.json is V2's published mlpred.json, copied
// byte-for-byte by the point-in-time refresh from the akribeia-data commit V2 pins
// (scripts/ingest-v2-observation.node.mjs). It replaced a one-off July handoff artifact.

export const RANKING_EXPLAINER =
  "Relative-attractiveness ranking, not an expected return. The ensemble's raw return " +
  "outputs are mechanically conservative (regression toward the mean compresses the " +
  "range), so magnitudes are not meaningful — the cross-sectional ranking is what V2 " +
  "evaluates the model on. It is an experimental research output that V3 governance has " +
  "not validated.";

// c78q: label quantile 0.78, horizon 21 trading days.
export const PBEAT_DEFINITION =
  "P(beat) is a separate binary classifier's probability that the stock's return over the " +
  "next 21 trading days (about one month) lands in the top 22% of the eligible universe. " +
  "It is a research column only: no portfolio, basket or position sizing is built from it.";

// "0.948" -> "95th"; "0.998" -> "99.8th" (one decimal only when it changes the story)
export function fmtPercentile(rank: number): string {
  const pct = rank * 100;
  if (pct < 1) return "<1st";
  const v = pct >= 99 ? Math.round(pct * 10) / 10 : Math.round(pct);
  const isInt = Number.isInteger(v);
  const suffix = !isInt
    ? "th"
    : v % 100 >= 11 && v % 100 <= 13
      ? "th"
      : v % 10 === 1
        ? "st"
        : v % 10 === 2
          ? "nd"
          : v % 10 === 3
            ? "rd"
            : "th";
  return `${v}${suffix}`;
}

export interface StreamCell {
  sig: number | null;
  p12m: number | null;
}

export interface ProlepsisRow {
  ticker: string;
  sector: string | null;
  market_cap: number | null;
  /** price carried in the published file (an as-of price, not a live quote) */
  price: number | null;
  /** 12-month ML ranking: a percentile in [0, 1] — the only form the 12-month output takes */
  pred_12m_rank: number | null;
  /** P(beat): probability in [0, 1] */
  c78q_post: number | null;
  /** position in the P(beat) ranking, 1 = highest; gaps are normal */
  c78q_rank: number | null;
  n_active: number | null;
  rsi14: number | null;
  rsi2: number | null;
  ret_5d: number | null;
  ret_21d: number | null;
  ret_63d: number | null;
  ret_252d: number | null;
  dd_52wh: number | null;
  streams: Record<string, StreamCell>;
}

export interface ProlepsisPayload {
  generated_at: string | null;
  effective_date: string;
  n: number;
  streams_present: string[];
  /** P(beat)'s own as-of date; null when the file does not state one */
  c78q_as_of: string | null;
  /** how many tickers the P(beat) model ranked that day; null when not stated */
  c78q_ranked: number | null;
  /** P(beat) values the file carried but the page withholds because they are undated */
  c78q_withheld: number;
  rows: ProlepsisRow[];
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const NUMERIC_FIELDS = [
  "market_cap",
  "price",
  "n_active",
  "rsi14",
  "rsi2",
  "ret_5d",
  "ret_21d",
  "ret_63d",
  "ret_252d",
  "dd_52wh",
] as const;

function finiteOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function unitOrNull(value: unknown): number | null {
  const number = finiteOrNull(value);
  return number !== null && number >= 0 && number <= 1 ? number : null;
}

function positiveIntOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Reads V2's mlpred.json. Structural faults (no rows, a row count that does not match `n`,
 * no effective date, a missing or repeated ticker) throw, so the page reports the artifact
 * as unavailable instead of rendering a partial universe. A single bad value becomes null and
 * renders as "—". Fields the page does not show (such as the retired basket flag) are never read.
 */
export function parseProlepsisPayload(raw: unknown): ProlepsisPayload {
  if (!isRecord(raw) || !Array.isArray(raw.rows)) {
    throw new Error("Artifact has no rows.");
  }
  if (raw.n !== raw.rows.length) {
    throw new Error(
      `Artifact row count n=${String(raw.n)} does not match its ${raw.rows.length} rows.`,
    );
  }
  if (typeof raw.effective_date !== "string" || !DATE_RE.test(raw.effective_date)) {
    throw new Error("Artifact has no effective date.");
  }
  const seen = new Set<string>();
  const rows = raw.rows.map((entry, index): ProlepsisRow => {
    if (!isRecord(entry) || typeof entry.ticker !== "string" || entry.ticker.trim() === "") {
      throw new Error(`Artifact row ${index} has no ticker.`);
    }
    if (seen.has(entry.ticker)) throw new Error(`Artifact repeats ticker ${entry.ticker}.`);
    seen.add(entry.ticker);
    const streams: Record<string, StreamCell> = {};
    if (isRecord(entry.streams)) {
      for (const [id, cell] of Object.entries(entry.streams)) {
        if (isRecord(cell))
          streams[id] = { sig: finiteOrNull(cell.sig), p12m: finiteOrNull(cell.p12m) };
      }
    }
    const numeric = Object.fromEntries(
      NUMERIC_FIELDS.map((field) => [field, finiteOrNull(entry[field])]),
    ) as Record<(typeof NUMERIC_FIELDS)[number], number | null>;
    return {
      ticker: entry.ticker,
      sector: typeof entry.sector === "string" ? entry.sector : null,
      ...numeric,
      pred_12m_rank: unitOrNull(entry.pred_12m_rank),
      c78q_post: unitOrNull(entry.c78q_post),
      c78q_rank: positiveIntOrNull(entry.c78q_rank),
      streams,
    };
  });
  const asOf =
    typeof raw.c78q_as_of === "string" && DATE_RE.test(raw.c78q_as_of) ? raw.c78q_as_of : null;
  // Undated P(beat) is not shown (same rule as V2's bake, 2026-12-18): a value with no date
  // could be months old - the 2026-12-18 file carried seven 2026-08-28 values beside
  // 2026-11-30 predictions. Those rows show "—" like every row without a value.
  let withheld = 0;
  if (asOf === null) {
    for (const row of rows) {
      if (row.c78q_post !== null) withheld += 1;
      row.c78q_post = null;
      row.c78q_rank = null;
    }
  }
  return {
    generated_at: typeof raw.generated_at === "string" ? raw.generated_at : null,
    effective_date: raw.effective_date,
    n: raw.rows.length,
    streams_present: Array.isArray(raw.streams_present)
      ? raw.streams_present.filter((id): id is string => typeof id === "string")
      : [],
    c78q_as_of: asOf,
    c78q_ranked: positiveIntOrNull(raw.c78q_ranked),
    c78q_withheld: withheld,
    rows,
  };
}

export interface ProlepsisCoverage {
  total: number;
  withPbeat: number;
  withRanking: number;
}

/** Counted from the rows themselves; the file carries no coverage block of its own. */
export function prolepsisCoverage(rows: readonly ProlepsisRow[]): ProlepsisCoverage {
  return {
    total: rows.length,
    withPbeat: rows.filter((row) => row.c78q_post !== null).length,
    withRanking: rows.filter((row) => row.pred_12m_rank !== null).length,
  };
}

export interface PbeatAsOf {
  /** the date to print beside P(beat), or "—" */
  label: string;
  /** a plain sentence when the as-of date is missing or differs from the effective date */
  note: string | null;
}

export function pbeatAsOf(payload: ProlepsisPayload): PbeatAsOf {
  const asOf = payload.c78q_as_of;
  if (asOf === null) {
    const count = payload.c78q_withheld;
    return {
      label: "—",
      note:
        count === 0
          ? "This file states no P(beat) as-of date and carries no P(beat) values."
          : `This file does not state when P(beat) was computed, so its ${count.toLocaleString(
              "en-US",
            )} P(beat) ${count === 1 ? "value is" : "values are"} not shown.`,
    };
  }
  if (asOf !== payload.effective_date) {
    return {
      label: asOf,
      note: `P(beat) is as of ${asOf}, ${
        asOf < payload.effective_date ? "older than" : "later than"
      } the predictions' effective date ${payload.effective_date}.`,
    };
  }
  return { label: asOf, note: null };
}

/** Fraction of `sorted` (ascending) at or below `value` — the percentile rank in (0, 1]. */
export function percentileIn(sorted: readonly number[], value: number): number {
  let low = 0;
  let high = sorted.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (sorted[mid]! <= value) low = mid + 1;
    else high = mid;
  }
  return sorted.length === 0 ? 0 : low / sorted.length;
}

/** Each stream's finite 12-month outputs across the universe, ascending. */
export function streamPools(rows: readonly ProlepsisRow[]): Map<string, number[]> {
  const pools = new Map<string, number[]>();
  for (const row of rows) {
    for (const [id, cell] of Object.entries(row.streams)) {
      if (cell.p12m === null) continue;
      const pool = pools.get(id) ?? [];
      pool.push(cell.p12m);
      pools.set(id, pool);
    }
  }
  for (const pool of pools.values()) pool.sort((left, right) => left - right);
  return pools;
}

export interface StreamBreakdownRow {
  stream: string;
  signal: number;
  /** this row's percentile among every row's output for the same stream */
  percentile: number;
}

/**
 * One row per active stream with a finite z-scored signal and a finite 12-month output; the
 * output is shown only as its percentile within that stream's universe, highest first.
 */
export function streamBreakdown(
  row: ProlepsisRow,
  pools: ReadonlyMap<string, readonly number[]>,
): StreamBreakdownRow[] {
  const rows: StreamBreakdownRow[] = [];
  for (const [stream, cell] of Object.entries(row.streams)) {
    const pool = pools.get(stream);
    if (cell.sig === null || cell.p12m === null || pool === undefined) continue;
    rows.push({ stream, signal: cell.sig, percentile: percentileIn(pool, cell.p12m) });
  }
  return rows.sort(
    (left, right) => right.percentile - left.percentile || left.stream.localeCompare(right.stream),
  );
}
