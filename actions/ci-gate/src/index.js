"use strict";

const core = require("../../../lib/action");
const { errorMessage } = require("../../../lib/errors");
const { parseBoolean, parseCanonical, parseZeroWorkGuard } = require("../../../lib/validate");
const { shadowProof } = require("../../../lib/evidence-shadow");
const { loadWorkCounts } = require("../../../lib/counts");
const {
  evaluateZeroWork,
  loadAllowFile,
  parseZeroWorkJobs,
  utcToday,
} = require("../../../lib/zero-work");

/**
 * @typedef {{ result?: string, outputs?: Record<string, unknown> }} NeedJob
 * @typedef {Record<string, NeedJob>} Needs
 * @typedef {{ lint?: string, test?: string, build?: string, buildBeforeTest?: boolean, [job: string]: string | boolean | undefined }} Commands
 * @typedef {{ job: string, result: string, verdict: string, reason: string }} GateRow
 */

const ALWAYS_REQUIRED = ["changes", "docs"];
const HEAVY_JOBS = ["lint", "test", "build"];

/**
 * @param {unknown} value
 * @param {string} [name]
 * @returns {boolean}
 */
function truthy(value, name) {
  return parseBoolean(value, name || "fail-closed", { defaultValue: false });
}

/**
 * @param {Needs} needs
 * @param {string} name
 * @returns {string}
 */
function jobResult(needs, name) {
  const job = needs[name] || {};
  return String(job.result || "");
}

/**
 * @param {Needs} needs
 * @param {string} job
 * @param {string} key
 * @returns {string}
 */
function jobOutput(needs, job, key) {
  const outputs = ((needs[job] || {}).outputs) || {};
  const value = outputs[key];
  return value == null ? "" : String(value);
}

/**
 * @param {unknown} raw
 * @returns {string[]}
 */
function parseRequiredJobs(raw) {
  const text = String(raw || "").trim();
  if (!text) {
    return [];
  }
  if (text.startsWith("[")) {
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch (err) {
      throw new Error(`required-jobs is not valid JSON: ${errorMessage(err)}`);
    }
    if (!Array.isArray(parsed)) {
      throw new Error("required-jobs JSON must be an array of job ids");
    }
    return parsed.map((item) => String(item).trim()).filter(Boolean);
  }
  return text
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

/**
 * @param {{ commands?: Commands, lint?: string, test?: string, build?: string, buildBeforeTest?: unknown, requiredJobs?: unknown, failClosed?: unknown, requireAllNeeds?: unknown, zeroWorkGuard?: unknown, zeroWorkJobs?: unknown, workCounts?: Record<string, unknown>, allowJobs?: unknown, today?: string } | null | undefined} options
 */
function normalizeOptions(options) {
  if (!options) {
    return {
      commands: { lint: "", test: "", build: "", buildBeforeTest: false },
      requiredJobs: [],
      failClosed: false,
      requireAllNeeds: false,
      zeroWorkGuard: "off",
      zeroWorkJobs: [],
      workCounts: {},
      allowJobs: [],
      today: utcToday(),
    };
  }
  const source = options.commands || {
    lint: options.lint || "",
    test: options.test || "",
    build: options.build || "",
    buildBeforeTest: options.buildBeforeTest,
  };
  const commands = {
    lint: source.lint || "",
    test: source.test || "",
    build: source.build || "",
    buildBeforeTest: truthy(source.buildBeforeTest, "build-before-test"),
  };
  return {
    commands,
    requiredJobs: Array.isArray(options.requiredJobs)
      ? /** @type {unknown[]} */ (options.requiredJobs).map((item) => String(item).trim()).filter(Boolean)
      : parseRequiredJobs(options.requiredJobs),
    failClosed: truthy(options.failClosed, "fail-closed"),
    requireAllNeeds: truthy(options.requireAllNeeds, "require-all-needs"),
    zeroWorkGuard: parseZeroWorkGuard(options.zeroWorkGuard),
    zeroWorkJobs: Array.isArray(options.zeroWorkJobs)
      ? options.zeroWorkJobs.map((item) => String(item).trim()).filter(Boolean)
      : parseZeroWorkJobs(options.zeroWorkJobs),
    workCounts: options.workCounts && typeof options.workCounts === "object" ? options.workCounts : {},
    allowJobs: Array.isArray(options.allowJobs) ? options.allowJobs : [],
    today: utcToday(options.today),
  };
}

/**
 * @param {Needs} needs
 * @param {string[]} requiredJobs
 * @param {boolean} requireAllNeeds
 */
function evaluateFailClosed(needs, requiredJobs, requireAllNeeds) {
  const needed = Object.keys(needs || {});
  const jobs = requiredJobs.length ? requiredJobs : needed;
  /** @type {GateRow[]} */
  const rows = [];
  let failed = false;

  if (!jobs.length) {
    return {
      ok: false,
      rows: [
        {
          job: "(none)",
          result: "(missing)",
          verdict: "FAIL",
          reason: "fail-closed mode has no required jobs",
        },
      ],
      runHeavy: "",
      docsOnly: "",
      mode: "fail-closed",
    };
  }

  if (requireAllNeeds) {
    const requiredSet = new Set(jobs);
    for (const name of needed) {
      if (!requiredSet.has(name)) {
        failed = true;
        rows.push({
          job: name,
          result: jobResult(needs, name) || "(missing)",
          verdict: "FAIL",
          reason: "require-all-needs: job is in needs but missing from required-jobs",
        });
      }
    }
    for (const name of jobs) {
      if (!needed.includes(name)) {
        failed = true;
        rows.push({
          job: name,
          result: "(missing)",
          verdict: "FAIL",
          reason: "require-all-needs: listed job is missing from needs",
        });
      }
    }
  }

  for (const job of jobs) {
    const result = jobResult(needs, job);
    const ok = result === "success";
    if (!ok) {
      failed = true;
    }
    let reason = "required job succeeded";
    if (!result) {
      reason = "result missing";
    } else if (result !== "success") {
      reason = `fail-closed: result is ${result}`;
    }
    rows.push({ job, result: result || "(missing)", verdict: ok ? "pass" : "FAIL", reason });
  }

  return { ok: !failed, rows, runHeavy: "", docsOnly: "", mode: "fail-closed" };
}

/**
 * @param {Needs} needs
 * @param {Commands} commands
 */
function evaluateFastGate(needs, commands) {
  const runHeavy = jobOutput(needs, "changes", "run_heavy");
  const docsOnly = jobOutput(needs, "changes", "docs_only");
  /** @type {GateRow[]} */
  const rows = [];
  let failed = false;

  /**
   * @param {string} job
   * @param {string} result
   * @param {boolean} ok
   * @param {string} reason
   */
  const add = (job, result, ok, reason) => {
    if (!ok) {
      failed = true;
    }
    rows.push({ job, result: result || "(missing)", verdict: ok ? "pass" : "FAIL", reason });
  };

  for (const job of ALWAYS_REQUIRED) {
    const result = jobResult(needs, job);
    if (result === "success") {
      add(job, result, true, "required job succeeded");
    } else if (!result) {
      add(job, result, false, "result missing");
    } else {
      const staticCheck = job === "changes" ? jobOutput(needs, "changes", "static_check") : "";
      if (job === "changes" && (staticCheck === "fail" || staticCheck === "error")) {
        add(job, result, false, `heavy jobs skipped because static-check ${staticCheck}`);
      } else {
        add(job, result, false, `required job result is ${result}`);
      }
    }
  }

  for (const job of HEAVY_JOBS) {
    const result = jobResult(needs, job);
    const configured = Boolean(String(commands[job] || "").trim());
    if (!configured) {
      if (result === "skipped" || result === "success" || result === "") {
        add(job, result || "skipped", true, `skipped: no ${job} command configured`);
      } else {
        add(job, result, false, `result is ${result}`);
      }
      continue;
    }
    if (result === "success") {
      add(job, result, true, "succeeded");
    } else if (result === "skipped" && runHeavy === "false") {
      add(job, result, true, "skipped: changes.outputs.run_heavy=false (docs-only)");
    } else if (result === "skipped") {
      add(
        job,
        result,
        false,
        `skipped without a docs-only decision (run_heavy=${runHeavy || "missing"})`,
      );
    } else if (!result) {
      add(job, result, false, "result missing");
    } else {
      add(job, result, false, `result is ${result}`);
    }
  }

  const buildBeforeTest = Boolean(commands.buildBeforeTest);
  if (Object.prototype.hasOwnProperty.call(needs, "test-after-build") || buildBeforeTest) {
    const after = jobResult(needs, "test-after-build");
    const original = jobResult(needs, "test");
    if (buildBeforeTest) {
      if (after === "success") {
        add("test-after-build", after, true, "succeeded after build");
      } else if (after === "skipped" && runHeavy === "false") {
        add("test-after-build", after, true, "skipped: changes.outputs.run_heavy=false (docs-only)");
      } else {
        add("test-after-build", after, false, `build-before-test requires test-after-build success; result is ${after || "missing"}`);
      }
      const testRow = rows.find((row) => row.job === "test");
      if (testRow && original === "skipped") {
        testRow.verdict = "pass";
        testRow.reason = "skipped: build-before-test selected test-after-build";
        failed = rows.some((row) => row.verdict === "FAIL");
      }
    } else if (after && after !== "skipped") {
      add("test-after-build", after, after === "success", after === "success" ? "succeeded" : `result is ${after}`);
    } else if (after === "skipped") {
      add("test-after-build", after, true, "skipped: build-before-test is false");
    }
  }

  const known = new Set([...ALWAYS_REQUIRED, ...HEAVY_JOBS, "test-after-build"]);
  for (const job of Object.keys(needs || {})) {
    if (known.has(job)) {
      continue;
    }
    const result = jobResult(needs, job);
    add(
      job,
      result,
      result === "success",
      result === "success"
        ? "succeeded (job outside the fast-gate contract)"
        : `job outside the fast-gate contract must succeed; result is ${result || "missing"}. Use required-jobs to choose which jobs gate`,
    );
  }

  return { ok: !failed, rows, runHeavy, docsOnly, mode: "fast-gate" };
}

/**
 * A report that contains failures fails the gate in every mode, whatever the
 * job's exit status and whatever the zero-work guard or allow file says.
 *
 * @param {{ ok: boolean, rows: GateRow[] }} result
 * @param {Needs} needs
 * @param {Record<string, unknown>} workCounts
 */
function rejectReportedFailures(result, needs, workCounts) {
  const jobs = new Set([...Object.keys(needs), ...Object.keys(workCounts)]);
  for (const job of jobs) {
    const count = /** @type {{ failed?: unknown } | undefined} */ (workCounts[job]);
    const values = [count ? count.failed : null, jobOutput(needs, job, "report_failures")];
    let failed = 0;
    let invalid = "";
    for (const value of values) {
      if (value == null || value === "") {
        continue;
      }
      const text = String(value);
      if (!/^[0-9]+$/.test(text)) {
        invalid = text;
        continue;
      }
      failed = Math.max(failed, Number(text));
    }
    if (!failed && !invalid) {
      continue;
    }
    result.ok = false;
    result.rows.push({
      job,
      result: jobResult(needs, job) || "(missing)",
      verdict: "FAIL",
      reason: invalid
        ? `report-failures: unreadable failure count ${JSON.stringify(invalid)}`
        : `report-failures: test report contains ${failed} failure(s)`,
    });
  }
}

/**
 * @param {Needs} needs
 * @param {unknown} options
 */
function evaluate(needs, options) {
  const normalized = normalizeOptions(
    options && typeof options === "object" ? /** @type {Parameters<typeof normalizeOptions>[0]} */ (options) : null,
  );
  /** @type {{ ok: boolean, rows: GateRow[], runHeavy: string, docsOnly: string, mode: string, zeroWork?: ReturnType<typeof evaluateZeroWork> }} */
  let result;
  if (normalized.failClosed || normalized.requiredJobs.length) {
    const required = normalized.requiredJobs.length
      ? normalized.requiredJobs
      : Object.keys(needs || {});
    result = evaluateFailClosed(needs, required, normalized.requireAllNeeds);
  } else if (normalized.requireAllNeeds) {
    result = evaluateFailClosed(needs, Object.keys(needs || {}), true);
  } else {
    result = evaluateFastGate(needs, normalized.commands);
  }
  rejectReportedFailures(result, needs || {}, normalized.workCounts);
  if (normalized.zeroWorkGuard === "off") {
    return result;
  }
  const zeroWork = evaluateZeroWork({
    needs,
    commands: normalized.commands,
    mode: normalized.zeroWorkGuard,
    guardedJobs: normalized.zeroWorkJobs,
    workCounts: /** @type {Record<string, import("../../../lib/counts").WorkCount>} */ (normalized.workCounts),
    allowJobs: /** @type {{ job: string, reason: string, expires: string | null }[]} */ (normalized.allowJobs),
    today: normalized.today,
    skipEmptyTestCommand: result.mode === "fast-gate",
  });
  result.rows = result.rows.concat(zeroWork.rows);
  result.zeroWork = zeroWork;
  if (zeroWork.failed) {
    result.ok = false;
  }
  return result;
}

/**
 * @param {{ rows: GateRow[], mode: string, runHeavy: string, docsOnly: string, ok: boolean, zeroWork?: { mode: string, guardedJobs: string[], records: Record<string, { verdict: string, status: string, executed: number | null, reason?: string }> } }} result
 * @returns {string}
 */
function render(result) {
  const lines = ["| job | result | verdict | reason |", "| --- | --- | --- | --- |"];
  for (const row of result.rows) {
    lines.push(`| ${row.job} | ${row.result} | ${row.verdict} | ${row.reason} |`);
  }
  lines.push("");
  if (result.mode === "fail-closed") {
    lines.push("mode: fail-closed (success is required; skip and cancel fail the gate)");
  } else {
    lines.push(
      `changes outputs: run_heavy=${result.runHeavy || "(missing)"} docs_only=${result.docsOnly || "(missing)"}`,
    );
  }
  if (result.zeroWork && result.zeroWork.mode !== "off") {
    lines.push(`zero-work-guard: ${result.zeroWork.mode}`);
    for (const job of result.zeroWork.guardedJobs) {
      const record = result.zeroWork.records[job];
      if (record) {
        lines.push(
          `zero-work ${job}: verdict=${record.verdict} status=${record.status} executed=${
            record.executed == null ? "null" : record.executed
          }${record.reason ? ` (${record.reason})` : ""}`,
        );
      }
    }
  }
  lines.push(result.ok ? "ci-gate: PASS" : "ci-gate: FAIL");
  if (!result.ok) {
    lines.push("Failed checks:");
    for (const row of result.rows) {
      if (row.verdict === "FAIL") {
        lines.push(`- ${row.job}: result=${row.result}; ${row.reason}`);
      }
    }
  }
  return lines.join("\n");
}

async function run() {
  const raw = core.getInput("needs-json", { required: true });
  let needs;
  try {
    needs = JSON.parse(raw);
  } catch (err) {
    throw new Error(`needs-json is not valid JSON: ${errorMessage(err)}`);
  }
  const zeroWorkGuard = parseZeroWorkGuard(core.getInput("zero-work-guard"));
  const workCountDir = core.getInput("work-count-dir");
  const allowPath = core.getInput("zero-work-allow-file") || ".ci/zero-work-allow.json";
  const allow = zeroWorkGuard === "off" ? { jobs: [] } : loadAllowFile(allowPath);
  const result = evaluate(needs, {
    commands: {
      lint: core.getInput("lint-command"),
      test: core.getInput("test-command"),
      build: core.getInput("build-command"),
      buildBeforeTest: core.getInput("build-before-test"),
    },
    requiredJobs: core.getInput("required-jobs"),
    failClosed: core.getInput("fail-closed"),
    requireAllNeeds: core.getInput("require-all-needs"),
    zeroWorkGuard,
    zeroWorkJobs: core.getInput("zero-work-jobs"),
    workCounts: loadWorkCounts(workCountDir),
    allowJobs: allow.jobs,
  });
  const evidenceMode = parseCanonical(core.getRawInput("evidence"), "evidence", parseZeroWorkGuard, { allowEmpty: true });
  if (evidenceMode !== "off") {
    let agrees = false;
    try {
      const buildBeforeTest = parseBoolean(core.getInput("build-before-test") || "false", "build-before-test", { defaultValue: false });
      const testJob = buildBeforeTest ? "test-after-build" : "test";
      const guarded = result.zeroWork && result.zeroWork.records[testJob];
      const proof = shadowProof({
        needs,
        commands: { lint: core.getInput("lint-command"), test: core.getInput("test-command"), build: core.getInput("build-command"), buildBeforeTest },
        requireWork: zeroWorkGuard === "enforce" && !(guarded && guarded.verdict === "opted-out"),
        workCounts: loadWorkCounts(workCountDir),
        commit: process.env.GITHUB_SHA || "",
        run: `${process.env.GITHUB_REPOSITORY || ""}/${process.env.GITHUB_RUN_ID || "local"}`,
        attempt: Number(process.env.GITHUB_RUN_ATTEMPT) || 1,
        now: Date.now(),
      });
      agrees = (proof.verdict === "pass") === result.ok;
      core.info(`evidence: ${proof.verdict} (${agrees ? "agrees with" : "DISAGREES with"} ci-gate)`);
      core.info(JSON.stringify(proof));
      if (evidenceMode === "enforce" && proof.verdict !== "pass") {
        result.ok = false;
      }
    } catch (err) {
      core.info(`evidence: could not evaluate: ${errorMessage(err)}`);
    }
    if (evidenceMode === "enforce" && !agrees) {
      result.ok = false;
    }
  }
  const text = render(result);
  core.info(text);
  await core.summary.addHeading("ci-gate", 2).addRaw(`${text}\n`).write();
  if (!result.ok) {
    core.setFailed("ci-gate: FAIL");
  }
}

if (require.main === module) {
  run().catch((err) => core.setFailed(errorMessage(err)));
}

module.exports = { evaluate, render, parseRequiredJobs };
