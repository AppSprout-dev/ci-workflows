"use strict";

const fs = require("node:fs");
const { parseZeroWorkGuard } = require("./validate");
const { isZeroWork } = require("./counts");
const { errorMessage } = require("./errors");
const { stripBom } = require("./junit");

const ALLOW_KEYS = new Set(["jobs"]);
const ENTRY_KEYS = new Set(["job", "reason", "expires"]);

/**
 * @typedef {import("./counts").WorkCount} WorkCount
 * @typedef {{ job: string, reason: string, expires: string | null }} AllowEntry
 * @typedef {{ job: string, result: string, verdict: string, reason: string }} GateRow
 * @typedef {{
 *   kind: string,
 *   source: string,
 *   executed: number | null,
 *   skipped: number | null,
 *   files_checked: number | null,
 *   status: string,
 *   guard: string,
 *   verdict: string,
 *   reason?: string
 * }} WorkRecord
 */

/**
 * @param {unknown} value
 * @param {string} label
 * @param {Set<string>} allowed
 */
function assertKnownKeys(value, label, allowed) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${label} must be an object`);
  }
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) {
      throw new Error(`${label} has unknown key ${JSON.stringify(key)}`);
    }
  }
}

/**
 * @param {unknown} raw
 * @returns {string[]}
 */
function parseZeroWorkJobs(raw) {
  const text = String(raw || "").trim();
  if (!text) {
    return [];
  }
  if (text.startsWith("[")) {
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch (err) {
      throw new Error(`zero-work-jobs is not valid JSON: ${errorMessage(err)}`);
    }
    if (!Array.isArray(parsed)) {
      throw new Error("zero-work-jobs JSON must be an array of job ids");
    }
    return parsed.map((item) => String(item).trim()).filter(Boolean);
  }
  return text
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

/**
 * @param {unknown} raw
 * @returns {{ jobs: AllowEntry[] }}
 */
function parseAllowFile(raw) {
  let parsed;
  try {
    parsed = JSON.parse(stripBom(raw));
  } catch (err) {
    throw new Error(`zero-work allow file is not valid JSON: ${errorMessage(err)}`);
  }
  assertKnownKeys(parsed, "zero-work allow file", ALLOW_KEYS);
  const jobs = /** @type {{ jobs?: unknown }} */ (parsed).jobs;
  if (!Array.isArray(jobs)) {
    throw new Error("zero-work allow file jobs must be an array");
  }
  /** @type {AllowEntry[]} */
  const out = [];
  for (const [index, rawEntry] of jobs.entries()) {
    assertKnownKeys(rawEntry, `zero-work allow file jobs[${index}]`, ENTRY_KEYS);
    const entry = /** @type {{ job?: unknown, reason?: unknown, expires?: unknown }} */ (rawEntry);
    const job = String(entry.job || "").trim();
    const reason = String(entry.reason || "").trim();
    if (!job) {
      throw new Error(`zero-work allow file jobs[${index}] is missing job`);
    }
    if (!reason) {
      throw new Error(`zero-work allow file jobs[${index}] needs a reason`);
    }
    let expires = null;
    if (entry.expires != null && String(entry.expires).trim()) {
      expires = String(entry.expires).trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(expires)) {
        throw new Error(`zero-work allow file jobs[${index}] expires must be YYYY-MM-DD`);
      }
    }
    out.push({ job, reason, expires });
  }
  return { jobs: out };
}

/**
 * @param {string} filePath
 * @returns {{ jobs: AllowEntry[] }}
 */
function loadAllowFile(filePath) {
  if (!filePath || !fs.existsSync(filePath)) {
    return { jobs: [] };
  }
  return parseAllowFile(fs.readFileSync(filePath, "utf8"));
}

/**
 * @param {AllowEntry | undefined} entry
 * @param {string} today
 * @returns {boolean}
 */
function allowActive(entry, today) {
  if (!entry) {
    return false;
  }
  if (!entry.expires) {
    return true;
  }
  return entry.expires >= today;
}

/**
 * @param {string} [today]
 * @returns {string}
 */
function utcToday(today) {
  if (today) {
    return today;
  }
  return new Date().toISOString().slice(0, 10);
}

/**
 * @param {Record<string, { result?: string, outputs?: Record<string, unknown> }>} needs
 * @returns {boolean}
 */
function docsOnlySkip(needs) {
  const outputs = ((needs.changes || {}).outputs) || {};
  return String(outputs.run_heavy || "") === "false";
}

/**
 * @param {Record<string, { result?: string }>} needs
 * @returns {boolean}
 */
function changesFailed(needs) {
  const result = String(((needs.changes || {}).result) || "");
  return Boolean(result) && result !== "success";
}

/**
 * @param {WorkCount | undefined} count
 * @param {string} guard
 * @param {string} verdict
 * @param {string} [reason]
 * @returns {WorkRecord}
 */
function recordFrom(count, guard, verdict, reason) {
  return {
    kind: count ? count.kind : "tests",
    source: count ? count.source : "none",
    executed: count ? count.executed : null,
    skipped: count ? count.skipped : null,
    files_checked: count ? count.files_checked : null,
    status: count ? count.status : "no-report",
    guard,
    verdict,
    reason,
  };
}

/**
 * @param {{
 *   needs: Record<string, { result?: string, outputs?: Record<string, unknown> }>,
 *   commands?: { test?: string, lint?: string, build?: string },
 *   mode: string,
 *   guardedJobs: string[],
 *   workCounts: Record<string, WorkCount>,
 *   allowJobs: AllowEntry[],
 *   today: string,
 *   skipEmptyTestCommand?: boolean
 * }} input
 */
function evaluateZeroWork(input) {
  const mode = parseZeroWorkGuard(input.mode);
  /** @type {GateRow[]} */
  const rows = [];
  /** @type {Record<string, WorkRecord>} */
  const records = {};
  /** @type {string[]} */
  const failedJobs = [];
  if (mode === "off") {
    return { mode, guardedJobs: [], failedJobs, rows, records, failed: false };
  }

  const needs = input.needs || {};
  const counts = input.workCounts || {};
  const listed = input.guardedJobs || [];
  const allowByJob = new Map((input.allowJobs || []).map((entry) => [entry.job, entry]));
  const skipHeavy = docsOnlySkip(needs) || changesFailed(needs);
  const commandsProvided = Boolean(input.commands);
  const testCommand = String(((input.commands || {}).test) || "").trim();

  if (!listed.length) {
    const reason = "zero-work: expected jobs are empty or unspecified";
    if (mode === "enforce") {
      rows.push({
        job: "zero-work-jobs",
        result: "(missing)",
        verdict: "FAIL",
        reason,
      });
      failedJobs.push("zero-work-jobs");
      return { mode, guardedJobs: [], failedJobs, rows, records, failed: true };
    }
    rows.push({
      job: "zero-work-jobs",
      result: "(missing)",
      verdict: "warn",
      reason: `${reason} (report mode)`,
    });
    return { mode, guardedJobs: [], failedJobs, rows, records, failed: false };
  }

  const guardedJobs = listed;

  for (const job of guardedJobs) {
    const result = String(((needs[job] || {}).result) || "");
    const count = counts[job];
    if (
      input.skipEmptyTestCommand &&
      (job === "test" || job === "test-after-build") &&
      commandsProvided &&
      !testCommand
    ) {
      records[job] = recordFrom(count, mode, "not-applicable", "no test command configured");
      rows.push({
        job,
        result: result || "skipped",
        verdict: "pass",
        reason: "zero-work: not applicable; no test command configured",
      });
      continue;
    }
    if (skipHeavy && (result === "skipped" || result === "")) {
      const why = docsOnlySkip(needs) ? "docs-only" : "changes failed";
      records[job] = recordFrom(count, mode, "not-applicable", why);
      rows.push({
        job,
        result: result || "skipped",
        verdict: "pass",
        reason: `zero-work: not-applicable (${why})`,
      });
      continue;
    }

    const allow = allowByJob.get(job);
    if (allow && allowActive(allow, input.today)) {
      records[job] = recordFrom(count, mode, "opted-out", allow.reason);
      rows.push({
        job,
        result: result || "(missing)",
        verdict: "pass",
        reason: `zero-work: opted-out (${allow.reason})`,
      });
      continue;
    }

    if (result === "failure" || result === "cancelled") {
      records[job] = recordFrom(count, mode, "ok", "job already failed");
      continue;
    }

    /** @type {string | null} */
    let problem = null;
    /** @type {string} */
    let verdict = "ok";
    if (result === "skipped") {
      problem = `zero-work: ${job} was skipped`;
      verdict = "no-report";
    } else if (!count) {
      problem = `zero-work: ${job} uploaded no count file`;
      verdict = "no-report";
    } else if (count.status === "error") {
      problem = `zero-work: ${job} count status is error`;
      verdict = "no-report";
    } else if (count.status === "no-report") {
      problem = `zero-work: ${job} reported no count`;
      verdict = "no-report";
    } else if (
      count.status !== "counted" ||
      (count.kind === "files" ? count.files_checked == null : count.executed == null)
    ) {
      problem = `zero-work: ${job} count is missing`;
      verdict = "no-report";
    } else if (isZeroWork(count)) {
      const amount = count.kind === "files" ? count.files_checked : count.executed;
      problem = `zero-work: ${job} executed ${amount}`;
      verdict = "zero-work";
    }

    const expired = Boolean(allow && !allowActive(allow, input.today));
    records[job] = recordFrom(
      count,
      mode,
      problem ? (mode === "report" ? "would-fail" : verdict) : "ok",
      problem || (expired ? "opt-out expired" : "counted work"),
    );

    if (!problem) {
      rows.push({
        job,
        result: result || "success",
        verdict: "pass",
        reason: `zero-work: executed ${count && count.kind === "files" ? count.files_checked : count && count.executed}`,
      });
      continue;
    }

    const reason = expired ? `${problem}; opt-out expired` : problem;
    if (mode === "report") {
      rows.push({
        job,
        result: result || "success",
        verdict: "warn",
        reason: `${reason} (report mode)`,
      });
      continue;
    }

    failedJobs.push(job);
    rows.push({
      job,
      result: result || "success",
      verdict: "FAIL",
      reason,
    });
  }

  return {
    mode,
    guardedJobs,
    failedJobs,
    rows,
    records,
    failed: failedJobs.length > 0,
  };
}

module.exports = {
  parseAllowFile,
  loadAllowFile,
  evaluateZeroWork,
  parseZeroWorkJobs,
  utcToday,
};
