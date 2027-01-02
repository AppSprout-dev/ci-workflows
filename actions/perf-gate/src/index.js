"use strict";

const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const core = require("../../../lib/action");
const {
  parseShell,
  parseNonNegativeInt,
  parsePositiveInt,
} = require("../../../lib/validate");
const { errorMessage } = require("../../../lib/errors");

/**
 * @param {unknown} text
 * @returns {number}
 */
function parseNumber(text) {
  const lines = String(text || "")
    .trim()
    .split(/\r?\n/)
    .filter(Boolean);
  if (!lines.length) {
    throw new Error("command produced no output");
  }
  const last = lines[lines.length - 1].trim();
  let payload;
  try {
    payload = JSON.parse(last);
  } catch (_err) {
    payload = undefined;
  }
  if (payload && typeof payload === "object") {
    for (const key of ["median_ms", "value", "ms", "elapsed_ms"]) {
      if (payload[key] != null) {
        const parsed = finiteNumber(payload[key]);
        if (parsed == null) {
          throw new Error(`could not parse a finite number from ${key}: ${JSON.stringify(payload[key])}`);
        }
        return parsed;
      }
    }
  }
  const value = finiteNumber(last);
  if (value == null) {
    throw new Error(`could not parse a number from command output: ${last}`);
  }
  return value;
}

/**
 * @param {unknown} raw
 * @returns {number | null}
 */
function finiteNumber(raw) {
  if (typeof raw === "number") {
    return Number.isFinite(raw) ? raw : null;
  }
  if (typeof raw !== "string" || !/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(raw.trim())) {
    return null;
  }
  const value = Number(raw.trim());
  return Number.isFinite(value) ? value : null;
}

/**
 * @param {string} command
 * @param {string} shell
 * @returns {number}
 */
function runCommand(command, shell) {
  let result;
  if (shell === "pwsh") {
    result = spawnSync("pwsh", ["-NoProfile", "-Command", command], {
      encoding: "utf8",
    });
  } else {
    result = spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", command], { encoding: "utf8" });
  }
  const output = `${result.stdout || ""}${result.stderr || ""}`;
  if (result.status !== 0) {
    throw new Error(`command failed with exit ${result.status}: ${command}\n${output.slice(-2000)}`);
  }
  return parseNumber(result.stdout || "");
}

/**
 * @param {number[]} values
 * @returns {number}
 */
function median(values) {
  const ordered = [...values].sort((a, b) => a - b);
  const mid = Math.floor(ordered.length / 2);
  if (ordered.length % 2 === 0) {
    return (ordered[mid - 1] + ordered[mid]) / 2;
  }
  return ordered[mid];
}

/**
 * @param {number[]} values
 * @param {number} pct
 * @returns {number}
 */
function percentile(values, pct) {
  const ordered = [...values].sort((a, b) => a - b);
  if (ordered.length === 1) {
    return ordered[0];
  }
  const rank = (ordered.length - 1) * pct;
  const low = Math.floor(rank);
  const high = Math.min(low + 1, ordered.length - 1);
  const weight = rank - low;
  return ordered[low] * (1 - weight) + ordered[high] * weight;
}

/**
 * @param {number[]} values
 * @returns {number}
 */
function mean(values) {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

/**
 * @param {unknown} raw
 * @param {string} name
 * @returns {number | null}
 */
function parseLimit(raw, name) {
  const text = String(raw || "").trim();
  if (!text) {
    return null;
  }
  const value = finiteNumber(text);
  if (value == null) {
    throw new Error(`perf-gate: ${name} is not a finite number: ${text}`);
  }
  return value;
}

/**
 * @param {unknown} maxMedianRaw
 * @param {unknown} maxRatioRaw
 */
function requireLimits(maxMedianRaw, maxRatioRaw) {
  const maxMedian = parseLimit(maxMedianRaw, "max-median-ms");
  const maxRatio = parseLimit(maxRatioRaw, "max-ratio");
  if (maxMedian == null && maxRatio == null) {
    throw new Error(
      "perf-gate: set max-median-ms or max-ratio; refusing to pass with no limit",
    );
  }
  return { maxMedian, maxRatio };
}

async function run() {
  const perfCommand = core.getInput("perf-command", { required: true });
  const referenceCommand = core.getInput("reference-command", { required: true });
  const repeats = parsePositiveInt(core.getInput("repeats") || "200", "repeats", 200);
  const warmup = parseNonNegativeInt(core.getInput("warmup") || "12", "warmup", 12);
  const shell = parseShell(core.getInput("shell") || "bash", "shell");
  const workdir = core.getInput("working-directory") || ".";
  const reportPath = core.getInput("report-path");
  const { maxMedian, maxRatio } = requireLimits(
    core.getInput("max-median-ms"),
    core.getInput("max-ratio"),
  );

  const previous = process.cwd();
  process.chdir(workdir);
  try {
    core.info(`perf-gate: warmup=${warmup} repeats=${repeats}`);
    for (let i = 0; i < warmup; i += 1) {
      runCommand(perfCommand, shell);
    }
    const samples = [];
    for (let i = 0; i < repeats; i += 1) {
      samples.push(runCommand(perfCommand, shell));
    }
    const refRepeats = Math.max(5, Math.min(repeats, 20));
    const referenceSamples = [];
    for (let i = 0; i < refRepeats; i += 1) {
      referenceSamples.push(runCommand(referenceCommand, shell));
    }

    const medianMs = median(samples);
    const p95Ms = percentile(samples, 0.95);
    const meanMs = mean(samples);
    const referenceMs = median(referenceSamples);
    if (!(referenceMs > 0)) {
      throw new Error("reference workload median must be > 0");
    }
    const ratio = medianMs / referenceMs;
    if (![medianMs, p95Ms, meanMs, referenceMs, ratio].every(Number.isFinite)) {
      throw new Error("perf-gate: computed statistics are not finite numbers");
    }
    const failures = [];
    if (maxMedian != null && !(medianMs <= maxMedian)) {
      failures.push(`median_ms ${medianMs} exceeded max_median_ms ${maxMedian}`);
    }
    if (maxRatio != null && !(ratio <= maxRatio)) {
      failures.push(
        `ratio_vs_reference ${ratio} exceeded max_ratio ${maxRatio} (median_ms=${medianMs}, reference_ms=${referenceMs})`,
      );
    }

    const report = {
      repeats,
      warmup,
      median_ms: medianMs,
      p95_ms: p95Ms,
      mean_ms: meanMs,
      reference_ms: referenceMs,
      ratio_vs_reference: ratio,
      max_median_ms: maxMedian,
      max_ratio: maxRatio,
      passed: failures.length === 0,
      failures,
    };
    core.info(JSON.stringify(report, null, 2));
    if (reportPath) {
      fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
    }
    await core.summary
      .addHeading("Perf gate", 2)
      .addList([
        `repeats: ${repeats}`,
        `warmup: ${warmup}`,
        `median_ms: ${medianMs}`,
        `p95_ms: ${p95Ms}`,
        `mean_ms: ${meanMs}`,
        `reference_ms: ${referenceMs}`,
        `ratio_vs_reference: ${ratio}`,
        failures.length ? "result: FAIL" : "result: PASS",
        ...failures,
      ])
      .write();
    if (failures.length) {
      for (const item of failures) {
        core.error(`perf-gate FAIL: ${item}`);
      }
      core.setFailed(failures.join("; "));
    } else {
      core.info("perf-gate: PASS");
    }
  } finally {
    process.chdir(previous);
  }
}

if (require.main === module) {
  run().catch((err) => core.setFailed(errorMessage(err)));
}

module.exports = { parseNumber, median, percentile, parseLimit, requireLimits };
