"use client";

// UI DECISIONS 2026-08-10 (Bradley): the 12-month model output is displayed ONLY as a
// percentile ranking ("12-Month ML Ranking") — see prolepsis-model.ts. No raw pred_12m
// percentages, no per-stream 12-month return levels and no target_* price levels may be
// rendered anywhere on this page.
//
// P(beat) is a research column only (2026-12-18): no portfolio, top-8 basket or capital
// sizing is shown. Its own as-of date is printed beside it, and a plain note says so when
// that date is missing or differs from the predictions' effective date.

import { useEffect, useMemo, useState } from "react";
import {
  PBEAT_DEFINITION,
  RANKING_EXPLAINER,
  fmtPercentile,
  parseProlepsisPayload,
  pbeatAsOf,
  prolepsisCoverage,
  streamBreakdown,
  streamPools,
  type ProlepsisCoverage,
  type ProlepsisPayload,
  type ProlepsisRow,
} from "./prolepsis-model";
import styles from "./prolepsis.module.css";

const PAGE_SIZE = 100;
const LIVE_QUOTE_LIMIT = 120;
const SCREENER_RENDER_CAP = 100;

type SortKey = "rank" | "ticker" | "sector" | "posterior" | "price" | "mlPercentile";

type SortDirection = "asc" | "desc";
type RankingFilter = "all" | "ranked" | "unranked";
type SubTab = "overview" | "rankings" | "screener" | "detail";

interface QuotesPayload {
  ok: boolean;
  requested: number;
  available: number;
  prices: Record<string, number>;
  generatedAt: string;
}

interface SortState {
  key: SortKey;
  direction: SortDirection;
}

// mlpred carries raw classifier codes for some rows ("__UNKNOWN__", "SIC_73"); they read as
// Unclassified rather than leaking to the filter and table (audit 2026-10-20, B12).
function sectorLabel(sector: string | null | undefined): string {
  const value = sector?.trim() ?? "";
  return value === "" || /^__.*__$/.test(value) || /^SIC_\d+$/.test(value) ? "Unclassified" : value;
}

function finite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function money(value: number | null): string {
  if (value === null) return "—";
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: value >= 100 ? 0 : 2,
  }).format(value);
}

function percent(value: number | null, digits = 1): string {
  if (value === null) return "—";
  return `${(value * 100).toFixed(digits)}%`;
}

function signedPercent(value: number | null, digits = 1): string {
  if (value === null) return "—";
  return `${value >= 0 ? "+" : ""}${(value * 100).toFixed(digits)}%`;
}

function count(value: number | null): string {
  return value === null ? "—" : value.toLocaleString("en-US");
}

function timestamp(value: string | null | undefined): string {
  if (!value) return "—";
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime())
    ? value
    : parsed.toLocaleString("en-US", {
        dateStyle: "medium",
        timeStyle: "short",
      });
}

function compareNullable(left: number | null, right: number | null, direction: number): number {
  if (left === null && right === null) return 0;
  if (left === null) return 1;
  if (right === null) return -1;
  return (left - right) * direction;
}

function sortRows(
  rows: ProlepsisRow[],
  sort: SortState,
  livePrices: Record<string, number>,
): ProlepsisRow[] {
  const direction = sort.direction === "asc" ? 1 : -1;
  return [...rows].sort((left, right) => {
    let comparison = 0;
    switch (sort.key) {
      case "rank":
        return (
          compareNullable(left.c78q_rank, right.c78q_rank, direction) ||
          left.ticker.localeCompare(right.ticker)
        );
      case "ticker":
        comparison = left.ticker.localeCompare(right.ticker);
        break;
      case "sector":
        comparison = sectorLabel(left.sector).localeCompare(sectorLabel(right.sector));
        break;
      case "posterior":
        return (
          compareNullable(left.c78q_post, right.c78q_post, direction) ||
          left.ticker.localeCompare(right.ticker)
        );
      case "price":
        return (
          compareNullable(
            livePrices[left.ticker] ?? left.price,
            livePrices[right.ticker] ?? right.price,
            direction,
          ) || left.ticker.localeCompare(right.ticker)
        );
      case "mlPercentile":
        return (
          compareNullable(left.pred_12m_rank, right.pred_12m_rank, direction) ||
          left.ticker.localeCompare(right.ticker)
        );
    }
    if (comparison !== 0) return comparison * direction;
    return left.ticker.localeCompare(right.ticker);
  });
}

function TickerLink({ ticker }: { ticker: string }) {
  return (
    <a
      className={styles.tickerLink}
      href={`/research/${encodeURIComponent(ticker)}`}
      title={`Open ${ticker} research detail`}
    >
      {ticker}
    </a>
  );
}

function PercentileCell({ rank }: { rank: number | null }) {
  if (rank === null) return <span className={styles.mute}>—</span>;
  const topDecile = rank >= 0.9;
  const bottomDecile = rank <= 0.1;
  return (
    <span title={RANKING_EXPLAINER}>
      <span
        className={`${styles.pctValue} ${
          topDecile ? styles.posText : bottomDecile ? styles.negText : ""
        }`}
      >
        {fmtPercentile(rank)}
      </span>
      <span className={styles.pctUnit}>pctile</span>
      {topDecile ? <span className={styles.pctBadge}>top decile</span> : null}
    </span>
  );
}

// P(beat) threshold coloring (V2): >= 0.6 positive, >= 0.4 warn, else muted.
function PosteriorCell({ post, digits = 1 }: { post: number | null; digits?: number }) {
  if (post === null) return <span className={styles.mute}>—</span>;
  const tone = post >= 0.6 ? styles.posText : post >= 0.4 ? styles.warnText : styles.mute;
  return <span className={`${styles.posterior} ${tone}`}>{percent(post, digits)}</span>;
}

function SortButton({
  label,
  sortKey,
  active,
  onChange,
}: {
  label: string;
  sortKey: SortKey;
  active: SortState;
  onChange: (key: SortKey) => void;
}) {
  const selected = active.key === sortKey;
  return (
    <button
      type="button"
      className={styles.sortButton}
      aria-label={`${label}: ${
        selected
          ? `sorted ${active.direction === "asc" ? "ascending" : "descending"}`
          : "not sorted"
      }`}
      aria-pressed={selected}
      onClick={() => onChange(sortKey)}
    >
      {label}
      <span aria-hidden="true">{selected ? (active.direction === "asc" ? " ↑" : " ↓") : " ↕"}</span>
    </button>
  );
}

export function ProlepsisWorkbench() {
  const [payload, setPayload] = useState<ProlepsisPayload | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [livePrices, setLivePrices] = useState<Record<string, number>>({});
  const [liveGeneratedAt, setLiveGeneratedAt] = useState<string | null>(null);
  const [liveStatus, setLiveStatus] = useState<"loading" | "available" | "unavailable">("loading");
  const [subTab, setSubTab] = useState<SubTab>("overview");

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch("/data/mlpred.json", {
          cache: "no-store",
          signal: controller.signal,
        });
        if (!response.ok) throw new Error(`Artifact request failed (${response.status}).`);
        setPayload(parseProlepsisPayload(await response.json()));
      } catch (error) {
        if (controller.signal.aborted) return;
        setLoadError(error instanceof Error ? error.message : "Unable to load Prolepsis.");
      }
    }
    void load();
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (payload === null) return;
    const controller = new AbortController();
    // Live quotes overlay the names highest in the P(beat) ranking; rows without a P(beat)
    // rank are never candidates.
    const candidates = payload.rows
      .filter((row) => row.c78q_rank !== null)
      .sort((left, right) => left.c78q_rank! - right.c78q_rank!)
      .slice(0, LIVE_QUOTE_LIMIT)
      .map(({ ticker }) => ticker);

    async function loadQuotes() {
      try {
        if (candidates.length === 0) throw new Error("No P(beat)-ranked candidates.");
        const response = await fetch(
          `/api/v3/quotes?tickers=${encodeURIComponent(candidates.join(","))}`,
          { cache: "no-store", signal: controller.signal },
        );
        if (!response.ok) throw new Error(`Quote request failed (${response.status}).`);
        const quotes = (await response.json()) as QuotesPayload;
        const validated = Object.fromEntries(
          Object.entries(quotes.prices ?? {}).filter(([, value]) => finite(value)),
        );
        setLivePrices(validated);
        setLiveGeneratedAt(quotes.generatedAt ?? null);
        setLiveStatus(Object.keys(validated).length > 0 ? "available" : "unavailable");
      } catch {
        if (controller.signal.aborted) return;
        setLivePrices({});
        setLiveGeneratedAt(null);
        setLiveStatus("unavailable");
      }
    }

    void loadQuotes();
    return () => controller.abort();
  }, [payload]);

  const rows = useMemo<ProlepsisRow[]>(() => payload?.rows ?? [], [payload]);
  const pools = useMemo(() => streamPools(rows), [rows]);

  const sectors = useMemo(
    () =>
      [...new Set(rows.map((row) => sectorLabel(row.sector)))].sort((left, right) =>
        left.localeCompare(right),
      ),
    [rows],
  );

  if (loadError !== null) {
    return (
      <section className={styles.state} role="alert">
        <strong>Prolepsis artifact unavailable.</strong>
        <span>{loadError}</span>
      </section>
    );
  }

  if (payload === null) {
    return (
      <section className={styles.state} role="status">
        <strong>Loading the full classifier universe…</strong>
      </section>
    );
  }

  const coverage = prolepsisCoverage(payload.rows);
  const asOf = pbeatAsOf(payload);
  const subTabs: [SubTab, string][] = [
    ["overview", "Overview"],
    ["rankings", "Rankings"],
    ["screener", "Screener"],
    ["detail", "Stream Detail"],
  ];

  return (
    <div className={styles.page}>
      <section className={styles.hero}>
        <p className={styles.eyebrow}>PROLEPSIS / 12-MONTH ML RANKING · ONE-MONTH P(BEAT)</p>
        <div>
          <h1>
            Ranked, <em>never a price target.</em>
          </h1>
          <p>
            The 12-month score is a percentile ranking of relative attractiveness across the
            universe — not an expected return or price target. The ensemble's raw return outputs are
            mechanically conservative, so magnitudes carry no information; the cross-sectional
            ranking is the output V2 evaluates — an experimental research output, not validated by
            V3 governance (research preview). P(beat) is a separate binary classifier's probability
            that the stock's return over the next 21 trading days (about one month) lands in the top
            22% of the eligible universe; it is a research column, not a portfolio.
          </p>
        </div>
        <dl>
          <div>
            <dt>Universe rows</dt>
            <dd>{count(coverage.total)}</dd>
          </div>
          <div>
            <dt>Populated P(beat)</dt>
            <dd>
              {count(coverage.withPbeat)}
              <small>P(beat) as of {asOf.label}</small>
            </dd>
          </div>
          <div>
            <dt>12-month ranking</dt>
            <dd>
              {count(coverage.withRanking)}
              <small>effective {payload.effective_date}</small>
            </dd>
          </div>
          <div>
            <dt>Ranking gaps</dt>
            <dd>{count(coverage.total - coverage.withRanking)}</dd>
          </div>
        </dl>
      </section>

      {asOf.note !== null ? (
        <p className={styles.asOfNote} role="note">
          {asOf.note}
        </p>
      ) : null}

      <section className={styles.contract} aria-label="Prolepsis contract">
        <strong>P(beat)</strong>
        <span>
          {PBEAT_DEFINITION} As of {asOf.label}
          {payload.c78q_ranked !== null
            ? `; the model ranked ${count(payload.c78q_ranked)} names that day.`
            : "."}
        </span>
        <strong>12-month ranking</strong>
        <span>
          {RANKING_EXPLAINER} Effective {payload.effective_date}.
        </span>
      </section>

      <nav className={styles.subTabs} aria-label="Prolepsis views">
        {subTabs.map(([key, label]) => (
          <button
            type="button"
            key={key}
            className={styles.pill}
            aria-pressed={subTab === key}
            onClick={() => setSubTab(key)}
          >
            {label}
          </button>
        ))}
      </nav>

      {subTab === "overview" ? (
        <OverviewBlock
          coverage={coverage}
          pbeatAsOfLabel={asOf.label}
          rows={rows}
          sectors={sectors}
          livePrices={livePrices}
          liveGeneratedAt={liveGeneratedAt}
          liveStatus={liveStatus}
        />
      ) : null}
      {subTab === "rankings" ? (
        <RankingsBlock
          rows={rows}
          livePrices={livePrices}
          effectiveDate={payload.effective_date}
          pbeatAsOfLabel={asOf.label}
        />
      ) : null}
      {subTab === "screener" ? (
        <ScreenerBlock
          rows={rows}
          sectors={sectors}
          livePrices={livePrices}
          pbeatAsOfLabel={asOf.label}
        />
      ) : null}
      {subTab === "detail" ? (
        <DetailBlock
          rows={rows}
          pools={pools}
          livePrices={livePrices}
          pbeatAsOfLabel={asOf.label}
          pbeatRanked={payload.c78q_ranked}
        />
      ) : null}

      <footer className={styles.footer}>
        <span>Effective date: {payload.effective_date}</span>
        <span>P(beat) as of: {asOf.label}</span>
        <span>Artifact generated: {timestamp(payload.generated_at)}</span>
        <span>Live quote failure never changes classifier coverage.</span>
      </footer>
    </div>
  );
}

// ── Overview: the full sortable classifier universe ──────────────────────────
function OverviewBlock({
  coverage,
  pbeatAsOfLabel,
  rows,
  sectors,
  livePrices,
  liveGeneratedAt,
  liveStatus,
}: {
  coverage: ProlepsisCoverage;
  pbeatAsOfLabel: string;
  rows: ProlepsisRow[];
  sectors: string[];
  livePrices: Record<string, number>;
  liveGeneratedAt: string | null;
  liveStatus: "loading" | "available" | "unavailable";
}) {
  const [query, setQuery] = useState("");
  const [sector, setSector] = useState("all");
  const [minimumPosterior, setMinimumPosterior] = useState(0);
  const [rankingFilter, setRankingFilter] = useState<RankingFilter>("all");
  const [sort, setSort] = useState<SortState>({ key: "rank", direction: "asc" });
  const [visible, setVisible] = useState(PAGE_SIZE);

  const filteredRows = useMemo(() => {
    const normalizedQuery = query.trim().toUpperCase();
    const matches = rows.filter((row) => {
      if (
        normalizedQuery &&
        !row.ticker.includes(normalizedQuery) &&
        !(row.sector ?? "").toUpperCase().includes(normalizedQuery)
      ) {
        return false;
      }
      if (sector !== "all" && sectorLabel(row.sector) !== sector) return false;
      // A row without P(beat) passes only while the minimum is zero.
      if (minimumPosterior > 0 && (row.c78q_post === null || row.c78q_post < minimumPosterior)) {
        return false;
      }
      if (rankingFilter === "ranked" && row.pred_12m_rank === null) return false;
      if (rankingFilter === "unranked" && row.pred_12m_rank !== null) return false;
      return true;
    });
    return sortRows(matches, sort, livePrices);
  }, [livePrices, minimumPosterior, query, rankingFilter, rows, sector, sort]);

  function updateSort(key: SortKey) {
    setSort((current) =>
      current.key === key
        ? { key, direction: current.direction === "asc" ? "desc" : "asc" }
        : {
            key,
            direction: ["rank", "ticker", "sector"].includes(key) ? "asc" : "desc",
          },
    );
    setVisible(PAGE_SIZE);
  }

  function resetControls() {
    setQuery("");
    setSector("all");
    setMinimumPosterior(0);
    setRankingFilter("all");
    setSort({ key: "rank", direction: "asc" });
    setVisible(PAGE_SIZE);
  }

  const liveCount = Object.keys(livePrices).length;

  return (
    <>
      <section className={styles.controls} aria-labelledby="prolepsis-controls">
        <div className={styles.controlHeading}>
          <div>
            <p className={styles.eyebrow}>FILTER / SORT / VERIFY</p>
            <h2 id="prolepsis-controls">Interrogate the complete classifier universe</h2>
          </div>
          <button type="button" onClick={resetControls}>
            Reset controls
          </button>
        </div>
        <form onSubmit={(event) => event.preventDefault()} className={styles.controlGrid}>
          <label>
            <span>Search ticker or sector</span>
            <input
              type="search"
              value={query}
              placeholder="Try NVDA or Healthcare"
              onChange={(event) => {
                setQuery(event.target.value);
                setVisible(PAGE_SIZE);
              }}
            />
          </label>
          <label>
            <span>Sector</span>
            <select
              value={sector}
              onChange={(event) => {
                setSector(event.target.value);
                setVisible(PAGE_SIZE);
              }}
            >
              <option value="all">All sectors</option>
              {sectors.map((value) => (
                <option value={value} key={value}>
                  {value}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span>Minimum P(beat): {(minimumPosterior * 100).toFixed(0)}%</span>
            <input
              type="range"
              min="0"
              max="1"
              step="0.05"
              value={minimumPosterior}
              onChange={(event) => {
                setMinimumPosterior(Number.parseFloat(event.target.value));
                setVisible(PAGE_SIZE);
              }}
            />
          </label>
          <label>
            <span>12-month ranking</span>
            <select
              value={rankingFilter}
              onChange={(event) => {
                setRankingFilter(event.target.value as RankingFilter);
                setVisible(PAGE_SIZE);
              }}
            >
              <option value="all">All classifier rows</option>
              <option value="ranked">Ranked</option>
              <option value="unranked">Not ranked</option>
            </select>
          </label>
        </form>
      </section>

      <section className={styles.results} aria-labelledby="prolepsis-results">
        <div className={styles.resultsHeading}>
          <div>
            <p className={styles.eyebrow}>MATCHING ROWS</p>
            <h2 id="prolepsis-results">{filteredRows.length.toLocaleString("en-US")} securities</h2>
          </div>
          <div className={styles.quoteStatus} role="status" aria-live="polite" aria-atomic="true">
            <strong>
              {liveStatus === "loading"
                ? "Loading live quotes"
                : liveStatus === "available"
                  ? `${liveCount} live prices`
                  : "Live quotes unavailable"}
            </strong>
            <span>
              {liveStatus === "available"
                ? `Overlay for up to ${LIVE_QUOTE_LIMIT} names by P(beat) rank · ${timestamp(liveGeneratedAt)}`
                : "As-of prices remain visible; model rows are never removed by quote failure."}
            </span>
          </div>
        </div>

        <p className={styles.noteLine}>
          {count(coverage.withRanking)} of {count(coverage.total)} names carry a 12-month ranking
          and {count(coverage.withPbeat)} carry P(beat) (as of {pbeatAsOfLabel}). A missing value
          shows “—” and sorts last.
        </p>

        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <caption className={styles.srOnly}>
              Sortable full-universe Prolepsis P(beat) and 12-month ML ranking table
            </caption>
            <thead>
              <tr>
                <th scope="col">
                  <SortButton
                    label="P(beat) rank"
                    sortKey="rank"
                    active={sort}
                    onChange={updateSort}
                  />
                </th>
                <th scope="col">
                  <SortButton
                    label="Security"
                    sortKey="ticker"
                    active={sort}
                    onChange={updateSort}
                  />
                </th>
                <th scope="col">
                  <SortButton label="Sector" sortKey="sector" active={sort} onChange={updateSort} />
                </th>
                <th scope="col" title={PBEAT_DEFINITION}>
                  <SortButton
                    label="P(beat)"
                    sortKey="posterior"
                    active={sort}
                    onChange={updateSort}
                  />
                  <small>as of {pbeatAsOfLabel}</small>
                </th>
                <th scope="col">
                  <SortButton label="Price" sortKey="price" active={sort} onChange={updateSort} />
                </th>
                <th scope="col">Price source</th>
                <th scope="col" title={RANKING_EXPLAINER}>
                  <SortButton
                    label="ML percentile (12mo)"
                    sortKey="mlPercentile"
                    active={sort}
                    onChange={updateSort}
                  />
                </th>
              </tr>
            </thead>
            <tbody>
              {filteredRows.slice(0, visible).map((row) => {
                const livePrice = livePrices[row.ticker];
                const displayedPrice = livePrice ?? row.price;
                const priceSource =
                  livePrice !== undefined ? "live" : row.price !== null ? "as_of" : "unavailable";
                return (
                  <tr key={row.ticker}>
                    <td className={styles.number}>{count(row.c78q_rank)}</td>
                    <td>
                      <TickerLink ticker={row.ticker} />
                    </td>
                    <td>{sectorLabel(row.sector)}</td>
                    <td className={styles.number}>
                      <PosteriorCell post={row.c78q_post} />
                    </td>
                    <td className={styles.number}>{money(displayedPrice)}</td>
                    <td>
                      {priceSource === "unavailable" ? (
                        <span className={styles.mute}>—</span>
                      ) : (
                        <>
                          <span
                            className={`${styles.sourceBadge} ${styles[`source_${priceSource}`]}`}
                          >
                            {priceSource === "live" ? "live" : "as of"}
                          </span>
                          <small>
                            {priceSource === "live" ? timestamp(liveGeneratedAt) : "published file"}
                          </small>
                        </>
                      )}
                    </td>
                    <td>
                      <PercentileCell rank={row.pred_12m_rank} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {visible < filteredRows.length ? (
          <button
            type="button"
            className={styles.more}
            onClick={() => setVisible((current) => current + PAGE_SIZE)}
          >
            Show 100 more
          </button>
        ) : null}
      </section>
    </>
  );
}

// ── Shared compact ranking table (Rankings + Screener) ───────────────────────
function PredTable({
  rows,
  livePrices,
  pbeatAsOfLabel,
  startRank = 1,
}: {
  rows: ProlepsisRow[];
  livePrices: Record<string, number>;
  pbeatAsOfLabel: string;
  startRank?: number;
}) {
  if (!rows.length) return <p className={styles.mute}>No rows.</p>;
  return (
    <div className={styles.miniTableWrap}>
      <table className={styles.miniTable}>
        <thead>
          <tr>
            <th scope="col">#</th>
            <th scope="col">Ticker</th>
            <th scope="col">Sector</th>
            <th scope="col">Price</th>
            <th scope="col" title={RANKING_EXPLAINER}>
              ML percentile (12mo)
            </th>
            <th scope="col" title={PBEAT_DEFINITION}>
              P(beat)
              <small>as of {pbeatAsOfLabel}</small>
            </th>
            <th scope="col">RSI14</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => {
            const livePrice = livePrices[row.ticker];
            const displayedPrice = livePrice ?? row.price;
            return (
              <tr key={row.ticker}>
                <td className={styles.number}>{startRank + index}</td>
                <td>
                  <TickerLink ticker={row.ticker} />
                </td>
                <td>{sectorLabel(row.sector)}</td>
                <td className={styles.number}>
                  {money(displayedPrice)}
                  {displayedPrice !== null ? (
                    <span className={styles.priceTag}>
                      {livePrice !== undefined ? "live" : "asof"}
                    </span>
                  ) : null}
                </td>
                <td>
                  <PercentileCell rank={row.pred_12m_rank} />
                </td>
                <td className={styles.number}>
                  <PosteriorCell post={row.c78q_post} digits={0} />
                </td>
                <td className={styles.number}>{row.rsi14 !== null ? row.rsi14.toFixed(0) : "—"}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

// ── Rankings: top/bottom of the 12-month percentile ranking ──────────────────
function RankingsBlock({
  rows,
  livePrices,
  effectiveDate,
  pbeatAsOfLabel,
}: {
  rows: ProlepsisRow[];
  livePrices: Record<string, number>;
  effectiveDate: string;
  pbeatAsOfLabel: string;
}) {
  const [shown, setShown] = useState(25);

  const ranked = useMemo(() => {
    const valid = rows.filter((row) => row.pred_12m_rank !== null);
    return [...valid].sort((left, right) => right.pred_12m_rank! - left.pred_12m_rank!);
  }, [rows]);

  const top = ranked.slice(0, shown);
  const bottom = ranked.slice(-shown).reverse();

  return (
    <section className={styles.results} aria-label="12-month ML rankings">
      <div className={styles.toggleRow}>
        <span className={styles.mute}>Show:</span>
        {[10, 25, 50].map((value) => (
          <button
            type="button"
            key={value}
            className={styles.pill}
            aria-pressed={shown === value}
            onClick={() => setShown(value)}
          >
            {value}
          </button>
        ))}
      </div>

      <div className={styles.card}>
        <h3>Top {shown} — 12-Month ML Ranking</h3>
        <p className={styles.cardSub}>
          Highest-ranked names as of {effectiveDate}. {RANKING_EXPLAINER}
        </p>
        <PredTable rows={top} livePrices={livePrices} pbeatAsOfLabel={pbeatAsOfLabel} />
      </div>

      <div className={styles.card}>
        <h3>Bottom {shown} — 12-Month ML Ranking</h3>
        <p className={styles.cardSub}>Lowest-ranked names in the universe.</p>
        <PredTable rows={bottom} livePrices={livePrices} pbeatAsOfLabel={pbeatAsOfLabel} />
      </div>
    </section>
  );
}

// ── Screener: filter by sector + minimum percentile ──────────────────────────
function ScreenerBlock({
  rows,
  sectors,
  livePrices,
  pbeatAsOfLabel,
}: {
  rows: ProlepsisRow[];
  sectors: string[];
  livePrices: Record<string, number>;
  pbeatAsOfLabel: string;
}) {
  const [sector, setSector] = useState("All");
  const [minPct, setMinPct] = useState(50);

  const filtered = useMemo(() => {
    return rows
      .filter((row) => row.pred_12m_rank !== null)
      .filter((row) => sector === "All" || sectorLabel(row.sector) === sector)
      .filter((row) => row.pred_12m_rank! * 100 >= minPct)
      .sort((left, right) => right.pred_12m_rank! - left.pred_12m_rank!);
  }, [minPct, rows, sector]);

  return (
    <section className={styles.results} aria-label="Ranking screener">
      <div className={styles.card}>
        <h3>Ranking Screener</h3>
        <p className={styles.cardSub}>
          Filter the ranked universe by sector and minimum 12-month ML percentile.{" "}
          {RANKING_EXPLAINER}
        </p>
        <div className={styles.screenerBar}>
          <label className={styles.lightControl}>
            <span>Sector</span>
            <select value={sector} onChange={(event) => setSector(event.target.value)}>
              <option value="All">All</option>
              {sectors.map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </select>
          </label>
          <label className={styles.lightControl}>
            <span>Min percentile: {minPct}</span>
            <input
              type="range"
              min="0"
              max="99"
              step="1"
              value={minPct}
              onChange={(event) => setMinPct(Number.parseInt(event.target.value, 10))}
            />
          </label>
          <div className={styles.matchMetric}>
            <span>Matches</span>
            <strong>{filtered.length.toLocaleString("en-US")}</strong>
          </div>
        </div>
      </div>

      <div className={styles.card}>
        <h3>{filtered.length.toLocaleString("en-US")} matches</h3>
        <p className={styles.cardSub}>
          {sector} · 12-month ML percentile ≥ {minPct}
        </p>
        <PredTable
          rows={filtered.slice(0, SCREENER_RENDER_CAP)}
          livePrices={livePrices}
          pbeatAsOfLabel={pbeatAsOfLabel}
        />
        {filtered.length > SCREENER_RENDER_CAP ? (
          <p className={styles.mute}>
            Showing top {SCREENER_RENDER_CAP} of {filtered.length.toLocaleString("en-US")}.
          </p>
        ) : null}
      </div>
    </section>
  );
}

// ── Stream Detail: per-ticker stream breakdown ───────────────────────────────
function DetailBlock({
  rows,
  pools,
  livePrices,
  pbeatAsOfLabel,
  pbeatRanked,
}: {
  rows: ProlepsisRow[];
  pools: ReadonlyMap<string, readonly number[]>;
  livePrices: Record<string, number>;
  pbeatAsOfLabel: string;
  pbeatRanked: number | null;
}) {
  const [ticker, setTicker] = useState(
    () => rows.find((row) => row.pred_12m_rank !== null)?.ticker ?? rows[0]?.ticker ?? "",
  );
  const row = useMemo(() => rows.find((candidate) => candidate.ticker === ticker), [rows, ticker]);

  const streamRows = useMemo(
    () => (row === undefined ? [] : streamBreakdown(row, pools)),
    [pools, row],
  );

  const displayedPrice = row === undefined ? null : (livePrices[row.ticker] ?? row.price);

  return (
    <section className={styles.results} aria-label="Per-stream breakdown">
      <div className={styles.card}>
        <h3>Per-Stream Breakdown</h3>
        <p className={styles.cardSub}>
          Each active stream's z-scored signal and where its 12-month output ranks among the same
          stream's outputs across the universe. Stream outputs are model-internal (return-space
          units, mechanically compressed), so only their ranking is shown — never a return.
        </p>

        <label className={`${styles.lightControl} ${styles.tickerPicker}`}>
          <span>Ticker</span>
          <input
            list="prolepsis-tickers"
            value={ticker}
            onChange={(event) => setTicker(event.target.value.toUpperCase())}
            placeholder="e.g. AAPL"
          />
          <datalist id="prolepsis-tickers">
            {rows.map((candidate) => (
              <option key={candidate.ticker} value={candidate.ticker} />
            ))}
          </datalist>
        </label>

        {row === undefined ? (
          <p className={styles.mute}>Ticker not in universe.</p>
        ) : (
          <>
            <dl className={styles.tiles}>
              <div className={styles.tile}>
                <dt>Price</dt>
                <dd>{money(displayedPrice)}</dd>
              </div>
              <div className={styles.tile}>
                <dt>ML percentile (12mo)</dt>
                <dd>
                  <PercentileCell rank={row.pred_12m_rank} />
                  <small>relative ranking, not expected return</small>
                </dd>
              </div>
              <div className={styles.tile} title={PBEAT_DEFINITION}>
                <dt>P(beat), next 21 trading days</dt>
                <dd>
                  <PosteriorCell post={row.c78q_post} />
                  <small>
                    rank {count(row.c78q_rank)}
                    {pbeatRanked !== null ? ` of ${count(pbeatRanked)}` : ""} · top-22% odds · as of{" "}
                    {pbeatAsOfLabel}
                  </small>
                </dd>
              </div>
              <div className={styles.tile}>
                <dt>Streams active</dt>
                <dd>{row.n_active !== null ? Math.round(row.n_active) : "—"}</dd>
              </div>
              <div className={styles.tile}>
                <dt>RSI14</dt>
                <dd>{row.rsi14 !== null ? row.rsi14.toFixed(0) : "—"}</dd>
              </div>
              <div className={styles.tile}>
                <dt>RSI2</dt>
                <dd>{row.rsi2 !== null ? row.rsi2.toFixed(0) : "—"}</dd>
              </div>
            </dl>

            {streamRows.length === 0 ? (
              <p className={styles.mute}>No stream diagnostics for this name.</p>
            ) : (
              <div className={styles.miniTableWrap}>
                <table className={styles.miniTable}>
                  <thead>
                    <tr>
                      <th scope="col">Stream</th>
                      <th scope="col">Signal (z)</th>
                      <th scope="col" title={RANKING_EXPLAINER}>
                        Stream 12-mo percentile
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {streamRows.map((stream) => (
                      <tr key={stream.stream}>
                        <td className={styles.streamId}>{stream.stream}</td>
                        <td
                          className={`${styles.number} ${
                            stream.signal >= 0 ? styles.posText : styles.negText
                          }`}
                        >
                          {stream.signal.toFixed(3)}
                        </td>
                        <td>
                          <PercentileCell rank={stream.percentile} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            <dl className={`${styles.tiles} ${styles.tilesFour}`}>
              <div className={styles.tile}>
                <dt>5d return</dt>
                <dd>{signedPercent(row.ret_5d)}</dd>
              </div>
              <div className={styles.tile}>
                <dt>21d return</dt>
                <dd>{signedPercent(row.ret_21d)}</dd>
              </div>
              <div className={styles.tile}>
                <dt>63d return</dt>
                <dd>{signedPercent(row.ret_63d)}</dd>
              </div>
              <div className={styles.tile}>
                <dt>252d return</dt>
                <dd>{signedPercent(row.ret_252d)}</dd>
              </div>
            </dl>
          </>
        )}
      </div>
    </section>
  );
}
