"use strict";

// Aggregates report-mode selection scores into an escape rate.
//
// Only runs that both predicted a subset and had at least one failing test
// say anything about escapes. Full-suite predictions and green runs are
// counted separately and never dilute the rate.

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { walkFiles } = require("./io");

const MAX_ENTRIES = 2000;

/**
 * @typedef {{ id: string, at: string, outcome: "caught" | "escaped" | "green" | "full" | "unknown" }} Entry
 */

/**
 * @param {any} report
 * @returns {Entry["outcome"]}
 */
function classify(report) {
  if (!report || report.select_mode !== "report" || report.ran !== "full") {
    return "unknown";
  }
  if (report.mode !== "subset") {
    return "full";
  }
  if (report.would_have_missed === true) {
    return "escaped";
  }
  if (report.would_have_missed !== false) {
    return "unknown";
  }
  if (typeof report.failures === "number") {
    return report.failures > 0 ? "caught" : "green";
  }
  // Reports from v0.4 do not say whether anything failed.
  return "unknown";
}

/**
 * One-sided 95% Clopper-Pearson upper bound on a binomial rate.
 * @param {number} hits
 * @param {number} trials
 */
function upperBound(hits, trials) {
  if (trials <= 0 || hits >= trials) {
    return 1;
  }
  if (hits === 0) {
    return 1 - Math.pow(0.05, 1 / trials);
  }
  /** @param {number} p */
  const cdf = (p) => {
    let logTerm = trials * Math.log1p(-p);
    let sum = Math.exp(logTerm);
    for (let k = 1; k <= hits; k += 1) {
      logTerm += Math.log((trials - k + 1) / k) + Math.log(p) - Math.log1p(-p);
      sum += Math.exp(logTerm);
    }
    return sum;
  };
  let low = hits / trials;
  let high = 1;
  for (let i = 0; i < 60; i += 1) {
    const mid = (low + high) / 2;
    if (cdf(mid) > 0.05) {
      low = mid;
    } else {
      high = mid;
    }
  }
  return high;
}

/** @param {Entry[]} entries */
function summarize(entries) {
  /** @type {Record<string, number>} */
  const counts = { caught: 0, escaped: 0, green: 0, full: 0, unknown: 0 };
  for (const entry of entries) {
    counts[entry.outcome in counts ? entry.outcome : "unknown"] += 1;
  }
  const informative = counts.caught + counts.escaped;
  return {
    runs: entries.length,
    informative_runs: informative,
    escapes: counts.escaped,
    escape_rate: informative ? counts.escaped / informative : null,
    upper_bound_95: upperBound(counts.escaped, informative),
    green_runs: counts.green,
    full_suite_runs: counts.full,
    unknown_runs: counts.unknown,
  };
}

/**
 * @param {Entry[]} entries
 * @param {number | null} [limit]
 */
function aggregate(entries, limit) {
  const summary = summarize(entries);
  return { ...summary, max_escape_rate: limit == null ? null : limit, within_limit: limit == null ? null : summary.upper_bound_95 <= limit };
}

/** @param {ReturnType<typeof aggregate>} agg */
function describe(agg) {
  const pct = (/** @type {number} */ v) => `${(v * 100).toFixed(1)}%`;
  const rate = agg.escape_rate == null ? "n/a" : pct(agg.escape_rate);
  return `escape rate ${rate} (${agg.escapes} of ${agg.informative_runs} failing subset runs), 95% upper bound ${pct(agg.upper_bound_95)}; ${agg.runs} runs scored`;
}

/**
 * @param {string} dir
 * @param {string} repository
 */
function ledgerPath(dir, repository) {
  return path.join(dir, `${crypto.createHash("sha256").update(repository).digest("hex").slice(0, 16)}.jsonl`);
}

/**
 * @param {string} file
 * @returns {Entry[]}
 */
function readLedger(file) {
  if (!file || !fs.existsSync(file)) {
    return [];
  }
  /** @type {Map<string, Entry>} */
  const byId = new Map();
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    if (!line.trim()) {
      continue;
    }
    try {
      const entry = JSON.parse(line);
      if (entry && typeof entry.id === "string") {
        byId.set(entry.id, entry);
      }
    } catch {
      byId.set(`corrupt-${byId.size}`, { id: "corrupt", at: "", outcome: "unknown" });
    }
  }
  return [...byId.values()];
}

/**
 * @param {any} report
 * @param {string} fallbackId
 * @returns {Entry}
 */
function toEntry(report, fallbackId) {
  const id = report && report.run_id ? `${report.run_id}/${report.run_attempt || 1}/${report.job || ""}` : fallbackId;
  return { id, at: new Date().toISOString(), outcome: classify(report) };
}

/**
 * @param {string} file
 * @param {any} report
 */
function appendLedger(file, report) {
  const entry = toEntry(report, crypto.randomUUID());
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, `${JSON.stringify(entry)}\n`);
  const entries = readLedger(file);
  if (entries.length > MAX_ENTRIES) {
    const kept = entries.slice(-MAX_ENTRIES);
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, kept.map((item) => `${JSON.stringify(item)}\n`).join(""));
    fs.renameSync(tmp, file);
    return kept;
  }
  return entries;
}

/**
 * Collect scored reports from test-select.json or ci-summary.json files.
 * @param {string[]} inputs
 */
function collectReports(inputs) {
  /** @type {Map<string, Entry>} */
  const byId = new Map();
  for (const input of inputs) {
    const files = fs.statSync(input).isDirectory() ? walkFiles(input, (f) => /\.jsonl?$/.test(f)) : [input];
    for (const file of files) {
      if (file.endsWith(".jsonl")) {
        readLedger(file).forEach((entry, i) => byId.set(entry.id === "corrupt" ? `${file}#${i}` : entry.id, entry));
        continue;
      }
      let doc;
      try {
        doc = JSON.parse(fs.readFileSync(file, "utf8"));
      } catch {
        byId.set(file, { id: file, at: "", outcome: "unknown" });
        continue;
      }
      const report = doc && doc.test_selection ? { run_id: doc.run_id, run_attempt: doc.run_attempt, ...doc.test_selection } : doc;
      if (!report || !("would_have_missed" in report)) {
        continue;
      }
      const entry = toEntry(report, file);
      byId.set(entry.id, entry);
    }
  }
  return [...byId.values()];
}

module.exports = { classify, upperBound, aggregate, describe, ledgerPath, readLedger, appendLedger, collectReports };
