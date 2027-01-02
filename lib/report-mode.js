"use strict";

const fs = require("node:fs");
const { parseJunitFailedCases, parseJunitCounts, stripBom } = require("./junit");

/**
 * @param {string} value
 * @returns {string}
 */
function posix(value) {
  return String(value || "").replace(/\\/g, "/");
}

/**
 * @param {string} selected
 * @returns {string}
 */
function pytestModule(selected) {
  return posix(selected)
    .replace(/\.py$/i, "")
    .replace(/\//g, ".");
}

/**
 * @param {{ test_id: string | null, classname: string, name: string, file: string }} failure
 * @param {string[]} selected
 * @returns {boolean}
 */
function pytestFailureSelected(failure, selected) {
  const file = posix(failure.file);
  const classname = String(failure.classname || "");
  const testId = String(failure.test_id || "");
  for (const item of selected) {
    const rel = posix(item);
    const moduleName = pytestModule(rel);
    if (file && (file === rel || file.endsWith(`/${rel}`) || rel.endsWith(`/${file}`))) {
      return true;
    }
    if (classname === moduleName || classname.startsWith(`${moduleName}.`)) {
      return true;
    }
    if (testId === moduleName || testId.startsWith(`${moduleName}::`) || testId.startsWith(`${moduleName}.`)) {
      return true;
    }
  }
  return false;
}

/**
 * @param {{ test_id: string | null, classname: string, name: string, file: string }} failure
 * @param {string[]} selected
 * @returns {boolean}
 */
function cargoFailureSelected(failure, selected) {
  const haystack = [failure.classname, failure.name, failure.test_id, failure.file]
    .map((item) => String(item || ""))
    .join(" ");
  for (const crate of selected) {
    const name = String(crate || "");
    if (!name) {
      continue;
    }
    const token = new RegExp(`(?:^|[^A-Za-z0-9_])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:$|[^A-Za-z0-9_]|::)`);
    if (token.test(haystack) || haystack.startsWith(`${name}::`) || haystack === name) {
      return true;
    }
  }
  return false;
}

/**
 * Score a report-mode full suite against the selection enforce would have used.
 *
 * @param {{ mode?: string, selected?: unknown, language?: string }} selection
 * @param {string} junitPath
 * @returns {{ would_have_missed: boolean | null, missed_tests: string[], junit_status: string, ran: string, failures?: number | null }}
 */
function scoreWouldHaveMissed(selection, junitPath) {
  const ran = "full";
  if (!junitPath || !fs.existsSync(junitPath)) {
    return { would_have_missed: null, missed_tests: [], junit_status: "missing", ran };
  }
  let xml = "";
  try {
    xml = stripBom(fs.readFileSync(junitPath, "utf8"));
  } catch {
    return { would_have_missed: null, missed_tests: [], junit_status: "unreadable", ran };
  }
  if (!String(xml).trim()) {
    return { would_have_missed: null, missed_tests: [], junit_status: "empty", ran };
  }
  const mode = String((selection && selection.mode) || "full");
  const selectedRaw = selection && Array.isArray(selection.selected) ? selection.selected : [];
  const selected = selectedRaw.map((item) => String(item));
  if (mode !== "subset" || selected.length === 0) {
    return { would_have_missed: false, missed_tests: [], junit_status: "counted", ran, failures: parseJunitFailedCases(xml).length };
  }
  const language = String((selection && selection.language) || "pytest");
  const failures = parseJunitFailedCases(xml);
  const counts = parseJunitCounts(xml);
  if (counts.status !== "counted" || (counts.failed || 0) > failures.length) {
    // Failures that cannot be attributed to a test case cannot be scored.
    return { would_have_missed: null, missed_tests: [], junit_status: "unattributed", ran, failures: counts.failed };
  }
  /** @type {string[]} */
  const missed = [];
  for (const failure of failures) {
    const inside =
      language === "cargo" ? cargoFailureSelected(failure, selected) : pytestFailureSelected(failure, selected);
    if (!inside) {
      missed.push(failure.test_id || failure.name || failure.classname || "(unnamed failure)");
    }
  }
  return {
    would_have_missed: missed.length > 0,
    missed_tests: missed,
    junit_status: "counted",
    ran,
    failures: failures.length,
  };
}

/**
 * Report-mode reuse never skips. Enforce decisions stay on reuseDecision.
 *
 * @param {{ skip: boolean, outcome: string, reason: string, reused_from_run?: string }} decision
 * @returns {{ skip: boolean, outcome: string, reason: string, reused_from_run: string, would_reuse: boolean, prediction: string, reuse_mode: string }}
 */
function reportReuseLookup(decision) {
  const wouldReuse = Boolean(decision && decision.skip);
  const source = wouldReuse ? String(decision.reused_from_run || "") : "";
  return {
    skip: false,
    outcome: "ran",
    reason: wouldReuse
      ? `would reuse from run ${source || "(unknown)"}; report mode still runs the job`
      : `${decision.reason}; report mode still runs the job`,
    reused_from_run: source,
    would_reuse: wouldReuse,
    prediction: wouldReuse ? "would-reuse" : "would-run",
    reuse_mode: "report",
  };
}

/**
 * @param {{ would_reuse?: boolean, real_result?: string }} input
 * @returns {{ real_result: string, reuse_would_have_been_correct: boolean | null }}
 */
function scoreReuseMatch(input) {
  const real = String((input && input.real_result) || "").toLowerCase();
  const realResult = real === "success" ? "success" : real === "cancelled" ? "cancelled" : "failure";
  if (!input || !input.would_reuse || realResult === "cancelled") {
    return { real_result: realResult, reuse_would_have_been_correct: null };
  }
  return {
    real_result: realResult,
    reuse_would_have_been_correct: realResult === "success",
  };
}

module.exports = {
  scoreWouldHaveMissed,
  reportReuseLookup,
  scoreReuseMatch,
  pytestFailureSelected,
  cargoFailureSelected,
};
