// Point-in-time V2 observation ingestion (roadmap: replace the preserved
// snapshot input with scheduled live-source ingestion).
//
// Fetches the current V2 universe partitions from the commit-pinned bulk data
// repository (bradleygpt/akribeia-data via jsDelivr — the same delivery path
// the V2 application uses) plus the matching bake metadata, validates them
// against each other, and writes one receipted observation into
// data/observations/current/ together with an updated pipeline recipe at
// data/preview/vertical-slice-build.json.
//
// The same pinned akribeia-data commit also carries V2's mlpred.json (the 12-month ML
// ranking and P(beat) the Prolepsis page shows). It is fetched the same way, verified against
// the manifest's digest, and written byte-for-byte to apps/dashboard/public/data/mlpred.json,
// so the page's predictions move with every refresh (2026-12-18: the page served a one-off
// July handoff file until then, because nothing rebuilt it).
//
// Source of the bake metadata: one V2 source commit (--v2-commit). The nightly
// bake commits public/data/meta.json and public/data/freshness_manifest.json to
// bradleygpt/quant-dashboard-pro-v2, and the manifest's `blob` block names the
// akribeia-data commit V2 serves plus every universe file's SHA-256. Reading
// both from that one commit binds meta, data commit and bytes together; each
// partition must hash to the manifest's digest. This replaced reading meta.json
// from the deployed V2 app, which returns HTTP 402 DEPLOYMENT_DISABLED since
// 2026-10-14 and failed every scheduled refresh from then on.
//
// No new upstream data: when all three universe partitions and mlpred.json are byte-identical
// to the active observation's, nothing is ingested. A later bake date gets a "no new upstream data"
// record under data/evidence/upstream-stalls/ (it adds nothing to the prospective count);
// the same date again is "already-observed". stdout's JSON names the disposition.
//
// Fail-closed: any fetch failure, shape mismatch, commit or digest mismatch
// between the V2 manifest and the universe files or mlpred.json, or stale generated_at
// aborts without touching the observation directory, the recipe or mlpred.json.
//
// The immutable V2-to-V3 parity fixtures under data/reference/v2-baseline are
// never modified by this script.
//
// Usage: node scripts/ingest-v2-observation.node.mjs --v2-commit <quant-dashboard-pro-v2-sha>
//   [<akribeia-data-commit-sha>]   (optional; must equal the V2 manifest's pin)
//   [--max-age-hours 48]
// Legacy explicit form (no manifest binding):
//   node scripts/ingest-v2-observation.node.mjs <akribeia-data-commit-sha> --meta-url <url>

import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { CLOCK_SKEW_HOURS, parseGeneratedAt } from "./v2-generated-at.mjs";

const FLOORS = [0, 1, 10];
const RECIPE_PATH = "data/preview/vertical-slice-build.json";
const OBS_DIR = "data/observations/current";
const STAGE_DIR = "data/observations/.staging";
const STALL_DIR = "data/evidence/upstream-stalls";
const PUBLIC_STALL_DIR = "apps/dashboard/public/data/evidence/upstream-stalls";
const MLPRED_NAME = "mlpred.json";
const MLPRED_PATH = "apps/dashboard/public/data/mlpred.json";
const STALL_PROJECTION_PATH = "apps/dashboard/app/generated/active-upstream-stalls.json";

const V2_REPOSITORY = "bradleygpt/quant-dashboard-pro-v2";
const BULK_DATA_REPOSITORY = "bradleygpt/akribeia-data";

const args = process.argv.slice(2);
const FLAGS = ["--v2-commit", "--meta-url", "--max-age-hours"];
const flag = (name) => {
  const index = args.indexOf(name);
  return index === -1 ? undefined : args[index + 1];
};
const flagValueIndexes = new Set(
  FLAGS.map((name) => args.indexOf(name)).flatMap((index) => (index === -1 ? [] : [index + 1])),
);
const positional = args.filter((a, index) => !FLAGS.includes(a) && !flagValueIndexes.has(index));
const usage = () => {
  process.stderr.write(
    "usage: ingest-v2-observation.node.mjs --v2-commit <sha> [<akribeia-data-commit-sha>]\n" +
      "   or: ingest-v2-observation.node.mjs <akribeia-data-commit-sha> --meta-url <url>\n",
  );
  process.exit(2);
};
const v2Commit = flag("--v2-commit");
const explicitDataCommit = positional.find((a) => /^[0-9a-f]{7,40}$/.test(a));
if (v2Commit !== undefined && !/^[0-9a-f]{40}$/.test(v2Commit)) usage();
if (v2Commit === undefined && (!explicitDataCommit || flag("--meta-url") === undefined)) usage();
const maxAgeHours = Number(flag("--max-age-hours") ?? 48);

const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");
const v2RawUrl = (path) => `https://raw.githubusercontent.com/${V2_REPOSITORY}/${v2Commit}/${path}`;

// Retries 403, 429, 5xx and network errors with doubling waits (15 s .. 240 s, ~8 min in all,
// inside the job's 45 min). The nightly dispatches the refresh seconds after it pushes a new
// akribeia-data commit, and jsDelivr answers a commit that new with HTTP 403 "Package size
// exceeded the configured limit of 50 MB" for several minutes before serving it (2026-11-03:
// run 41588626913 fetched 31 s after the push and failed; the same URL served 200 within the
// hour). A 404 is a real miss and fails at once.
const FETCH_ATTEMPTS = Number(process.env.INGEST_FETCH_ATTEMPTS ?? 6);
const FETCH_RETRY_BASE_MS = Number(process.env.INGEST_FETCH_RETRY_BASE_MS ?? 15_000);
const retryable = (status) => status === 403 || status === 429 || status >= 500;

async function fetchBytes(url) {
  for (let attempt = 1; ; attempt++) {
    let res;
    let failure;
    try {
      res = await globalThis.fetch(url, { redirect: "follow" });
    } catch (error) {
      failure = String(error?.message ?? error);
    }
    if (res?.ok) return Buffer.from(await res.arrayBuffer());
    if (res) {
      failure = `HTTP ${res.status}`;
      if (!retryable(res.status)) throw new Error(`fetch ${url} -> ${failure}`);
    }
    if (attempt >= FETCH_ATTEMPTS) {
      throw new Error(`fetch ${url} -> ${failure} (after ${attempt} attempts)`);
    }
    const waitMs = FETCH_RETRY_BASE_MS * 2 ** (attempt - 1);
    process.stderr.write(`fetch ${url} -> ${failure}; retrying in ${waitMs / 1000}s\n`);
    await sleep(waitMs);
  }
}

// The bulk-data pin V2 serves at this commit, with each universe file's digest.
let blob = null;
if (v2Commit !== undefined) {
  const manifest = JSON.parse(
    (await fetchBytes(v2RawUrl("public/data/freshness_manifest.json"))).toString("utf8"),
  );
  blob = manifest.blob;
  if (!blob || !/^[0-9a-f]{40}$/.test(blob.commit_sha ?? "") || typeof blob.files !== "object") {
    throw new Error(`V2 ${v2Commit} freshness_manifest.json has no usable blob pin`);
  }
  if (explicitDataCommit && !blob.commit_sha.startsWith(explicitDataCommit)) {
    throw new Error(
      `akribeia-data ${explicitDataCommit} is not the commit V2 ${v2Commit} serves (${blob.commit_sha})`,
    );
  }
}
const dataCommit = blob?.commit_sha ?? explicitDataCommit;
const metaUrl = flag("--meta-url") ?? v2RawUrl("public/data/meta.json");

const retrievedAt = new Date();
const files = {};

// ---- fetch ------------------------------------------------------------------
const metaBytes = await fetchBytes(metaUrl);
const meta = JSON.parse(metaBytes.toString("utf8"));
if (!meta.generated_at || !meta.source_commit) {
  throw new Error("meta.json missing generated_at/source_commit");
}
const observedAt = parseGeneratedAt(meta.generated_at);
const ageHours = (retrievedAt.getTime() - observedAt.getTime()) / 3_600_000;
if (ageHours < -CLOCK_SKEW_HOURS || ageHours > maxAgeHours) {
  throw new Error(
    `meta.generated_at ${meta.generated_at} is ${ageHours.toFixed(1)}h old; policy allows ${maxAgeHours}h`,
  );
}

for (const floor of FLOORS) {
  const name = `universe_floor${floor}.json`;
  const url = `https://cdn.jsdelivr.net/gh/${BULK_DATA_REPOSITORY}@${dataCommit}/data/${name}`;
  const bytes = await fetchBytes(url);
  const pinned = blob?.files?.[name];
  if (blob && (!pinned || sha256(bytes) !== pinned.sha256)) {
    throw new Error(`${name} does not match the SHA-256 V2 ${v2Commit} pins for it`);
  }
  if (blob && !/^\d{4}-\d{2}-\d{2}$/.test(pinned.as_of ?? "")) {
    throw new Error(`V2 ${v2Commit} records no as_of data date for ${name}`);
  }
  const parsed = JSON.parse(bytes.toString("utf8"));
  if (!parsed.meta || typeof parsed.meta.floor !== "number" || parsed.meta.floor !== floor) {
    throw new Error(`universe_floor${floor}.json shape mismatch (meta.floor)`);
  }
  if (!Array.isArray(parsed.rows) || parsed.rows.length < 100) {
    throw new Error(`universe_floor${floor}.json has implausible row count`);
  }
  if (parsed.meta.n_total !== parsed.rows.length) {
    throw new Error(`universe_floor${floor}.json metadata total mismatch`);
  }
  files[`universe_floor${floor}.json`] = {
    bytes,
    url,
    rows: parsed.rows.length,
    stocks: parsed.meta.n_stocks,
    etfs: parsed.meta.n_etf,
    asOf: pinned?.as_of ?? null,
  };
}

// ---- mlpred.json (Prolepsis) -------------------------------------------------
// Only with --v2-commit: the manifest's digest is what makes the bytes trustworthy. The
// bytes are kept exactly as fetched; the checks below only refuse a file the page cannot read.
let mlpred = null;
if (blob) {
  const url = `https://cdn.jsdelivr.net/gh/${BULK_DATA_REPOSITORY}@${dataCommit}/data/${MLPRED_NAME}`;
  const pinned = blob.files[MLPRED_NAME];
  if (!pinned || !/^[0-9a-f]{64}$/.test(pinned.sha256 ?? "")) {
    throw new Error(`V2 ${v2Commit} pins no SHA-256 for ${MLPRED_NAME}`);
  }
  const bytes = await fetchBytes(url);
  if (sha256(bytes) !== pinned.sha256) {
    throw new Error(`${MLPRED_NAME} does not match the SHA-256 V2 ${v2Commit} pins for it`);
  }
  const parsed = JSON.parse(bytes.toString("utf8"));
  if (!/^\d{4}-\d{2}-\d{2}$/.test(parsed?.effective_date ?? "")) {
    throw new Error(`${MLPRED_NAME} has no effective_date`);
  }
  if (!Array.isArray(parsed.rows) || parsed.rows.length === 0 || parsed.n !== parsed.rows.length) {
    throw new Error(`${MLPRED_NAME} row count does not match its n`);
  }
  mlpred = {
    bytes,
    url,
    rows: parsed.rows.length,
    effectiveDate: parsed.effective_date,
    pbeatAsOf: typeof parsed.c78q_as_of === "string" ? parsed.c78q_as_of : null,
    pbeatRows: parsed.rows.filter((row) => typeof row?.c78q_post === "number").length,
    asOf: pinned.as_of ?? null,
  };
}

// The universe files and meta must describe the same bake: every partition's
// row set is produced in the same nightly chain that stamps meta.generated_at.
// The bulk repo carries no per-file commit stamp, so the receipt binds the
// akribeia-data commit, the meta source_commit, and both timestamps together.
// With --v2-commit the V2 manifest's per-file as_of is recorded beside each
// digest. observed_at (and the build id's date) stays the observation run date,
// meta.generated_at; data_as_of is the files' own data date -- the OLDEST
// partition's as_of -- and is what freshness is measured from downstream.
// The ingest's own --max-age-hours check stays on the run: it guards against
// ingesting from a stalled V2 bake, and on a Monday the newest market data is
// legitimately Friday's.
const asOfDates = Object.values(files).map((f) => f.asOf);
const dataAsOf = blob ? `${asOfDates.toSorted()[0]}T00:00:00Z` : undefined;

// ---- no new upstream data ---------------------------------------------------
// Owner decision 2026-10-20 (audit E3): when every universe partition is byte-identical
// to the active observation's, a later bake date is not a new observation. Nothing is
// ingested; a "no new upstream data" record is written instead so the stall stays visible.
// It adds nothing to the prospective count or the maturity gates (no build, no ledger date).
// mlpred.json counts as upstream data too (2026-12-18): a new predictions/P(beat) publish over
// unchanged universe files is ingested, so the page refreshes. An active observation recorded
// before mlpred.json was ingested has no mlpred digest, so its first refresh ingests.
const readJsonIfPresent = async (path) => {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw error;
  }
};
const activeProvenance = await readJsonIfPresent(resolve(OBS_DIR, "provenance.json"));
const universeSha256 = Object.fromEntries(
  Object.entries(files).map(([name, f]) => [name, sha256(f.bytes)]),
);
const mlpredSha256 = mlpred === null ? null : sha256(mlpred.bytes);
const upstreamUnchanged =
  activeProvenance !== null &&
  Object.entries(universeSha256).every(
    ([name, digest]) => activeProvenance.files?.[name]?.sha256 === digest,
  ) &&
  // The legacy form reads no manifest, so it cannot see mlpred.json and compares the universe only.
  (mlpred === null || activeProvenance.mlpred?.sha256 === mlpredSha256);
if (upstreamUnchanged) {
  const observationDate = observedAt.toISOString().slice(0, 10);
  const activeDate = String(activeProvenance.observed_at).slice(0, 10);
  if (observationDate <= activeDate) {
    // the same bake (or an older one) again: already observed, nothing to record
    process.stdout.write(
      JSON.stringify({ ingested: false, disposition: "already-observed", observationDate }) + "\n",
    );
    process.exit(0);
  }
  const activeRecipe = JSON.parse(await readFile(RECIPE_PATH, "utf8"));
  const record = {
    recordSchemaVersion: "1.0.0",
    observationDate,
    recordedAt: retrievedAt.toISOString(),
    disposition: "no-new-upstream-data",
    countsTowardProspectiveHistory: false,
    v2Commit: v2Commit ?? null,
    v2SourceCommit: meta.source_commit,
    v2GeneratedAt: meta.generated_at,
    bulkDataCommit: dataCommit,
    dataAsOf: dataAsOf ?? null,
    universeSha256,
    unchangedSince: { observationDate: activeDate, buildId: activeRecipe.buildId },
    reason: `Every V2 universe partition${mlpred ? " and mlpred.json" : ""} is byte-identical to the ${activeDate} observation's. This date adds nothing to the prospective count or the maturity gates.`,
  };
  const stallPaths = [STALL_DIR, PUBLIC_STALL_DIR].map((dir) =>
    resolve(dir, `${observationDate}.json`),
  );
  // One record per date; a re-run on the same date keeps the first record.
  const existing = await readJsonIfPresent(stallPaths[0]);
  const stallRecord = existing ?? record;
  for (const path of stallPaths) {
    await mkdir(resolve(path, ".."), { recursive: true });
    await writeFile(path, JSON.stringify(stallRecord, null, 2) + "\n");
  }
  const stalls = [];
  for (const name of (await readdir(STALL_DIR)).filter((n) => n.endsWith(".json")).sort()) {
    stalls.push(JSON.parse(await readFile(resolve(STALL_DIR, name), "utf8")));
  }
  await mkdir(resolve(STALL_PROJECTION_PATH, ".."), { recursive: true });
  await writeFile(
    STALL_PROJECTION_PATH,
    JSON.stringify(
      { ledgerSchemaVersion: "1.0.0", stallDayCount: stalls.length, stalls },
      null,
      2,
    ) + "\n",
  );
  process.stdout.write(
    JSON.stringify({
      ingested: false,
      disposition: "no-new-upstream-data",
      observationDate,
      stallRecord: `${STALL_DIR}/${observationDate}.json`,
      recordDisposition: existing === null ? "recorded" : "already-recorded",
      unchangedSince: record.unchangedSince,
    }) + "\n",
  );
  process.exit(0);
}

// ---- stage, then atomically promote ----------------------------------------
await rm(STAGE_DIR, { recursive: true, force: true });
await mkdir(STAGE_DIR, { recursive: true });
for (const [name, f] of Object.entries(files)) {
  await writeFile(resolve(STAGE_DIR, name), f.bytes);
}
await writeFile(resolve(STAGE_DIR, "meta.json"), metaBytes);
if (mlpred) await writeFile(resolve(STAGE_DIR, MLPRED_NAME), mlpred.bytes);

const provenance = {
  kind: "v2-point-in-time-observation",
  retrieved_at: retrievedAt.toISOString(),
  observed_at: observedAt.toISOString(),
  bulk_data_repository: BULK_DATA_REPOSITORY,
  bulk_data_commit: dataCommit,
  delivery: "commit-pinned jsDelivr",
  meta_url: metaUrl,
  v2_source_commit: meta.source_commit,
  ...(dataAsOf ? { data_as_of: dataAsOf } : {}),
  ...(blob
    ? {
        v2_repository: V2_REPOSITORY,
        v2_commit: v2Commit,
        v2_blob_version: blob.version ?? null,
        v2_blob_published_at: blob.published_at ?? null,
      }
    : {}),
  files: Object.fromEntries(
    Object.entries(files).map(([name, f]) => [
      name,
      {
        sha256: sha256(f.bytes),
        bytes: f.bytes.length,
        rows: f.rows,
        stocks: f.stocks,
        etfs: f.etfs,
        url: f.url,
        ...(f.asOf ? { as_of: f.asOf } : {}),
      },
    ]),
  ),
  meta: { sha256: sha256(metaBytes), bytes: metaBytes.length },
  // Kept apart from `files` (the universe partitions every consumer iterates).
  ...(mlpred
    ? {
        mlpred: {
          path: MLPRED_PATH,
          sha256: mlpredSha256,
          bytes: mlpred.bytes.length,
          rows: mlpred.rows,
          effective_date: mlpred.effectiveDate,
          c78q_as_of: mlpred.pbeatAsOf,
          c78q_rows: mlpred.pbeatRows,
          url: mlpred.url,
          ...(mlpred.asOf ? { as_of: mlpred.asOf } : {}),
        },
      }
    : {}),
};
await writeFile(resolve(STAGE_DIR, "provenance.json"), JSON.stringify(provenance, null, 2) + "\n");

// mlpred.json is staged with the observation and moved out first: rename() over the old file
// replaces it in one step, so the page never reads a partial file.
if (mlpred) {
  await mkdir(resolve(MLPRED_PATH, ".."), { recursive: true });
  await rename(resolve(STAGE_DIR, MLPRED_NAME), MLPRED_PATH);
}
await rm(OBS_DIR, { recursive: true, force: true });
await rename(STAGE_DIR, OBS_DIR);

// ---- recipe -----------------------------------------------------------------
const stamp = observedAt.toISOString().slice(0, 10).replaceAll("-", "");
const sourceHash12 = provenance.files["universe_floor10.json"].sha256.slice(0, 12);
const previousRecipe = JSON.parse(await readFile(RECIPE_PATH, "utf8"));
// A legacy-form ingest must not inherit the previous observation's data date.
delete previousRecipe.dataAsOf;
// The model version every new build is made under. A change to a pillar, weight, component
// definition, missing-data policy, minimum coverage or normalization needs a new one
// (docs/evidence/MODEL_GOVERNANCE.md, "Change control").
//   v6: model 3.1.0 (ETFs not applicable, input-less pillars dropped), 2026-10-20.
//   v7: model 3.2.0 (the V2 bake's missing-data policy and Growth components), 2026-12-21.
const MODEL_VERSION = "3.2.0";
const recipe = {
  ...previousRecipe,
  modelVersion: MODEL_VERSION,
  buildId: `preview-${stamp}-pipeline-v7-${sourceHash12}`,
  evaluatedAt: retrievedAt.toISOString().replace(/\.\d{3}Z$/, "Z"),
  observedAt: observedAt.toISOString().replace(/\.\d{3}Z$/, "Z"),
  ...(dataAsOf ? { dataAsOf } : {}),
  sourcePath: `${OBS_DIR}/universe_floor10.json`,
  metadataPath: `${OBS_DIR}/meta.json`,
  sourceCommit: meta.source_commit,
};
await writeFile(RECIPE_PATH, JSON.stringify(recipe, null, 2) + "\n");

process.stdout.write(
  JSON.stringify(
    {
      ingested: true,
      disposition: "ingested",
      buildId: recipe.buildId,
      observedAt: recipe.observedAt,
      dataAsOf: recipe.dataAsOf ?? null,
      v2SourceCommit: meta.source_commit,
      bulkDataCommit: dataCommit,
      rows: Object.fromEntries(Object.entries(files).map(([n, f]) => [n, f.rows])),
      mlpred: mlpred
        ? {
            effectiveDate: mlpred.effectiveDate,
            pbeatAsOf: mlpred.pbeatAsOf,
            rows: mlpred.rows,
            pbeatRows: mlpred.pbeatRows,
          }
        : null,
    },
    null,
    2,
  ) + "\n",
);
