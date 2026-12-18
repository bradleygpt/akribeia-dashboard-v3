import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { latestServedMonthEnd, prolepsisMonthVerdict } from "../../../scripts/served-month-end.mjs";

// /data/mlpred.json is V2's published mlpred.json, written byte-for-byte by the point-in-time
// refresh (scripts/ingest-v2-observation.node.mjs). Every check below is derived from the file
// itself, so a new publish passes on its own merits and a broken one fails.
const dataUrl = new URL("../public/data/mlpred.json", import.meta.url);
const provenanceUrl = new URL(
  "../../../data/observations/current/provenance.json",
  import.meta.url,
);
const workbenchUrl = new URL("../app/prolepsis/prolepsis-workbench.tsx", import.meta.url);
const modelUrl = new URL("../app/prolepsis/prolepsis-model.ts", import.meta.url);
const pageUrl = new URL("../app/prolepsis/page.tsx", import.meta.url);
const headerUrl = new URL("../app/research-header.tsx", import.meta.url);

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const realDate = (value) =>
  typeof value === "string" &&
  DATE_RE.test(value) &&
  new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
const nullOrFinite = (value) => value === null || Number.isFinite(value);
const nullOrUnit = (value) =>
  value === null || (Number.isFinite(value) && value >= 0 && value <= 1);

const bytes = await readFile(dataUrl);
const text = bytes.toString("utf8");
const payload = JSON.parse(text);
const rows = payload.rows;

test("Prolepsis artifact is strict and reconciles with its own rows", () => {
  assert.equal(text.includes("NaN"), false);
  assert.equal(text.includes("Infinity"), false);
  assert.ok(Array.isArray(rows), "rows is an array");
  assert.ok(rows.length >= 100, `a full universe, not ${rows.length} rows`);
  assert.equal(payload.n, rows.length);
  assert.ok(realDate(payload.effective_date), `effective_date ${payload.effective_date}`);
  assert.ok(payload.effective_date <= new Date().toISOString().slice(0, 10), "not in the future");
  assert.ok(
    payload.c78q_as_of === undefined || payload.c78q_as_of === null || realDate(payload.c78q_as_of),
    `c78q_as_of ${payload.c78q_as_of}`,
  );
  assert.ok(
    payload.c78q_ranked === undefined ||
      payload.c78q_ranked === null ||
      (Number.isInteger(payload.c78q_ranked) && payload.c78q_ranked > 0),
    `c78q_ranked ${payload.c78q_ranked}`,
  );

  const tickers = rows.map((row) => row.ticker);
  assert.ok(
    tickers.every((ticker) => typeof ticker === "string" && ticker.trim() !== ""),
    "every row has a ticker",
  );
  assert.equal(new Set(tickers).size, tickers.length, "tickers are unique");

  for (const row of rows) {
    assert.ok(nullOrUnit(row.c78q_post), `${row.ticker} c78q_post ${row.c78q_post}`);
    assert.ok(nullOrUnit(row.pred_12m_rank), `${row.ticker} pred_12m_rank ${row.pred_12m_rank}`);
    assert.ok(
      row.c78q_rank === null || (Number.isInteger(row.c78q_rank) && row.c78q_rank > 0),
      `${row.ticker} c78q_rank ${row.c78q_rank}`,
    );
    // A P(beat) value and its rank come from one ranking: neither appears without the other.
    assert.equal(row.c78q_post === null, row.c78q_rank === null, `${row.ticker} P(beat)/rank pair`);
    for (const field of ["price", "market_cap", "rsi14", "rsi2", "ret_5d", "ret_21d"]) {
      assert.ok(nullOrFinite(row[field]), `${row.ticker} ${field} ${row[field]}`);
    }
    for (const field of ["ret_63d", "ret_252d", "dd_52wh"]) {
      assert.ok(nullOrFinite(row[field]), `${row.ticker} ${field} ${row[field]}`);
    }
    assert.ok(
      row.n_active === null || (Number.isInteger(row.n_active) && row.n_active >= 0),
      `${row.ticker} n_active ${row.n_active}`,
    );
    assert.equal(typeof row.streams, "object", `${row.ticker} streams`);
    for (const [stream, cell] of Object.entries(row.streams ?? {})) {
      assert.ok(nullOrFinite(cell?.sig) && nullOrFinite(cell?.p12m), `${row.ticker} ${stream}`);
    }
  }
});

test("P(beat) ranks are unique, positive and ordered by P(beat)", () => {
  const ranked = rows
    .filter((row) => row.c78q_rank !== null)
    .toSorted((left, right) => left.c78q_rank - right.c78q_rank);
  const ranks = ranked.map((row) => row.c78q_rank);
  assert.equal(new Set(ranks).size, ranks.length, "no two rows share a P(beat) rank");
  if (Number.isInteger(payload.c78q_ranked)) {
    assert.ok(ranks.length <= payload.c78q_ranked, "no more ranked rows than the model ranked");
    assert.ok(
      ranks.every((rank) => rank <= payload.c78q_ranked),
      "ranks within c78q_ranked",
    );
  }
  // Rank 1 is the highest P(beat); gaps are normal, an inversion is a mis-joined ranking.
  for (let index = 1; index < ranked.length; index += 1) {
    assert.ok(
      ranked[index - 1].c78q_post >= ranked[index].c78q_post,
      `${ranked[index - 1].ticker} (rank ${ranked[index - 1].c78q_rank}) vs ${ranked[index].ticker}`,
    );
  }
});

test("Prolepsis predictions have reached the latest served month-end", () => {
  const verdict = prolepsisMonthVerdict(payload.effective_date);
  assert.equal(
    verdict.stale,
    false,
    `effective_date ${payload.effective_date} is older than the latest served month-end ` +
      `${latestServedMonthEnd().monthEnd}; the point-in-time refresh writes this file from V2.`,
  );
});

test("the page file is the one the active observation received", async () => {
  const provenance = JSON.parse(await readFile(provenanceUrl, "utf8"));
  // Observations ingested before 2026-12-18 carry no mlpred receipt.
  if (provenance.mlpred === undefined) return;
  assert.equal(createHash("sha256").update(bytes).digest("hex"), provenance.mlpred.sha256);
  assert.equal(bytes.length, provenance.mlpred.bytes);
  assert.equal(payload.effective_date, provenance.mlpred.effective_date);
});

test("Prolepsis route preserves bounded live-quote and provenance behavior", async () => {
  const source = await readFile(workbenchUrl, "utf8");
  assert.match(source, /LIVE_QUOTE_LIMIT = 120/);
  assert.match(source, /\/api\/v3\/quotes\?tickers=/);
  assert.match(source, /\.filter\(\(row\) => row\.c78q_rank !== null\)/);
  assert.match(source, /const livePrice = livePrices\[row\.ticker\];/);
  assert.match(source, /const displayedPrice = livePrice \?\? row\.price;/);
  assert.match(source, /parseProlepsisPayload\(await response\.json\(\)\)/);
  assert.match(source, /SortButton/);
  assert.match(source, /compareNullable\([\s\S]*direction: number/);
  assert.match(source, /if \(left === null\) return 1/);
  assert.match(source, /if \(right === null\) return -1/);
  assert.match(source, /compareNullable\(left\.c78q_rank, right\.c78q_rank, direction\)/);
  assert.match(source, /compareNullable\(left\.c78q_post, right\.c78q_post, direction\)/);
  assert.match(source, /sorted.*ascending.*descending/);
  assert.match(source, /role="status"/);
  assert.match(source, /aria-live="polite"/);
});

test("Prolepsis shows the effective date and P(beat)'s own as-of date", async () => {
  const source = await readFile(workbenchUrl, "utf8");
  assert.match(source, /Effective date: \{payload\.effective_date\}/);
  assert.match(source, /P\(beat\) as of: \{asOf\.label\}/);
  assert.match(source, /<small>P\(beat\) as of \{asOf\.label\}<\/small>/);
  assert.match(source, /<small>as of \{pbeatAsOfLabel\}<\/small>/);
  assert.match(source, /asOf\.note !== null/);
  // a missing P(beat) or rank renders as a dash, never by dereferencing null
  assert.doesNotMatch(source, /c78q_rank\.toLocaleString|c78q_post\.to/);
  assert.match(source, /if \(post === null\) return <span className=\{styles\.mute\}>—<\/span>/);
});

test("P(beat) is a one-month research column and the 12-month output only a percentile", async () => {
  const [workbench, model, page] = await Promise.all(
    [workbenchUrl, modelUrl, pageUrl].map((url) => readFile(url, "utf8")),
  );
  for (const source of [workbench, model, page]) {
    assert.doesNotMatch(source, /c78q_top8|top8|target_basket|prolepsis_coverage/i);
    assert.doesNotMatch(source, /P\(beat, 12m\)|outperforming over 12 months|12-month classifier/);
  }
  assert.match(model, /next 21 trading days \(about one month\)/);
  assert.match(model, /top 22% of the eligible universe/);
  assert.match(model, /research column only: no portfolio, basket or position sizing/);
  // Aug 10 decision: no 12-month level, no per-stream 12-month return
  assert.doesNotMatch(workbench, /\.pred_12m\b(?!_rank)|\.p12m\b/);
  assert.doesNotMatch(workbench, /signedPercent\(stream\./);
});

test("Core research header exposes Prolepsis navigation", async () => {
  const source = await readFile(headerUrl, "utf8");
  assert.match(source, /href="\/prolepsis"/);
  assert.match(source, /active === "prolepsis"/);
  assert.doesNotMatch(source, /Â/);
});
