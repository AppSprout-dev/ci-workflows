/******/ (() => { // webpackBootstrap
/******/ 	"use strict";
/******/ 	var __webpack_modules__ = ({

/***/ 186
(module, __unused_webpack_exports, __nccwpck_require__) {



const core = __nccwpck_require__(536);
const { errorMessage } = __nccwpck_require__(357);
const { parseBoolean, parseCanonical, parseZeroWorkGuard } = __nccwpck_require__(844);
const { shadowProof } = __nccwpck_require__(772);
const { loadWorkCounts } = __nccwpck_require__(818);
const {
  evaluateZeroWork,
  loadAllowFile,
  parseZeroWorkJobs,
  utcToday,
} = __nccwpck_require__(296);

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

if (require.main === require.cache[eval('__filename')]) {
  run().catch((err) => core.setFailed(errorMessage(err)));
}

module.exports = { evaluate, render, parseRequiredJobs };


/***/ },

/***/ 536
(module, __unused_webpack_exports, __nccwpck_require__) {



const fs = __nccwpck_require__(24);

/**
 * @param {string} name
 * @returns {string}
 */
function inputName(name) {
  return `INPUT_${String(name).replace(/ /g, "_").toUpperCase()}`;
}

/**
 * @param {string} name
 * @param {{ required?: boolean }} [options]
 * @returns {string}
 */
function getInput(name, options = {}) {
  const value = process.env[inputName(name)];
  const text = value == null ? "" : String(value).trim();
  if (options.required && !text) {
    throw new Error(`Input required and not supplied: ${name}`);
  }
  return text;
}

/**
 * The input exactly as given, for checks that must match raw `if:` comparisons.
 *
 * @param {string} name
 * @returns {string}
 */
function getRawInput(name) {
  const value = process.env[inputName(name)];
  return value == null ? "" : String(value);
}

/**
 * @param {string} envName
 * @param {string} line
 */
function appendFile(envName, line) {
  const target = process.env[envName];
  if (!target) {
    return;
  }
  fs.appendFileSync(target, `${line}\n`, "utf8");
}

/**
 * @param {string} name
 * @param {unknown} value
 */
function setOutput(name, value) {
  const text = String(value);
  if (process.env.GITHUB_OUTPUT) {
    if (text.includes("\n")) {
      const delimiter = `ghadelimiter_${Date.now()}`;
      fs.appendFileSync(
        process.env.GITHUB_OUTPUT,
        `${name}<<${delimiter}\n${text}\n${delimiter}\n`,
        "utf8",
      );
    } else {
      appendFile("GITHUB_OUTPUT", `${name}=${text}`);
    }
  }
}

/**
 * @param {string} message
 */
function info(message) {
  process.stdout.write(`${message}\n`);
}

/**
 * @param {string} message
 */
function error(message) {
  process.stdout.write(`::error::${message}\n`);
}

/**
 * @param {string} name
 * @param {unknown} value
 */
function saveState(name, value) {
  const text = String(value);
  process.env[`STATE_${name}`] = text;
  if (process.env.GITHUB_STATE) {
    appendFile("GITHUB_STATE", `${name}=${text}`);
  }
}

/**
 * @param {string} name
 * @returns {string}
 */
function getState(name) {
  const value = process.env[`STATE_${name}`];
  return value == null ? "" : String(value);
}

/**
 * @param {string} message
 */
function setFailed(message) {
  error(message);
  process.exitCode = 1;
}

const summary = {
  /** @type {string[]} */
  chunks: [],
  /**
   * @param {string} text
   * @param {number} [level]
   */
  addHeading(text, level = 1) {
    this.chunks.push(`<h${level}>${text}</h${level}>\n`);
    return this;
  },
  /**
   * @param {string[]} items
   */
  addList(items) {
    this.chunks.push(`<ul>${items.map((item) => `<li>${item}</li>`).join("")}</ul>\n`);
    return this;
  },
  /**
   * @param {string} text
   */
  addRaw(text) {
    this.chunks.push(String(text));
    return this;
  },
  async write() {
    const body = this.chunks.join("");
    this.chunks = [];
    if (process.env.GITHUB_STEP_SUMMARY) {
      fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, body, "utf8");
    } else {
      process.stdout.write(body);
    }
  },
};

module.exports = { getInput, getRawInput, setOutput, setFailed, info, error, saveState, getState, summary };


/***/ },

/***/ 818
(module, __unused_webpack_exports, __nccwpck_require__) {



const fs = __nccwpck_require__(24);
const path = __nccwpck_require__(760);
const { parseJunitCounts, stripBom } = __nccwpck_require__(664);
const { parseTrxCounts } = __nccwpck_require__(646);
const { parseRunnerOutput } = __nccwpck_require__(556);
const { errorMessage } = __nccwpck_require__(357);

/**
 * @typedef {{
 *   format_version: number,
 *   job: string,
 *   kind: "tests" | "files",
 *   source: "junit" | "trx" | "runner-output" | "caller-file" | "none",
 *   executed: number | null,
 *   skipped: number | null,
 *   failed: number | null,
 *   files_checked: number | null,
 *   status: "counted" | "no-report" | "error",
 *   message?: string,
 *   leg?: string
 * }} WorkCount
 */

/**
 * @param {string} filePath
 * @returns {string | null}
 */
function readIfPresent(filePath) {
  if (!filePath || !fs.existsSync(filePath)) {
    return null;
  }
  const stat = fs.statSync(filePath);
  if (!stat.isFile()) {
    return null;
  }
  return fs.readFileSync(filePath, "utf8");
}

/**
 * @param {unknown} value
 * @returns {number | null}
 */
function asCount(value) {
  if (typeof value === "number" && Number.isInteger(value) && value >= 0) {
    return value;
  }
  if (typeof value === "string" && /^[0-9]+$/.test(value.trim())) {
    return Number(value.trim());
  }
  return null;
}

/**
 * @param {string} job
 * @param {Partial<WorkCount>} fields
 * @returns {WorkCount}
 */
function makeCount(job, fields) {
  return {
    format_version: 1,
    job,
    kind: fields.kind === "files" ? "files" : "tests",
    source: fields.source || "none",
    executed: fields.executed == null ? null : fields.executed,
    skipped: fields.skipped == null ? null : fields.skipped,
    failed: fields.failed == null ? null : fields.failed,
    files_checked: fields.files_checked == null ? null : fields.files_checked,
    status: fields.status || "no-report",
    message: fields.message,
    ...(fields.leg ? { leg: fields.leg } : {}),
  };
}

/**
 * @param {unknown} raw
 * @param {string} job
 * @returns {WorkCount}
 */
function parseCallerFile(raw, job) {
  let parsed;
  try {
    parsed = JSON.parse(stripBom(raw));
  } catch (err) {
    return makeCount(job, {
      source: "caller-file",
      status: "error",
      message: `caller work-count file is not valid JSON: ${errorMessage(err)}`,
    });
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return makeCount(job, {
      source: "caller-file",
      status: "error",
      message: "caller work-count file must be a JSON object",
    });
  }
  const doc = /** @type {Record<string, unknown>} */ (parsed);
  const declaredFailed = asCount(doc.failed);
  if (doc.failed != null && declaredFailed == null) {
    return makeCount(job, {
      source: "caller-file",
      status: "error",
      message: "caller file failed must be a non-negative integer",
    });
  }
  if (doc.status === "error" || doc.status === "no-report") {
    return makeCount(job, {
      failed: declaredFailed,
      kind: doc.kind === "files" ? "files" : "tests",
      source: "caller-file",
      status: /** @type {"error" | "no-report"} */ (doc.status),
      message: typeof doc.message === "string" ? doc.message : "caller reported no count",
    });
  }
  if (doc.kind === "files") {
    const files = asCount(doc.files_checked);
    if (files == null) {
      return makeCount(job, {
        kind: "files",
        source: "caller-file",
        status: "error",
        message: "caller file is missing files_checked",
      });
    }
    return makeCount(job, {
      kind: "files",
      source: "caller-file",
      executed: files,
      files_checked: files,
      skipped: 0,
      failed: declaredFailed || 0,
      status: "counted",
      message: "caller file",
    });
  }
  const executed = asCount(doc.executed);
  if (executed == null) {
    return makeCount(job, {
      source: "caller-file",
      status: "error",
      message: "caller file is missing executed",
    });
  }
  return makeCount(job, {
    source: "caller-file",
    executed,
    skipped: asCount(doc.skipped) || 0,
    failed: declaredFailed || 0,
    status: "counted",
    message: "caller file",
  });
}

/**
 * @param {WorkCount} count
 * @returns {boolean}
 */
function isZeroWork(count) {
  if (!count || count.status !== "counted") {
    return false;
  }
  if (count.kind === "files") {
    return count.files_checked === 0;
  }
  return count.executed === 0;
}

/**
 * Read counts from the preferred sources. Never guesses from a green exit code.
 *
 * @param {{
 *   job: string,
 *   junitPath?: string,
 *   trxPath?: string,
 *   runnerOutputPath?: string,
 *   runnerKind?: string,
 *   callerPath?: string,
 *   kind?: "tests" | "files"
 * }} input
 * @returns {WorkCount}
 */
function readWorkCount(input) {
  const count = readPreferredCount(input);
  // A failure in any report counts, even when another report supplied the totals.
  let failed = count.failed || 0;
  const trxText = readIfPresent(input.trxPath || "");
  if (trxText != null) {
    failed = Math.max(failed, parseTrxCounts(trxText).failed || 0);
  }
  const runnerText = readIfPresent(input.runnerOutputPath || "");
  if (runnerText != null && count.source !== "runner-output") {
    failed = Math.max(failed, parseRunnerOutput(runnerText, input.runnerKind).failed || 0);
  }
  const callerText = readIfPresent(input.callerPath || "");
  if (callerText != null) {
    failed = Math.max(failed, parseCallerFile(callerText, count.job).failed || 0);
  }
  return failed > (count.failed || 0) ? { ...count, failed } : count;
}

/**
 * @param {Parameters<typeof readWorkCount>[0]} input
 * @returns {WorkCount}
 */
function readPreferredCount(input) {
  const job = String(input.job || "").trim() || "job";
  const kind = input.kind === "files" ? "files" : "tests";

  const junitText = readIfPresent(input.junitPath || "");
  if (junitText != null) {
    const parsed = parseJunitCounts(junitText);
    return makeCount(job, {
      kind,
      source: "junit",
      executed: parsed.executed,
      skipped: parsed.skipped,
      failed: parsed.failed,
      status: parsed.status,
      message: parsed.message,
    });
  }

  const trxText = readIfPresent(input.trxPath || "");
  if (trxText != null) {
    const parsed = parseTrxCounts(trxText);
    return makeCount(job, {
      kind,
      source: "trx",
      executed: parsed.executed,
      skipped: parsed.skipped,
      failed: parsed.failed,
      status: parsed.status,
      message: parsed.message,
    });
  }

  const runnerText = readIfPresent(input.runnerOutputPath || "");
  const callerText = readIfPresent(input.callerPath || "");
  if (runnerText != null) {
    const parsed = parseRunnerOutput(runnerText, input.runnerKind);
    if (parsed.status === "no-report" && callerText != null) {
      return parseCallerFile(callerText, job);
    }
    return makeCount(job, {
      kind,
      source: "runner-output",
      executed: parsed.executed,
      skipped: parsed.skipped,
      failed: parsed.failed,
      status: parsed.status,
      message: parsed.message,
    });
  }

  if (callerText != null) {
    return parseCallerFile(callerText, job);
  }

  return makeCount(job, {
    kind,
    source: "none",
    status: "no-report",
    message: "no JUnit, TRX, runner output, or caller count file",
  });
}

/**
 * @param {unknown} raw
 * @param {string} [job]
 * @returns {WorkCount}
 */
function parseWorkCountFile(raw, job) {
  let parsed;
  try {
    parsed = JSON.parse(stripBom(raw));
  } catch (err) {
    return makeCount(job || "job", {
      source: "none",
      status: "error",
      message: `work-count file is not valid JSON: ${errorMessage(err)}`,
    });
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return makeCount(job || "job", {
      source: "none",
      status: "error",
      message: "work-count file must be a JSON object",
    });
  }
  const doc = /** @type {Record<string, unknown>} */ (parsed);
  const status = doc.status;
  if (status !== "counted" && status !== "no-report" && status !== "error") {
    return makeCount(String(doc.job || job || "job"), {
      source: "none",
      status: "error",
      message: "work-count status is missing or unknown",
    });
  }
  if (doc.failed != null && asCount(doc.failed) == null) {
    return makeCount(String(doc.job || job || "job"), {
      source: "none",
      status: "error",
      message: "work-count failed must be a non-negative integer",
      leg: typeof doc.leg === "string" ? doc.leg : undefined,
    });
  }
  const source = doc.source;
  const allowedSources = ["junit", "trx", "runner-output", "caller-file", "none"];
  return makeCount(String(doc.job || job || "job"), {
    kind: doc.kind === "files" ? "files" : "tests",
    source: allowedSources.includes(String(source))
      ? /** @type {WorkCount["source"]} */ (source)
      : "none",
    executed: asCount(doc.executed),
    skipped: asCount(doc.skipped),
    failed: asCount(doc.failed),
    files_checked: asCount(doc.files_checked),
    status,
    message: typeof doc.message === "string" ? doc.message : undefined,
    leg: typeof doc.leg === "string" ? doc.leg : undefined,
  });
}

/**
 * Combine several reports for one job. Any unreadable or empty leg keeps the
 * combined result failing, and failures always add up.
 *
 * @param {string} job
 * @param {WorkCount} a
 * @param {WorkCount} b
 * @returns {WorkCount}
 */
function mergeCounts(job, a, b) {
  const failed = (a.failed || 0) + (b.failed || 0);
  for (const leg of [a, b]) {
    const amount = leg.kind === "files" ? leg.files_checked : leg.executed;
    if (leg.status !== "counted" || amount == null || amount === 0) {
      return { ...leg, job, failed };
    }
  }
  if (a.kind !== b.kind) {
    return makeCount(job, { failed, status: "error", message: "matrix legs mix tests and files counts" });
  }
  return makeCount(job, {
    kind: a.kind,
    source: a.source,
    executed: (a.executed || 0) + (b.executed || 0),
    skipped: (a.skipped || 0) + (b.skipped || 0),
    failed,
    files_checked: a.kind === "files" ? (a.files_checked || 0) + (b.files_checked || 0) : null,
    status: "counted",
    message: "combined matrix legs",
  });
}

/**
 * @param {string} dir
 * @returns {Record<string, WorkCount>}
 */
function loadWorkCounts(dir) {
  /** @type {Record<string, WorkCount>} */
  const out = {};
  if (!dir || !fs.existsSync(dir)) {
    return out;
  }
  /**
   * @param {string} current
   */
  const walk = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      const match = entry.name.match(/^work-count-(.+)\.json$/);
      if (!match) {
        continue;
      }
      const raw = fs.readFileSync(full, "utf8");
      const count = parseWorkCountFile(raw, match[1]);
      // Matrix legs write work-count-<job>-<leg>.json and name their leg.
      const job = count.leg && match[1] === `${count.job}-${count.leg}` ? count.job : match[1];
      out[job] = out[job] ? mergeCounts(job, out[job], count) : count;
    }
  };
  walk(dir);
  return out;
}

module.exports = {
  makeCount,
  parseCallerFile,
  parseWorkCountFile,
  readWorkCount,
  loadWorkCounts,
  isZeroWork,
};


/***/ },

/***/ 357
(module) {



/**
 * @param {unknown} err
 * @returns {string}
 */
function errorMessage(err) {
  return err instanceof Error ? err.message : String(err);
}

/** An invalid input or config value. Actions fail on these instead of falling back. */
class InputError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = "InputError";
  }
}

/**
 * @param {unknown} err
 * @returns {boolean}
 */
function isInputError(err) {
  return err instanceof InputError;
}

module.exports = { errorMessage, InputError, isInputError };


/***/ },

/***/ 772
(module, __unused_webpack_exports, __nccwpck_require__) {



// Expresses a fast-gate run as obligations and evidence, so the verifier can
// be compared with the existing gate.

const ev = __nccwpck_require__(743);

/**
 * @param {{
 *   needs: Record<string, { result?: string, outputs?: Record<string, unknown> }>,
 *   commands: { lint?: string, test?: string, build?: string, buildBeforeTest?: boolean },
 *   requireWork: boolean,
 *   workCounts: Record<string, { executed: number | null, failed: number | null, skipped: number | null }>,
 *   commit: string,
 *   run: string,
 *   attempt: number,
 *   now: number
 * }} input
 */
function shadowProof(input) {
  const { needs, commands } = input;
  const changes = (needs.changes && needs.changes.outputs) || {};
  const docsOnly = changes.run_heavy === "false" && changes.docs_only === "true";
  const testJob = commands.buildBeforeTest ? "test-after-build" : "test";
  const check = (/** @type {string} */ id, /** @type {string} */ command, /** @type {object} */ more = {}) => ({ id, kind: "check", runner: { adapter: "command", argv: [command] }, ...more });
  /** @type {object[]} */
  const obligations = [check("changes", "changes"), check("docs", "docs")];
  if (!docsOnly) {
    if (commands.lint) obligations.push(check("lint", commands.lint));
    if (commands.build) obligations.push(check("build", commands.build));
    if (commands.test) {
      obligations.push(check(testJob, commands.test, {
        kind: input.requireWork ? "test" : "check",
        needs: commands.buildBeforeTest && commands.build ? ["build"] : [],
      }));
    }
  }
  const plan = ev.buildPlan({ policy: ev.effectivePolicy(null, { policy: "ci/policy@1", obligations }), blobs: { commit: input.commit }, engine: "fast-gate" });
  const records = [];
  for (const task of plan.tasks) {
    const job = needs[task.obligation];
    if (!job || !job.result || job.result === "skipped") continue;
    const count = input.workCounts[task.obligation];
    const reported = Number((job.outputs || {}).report_failures || 0);
    const pass = job.result === "success";
    records.push({
      evidence: "ci/evidence@1",
      task_key: task.task_key,
      obligation: task.obligation,
      shard: task.shard,
      inputs_digest: task.inputs_digest,
      env_digest: task.env_digest,
      engine_digest: task.engine_digest,
      outcome: pass ? "pass" : "fail",
      exit_code: pass ? 0 : 1,
      counts: { executed: (count && count.executed) || 0, failed: Math.max((count && count.failed) || 0, reported), skipped: (count && count.skipped) || 0 },
      producer: { kind: "executor", run: input.run, attempt: input.attempt },
      created_at: new Date(input.now).toISOString(),
      signature: null,
    });
  }
  return ev.verify(plan, records, { run: input.run, now: input.now });
}

module.exports = { shadowProof };


/***/ },

/***/ 743
(module, __unused_webpack_exports, __nccwpck_require__) {



// Policy, plan, and verifier for evidence-based CI. Everything here is pure:
// no file system, network, clock, or process access.

const crypto = __nccwpck_require__(598);
const { InputError } = __nccwpck_require__(357);
const { strictGlob } = __nccwpck_require__(955);

const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const ADAPTERS = ["command", "pytest", "cargo"];
const OUTCOMES = ["pass", "fail", "timeout", "error"];

/**
 * @typedef {{ adapter: string, argv?: string[], shell?: string, command?: string, root?: string }} Runner
 * @typedef {{ id: string, kind: string, runner: Runner, exclude: string[], shards: string[], shard_glob: string, min_executed: number, timeout_minutes: number, needs: string[], env: string[] }} Obligation
 * @typedef {{ id: string, obligation: string, shard: string, kind: string, argv: string[], shell: string, command: string, min_executed: number, timeout_minutes: number, needs: string[], inputs_digest: string, env_digest: string, engine_digest: string, task_key: string, proposed: boolean }} Task
 * @typedef {{ plan: string, tree: string, policy_digest: string, plan_digest: string, tasks: Task[] }} Plan
 */

/** @param {unknown} value @returns {string} */
function canonical(value) {
  if (Array.isArray(value)) {
    return `[${value.map(canonical).join(",")}]`;
  }
  if (value && typeof value === "object") {
    const obj = /** @type {Record<string, unknown>} */ (value);
    return `{${Object.keys(obj)
      .filter((k) => obj[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(obj[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value === undefined ? null : value);
}

/** @param {string | Buffer} data */
function sha256(data) {
  return `sha256:${crypto.createHash("sha256").update(data).digest("hex")}`;
}

/** @param {unknown} value */
const digestOf = (value) => sha256(canonical(value));

/** @param {string} message @returns {never} */
function bad(message) {
  throw new InputError(message);
}

/** @param {unknown} v @returns {v is Record<string, any>} */
const isObject = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);

/**
 * @param {unknown} v
 * @param {string} where
 * @param {string[]} allowed
 */
function only(v, where, allowed) {
  if (!isObject(v)) {
    bad(`${where} must be an object`);
  }
  for (const key of Object.keys(v)) {
    if (!allowed.includes(key)) {
      bad(`${where}: unknown field ${JSON.stringify(key)}`);
    }
  }
  return v;
}

/** @param {unknown} v @param {string} where @returns {string[]} */
function strings(v, where) {
  if (v === undefined) {
    return [];
  }
  if (!Array.isArray(v) || v.some((s) => typeof s !== "string" || !s)) {
    bad(`${where} must be an array of non-empty strings`);
  }
  return v;
}

/** @param {unknown} v @param {string} where @param {number} fallback @param {number} min */
function integer(v, where, fallback, min) {
  if (v === undefined) {
    return fallback;
  }
  if (typeof v !== "number" || !Number.isInteger(v) || v < min) {
    bad(`${where} must be an integer >= ${min}`);
  }
  return v;
}

/** @param {unknown} raw @param {string} where @returns {Runner} */
function parseRunner(raw, where) {
  const r = only(raw, where, ["adapter", "argv", "shell", "command", "root"]);
  if (!ADAPTERS.includes(r.adapter)) {
    bad(`${where}.adapter must be one of ${ADAPTERS.join(", ")}`);
  }
  const argv = strings(r.argv, `${where}.argv`);
  if (r.adapter !== "command") {
    if (r.shell !== undefined || r.command !== undefined) {
      bad(`${where}: ${r.adapter} takes extra arguments in argv`);
    }
    if (r.root !== undefined && (typeof r.root !== "string" || !r.root)) {
      bad(`${where}.root must be a path`);
    }
    return { adapter: r.adapter, argv, root: r.root || "" };
  }
  if (r.root !== undefined) {
    bad(`${where}.root applies to pytest and cargo only`);
  }
  if (argv.length) {
    if (r.shell !== undefined || r.command !== undefined) {
      bad(`${where}: give argv or command, not both`);
    }
    return { adapter: "command", argv };
  }
  if (typeof r.command !== "string" || !r.command.trim()) {
    bad(`${where} needs argv or command`);
  }
  const shell = r.shell === undefined ? "bash" : r.shell;
  if (shell !== "bash" && shell !== "pwsh") {
    bad(`${where}.shell must be bash or pwsh`);
  }
  return { adapter: "command", shell, command: r.command };
}

/** @param {unknown} raw @returns {Obligation} */
function parseObligation(raw) {
  const o = only(raw, "obligation", ["id", "kind", "runner", "inputs", "shards", "shard_by", "min_executed", "timeout_minutes", "needs", "env"]);
  if (typeof o.id !== "string" || !ID.test(o.id)) {
    bad(`obligation id ${JSON.stringify(o.id)} must match ${ID}`);
  }
  const where = `obligation ${o.id}`;
  if (o.kind !== "test" && o.kind !== "check") {
    bad(`${where}.kind must be test or check`);
  }
  const inputs = only(o.inputs === undefined ? {} : o.inputs, `${where}.inputs`, ["mode", "exclude"]);
  if (inputs.mode !== undefined && inputs.mode !== "tree") {
    bad(`${where}.inputs.mode must be tree`);
  }
  const exclude = strings(inputs.exclude, `${where}.inputs.exclude`);
  exclude.forEach(strictGlob);
  const shards = strings(o.shards, `${where}.shards`);
  if (new Set(shards).size !== shards.length) {
    bad(`${where}.shards has duplicates`);
  }
  let shardGlob = "";
  if (o.shard_by !== undefined) {
    const by = only(o.shard_by, `${where}.shard_by`, ["files"]);
    if (typeof by.files !== "string" || !by.files || shards.length) {
      bad(`${where}.shard_by needs a files glob and excludes shards`);
    }
    strictGlob(by.files);
    shardGlob = by.files;
  }
  return {
    id: o.id,
    kind: o.kind,
    runner: parseRunner(o.runner, `${where}.runner`),
    exclude,
    shards,
    shard_glob: shardGlob,
    min_executed: integer(o.min_executed, `${where}.min_executed`, o.kind === "test" ? 1 : 0, o.kind === "test" ? 1 : 0),
    timeout_minutes: integer(o.timeout_minutes, `${where}.timeout_minutes`, 30, 1),
    needs: strings(o.needs, `${where}.needs`),
    env: strings(o.env, `${where}.env`),
  };
}

/**
 * Obligations in dependency order.
 * @param {unknown} raw
 * @returns {Obligation[]}
 */
function parsePolicy(raw) {
  const p = only(raw, "policy", ["policy", "obligations"]);
  if (p.policy !== "ci/policy@1") {
    bad('policy must be "ci/policy@1"');
  }
  if (!Array.isArray(p.obligations) || !p.obligations.length) {
    bad("policy needs at least one obligation");
  }
  return order(p.obligations.map(parseObligation));
}

/** @param {Obligation[]} list */
function order(list) {
  /** @type {Map<string, Obligation>} */
  const byId = new Map();
  for (const o of list) {
    if (byId.has(o.id)) {
      bad(`duplicate obligation ${o.id}`);
    }
    byId.set(o.id, o);
  }
  /** @type {Obligation[]} */
  const out = [];
  /** @type {Map<string, string>} */
  const state = new Map();
  const visit = (/** @type {string} */ id) => {
    if (state.get(id) === "done") {
      return;
    }
    if (state.get(id) === "open") {
      bad(`obligation ${id} is part of a dependency cycle`);
    }
    const o = byId.get(id) || bad(`unknown obligation ${id} in needs`);
    state.set(id, "open");
    o.needs.forEach(visit);
    state.set(id, "done");
    out.push(o);
  };
  list.forEach((o) => visit(o.id));
  return out;
}

/**
 * A change is judged by the policy it started from. Obligations the change
 * adds or edits apply as well, so editing the policy cannot loosen it.
 * @param {unknown} base
 * @param {unknown} head
 */
function effectivePolicy(base, head) {
  const before = base == null ? [] : parsePolicy(base);
  const after = head == null ? [] : parsePolicy(head);
  if (!before.length && !after.length) {
    bad("no policy found");
  }
  const merged = [...before];
  /** @type {Map<string, string>} */
  const renamed = new Map();
  for (const o of after) {
    const prior = before.find((b) => b.id === o.id);
    if (prior && (canonical(prior) !== canonical(o) || o.needs.some((n) => renamed.has(n)))) {
      renamed.set(o.id, `${o.id}@next`);
    }
  }
  for (const o of after) {
    if (renamed.has(o.id) || !before.some((b) => b.id === o.id)) {
      merged.push({ ...o, id: renamed.get(o.id) || o.id, needs: o.needs.map((n) => renamed.get(n) || n) });
    }
  }
  return { obligations: order(merged), digest: digestOf({ base: base ?? null, head: head ?? null }) };
}

/**
 * Agents may reorder work and add work. Nothing else is accepted.
 * @param {unknown} raw
 * @returns {{ first: string[], extra: Obligation[] }}
 */
function parseProposal(raw) {
  if (raw == null) {
    return { first: /** @type {string[]} */ ([]), extra: /** @type {Obligation[]} */ ([]) };
  }
  const p = only(raw, "proposal (agents may only reorder or add work)", ["proposal", "first", "extra"]);
  if (p.proposal !== "ci/proposal@1") {
    bad('proposal must be "ci/proposal@1"');
  }
  if (p.extra !== undefined && !Array.isArray(p.extra)) {
    bad("proposal.extra must be an array");
  }
  /** @type {Obligation[]} */
  const extra = (p.extra || []).map((/** @type {unknown} */ e) => {
    const o = parseObligation(e);
    if (o.needs.length) {
      bad("proposed work cannot declare needs");
    }
    return { ...o, id: `proposed:${o.id}` };
  });
  if (new Set(extra.map((/** @type {Obligation} */ o) => o.id)).size !== extra.length) {
    bad("proposal.extra has duplicate ids");
  }
  return { first: strings(p.first, "proposal.first"), extra };
}

/** @param {Runner} runner @param {string} shard @param {boolean} sharded */
function invocation(runner, shard, sharded) {
  const extra = runner.argv || [];
  if (runner.adapter === "pytest") {
    const target = sharded ? shard : runner.root;
    return { argv: ["python", "-m", "pytest", ...extra, ...(target ? ["--", target] : [])], shell: "", command: "" };
  }
  if (runner.adapter === "cargo") {
    const manifest = runner.root ? ["--manifest-path", `${runner.root}/Cargo.toml`] : [];
    return { argv: ["cargo", "test", ...manifest, ...(sharded ? ["-p", shard] : []), ...extra], shell: "", command: "" };
  }
  return { argv: extra.map((a) => a.split("{shard}").join(shard)), shell: runner.shell || "", command: runner.command || "" };
}

/**
 * @param {{
 *   policy: { obligations: Obligation[], digest: string },
 *   blobs: Record<string, string>,
 *   env?: Record<string, string | undefined>,
 *   platform?: string,
 *   engine: string,
 *   proposal?: unknown
 * }} input
 * @returns {Plan}
 */
function buildPlan({ policy, blobs, env = {}, platform = "", engine, proposal }) {
  const files = Object.keys(blobs).sort();
  const tree = digestOf(blobs);
  const { first, extra } = parseProposal(proposal);
  /** @type {Task[]} */
  const tasks = [];
  /** @type {Map<string, Task[]>} */
  const byObligation = new Map();
  for (const o of [...policy.obligations, ...extra]) {
    const excluded = o.exclude.map(strictGlob);
    /** @type {Record<string, string>} */
    const covered = {};
    for (const f of files) {
      if (f.startsWith(".github/") || f.startsWith(".ci/") || !excluded.some((re) => re.test(f))) {
        covered[f] = blobs[f];
      }
    }
    const glob = o.shard_glob ? strictGlob(o.shard_glob) : null;
    const shards = glob ? files.filter((f) => glob.test(f) && blobs[f] !== "deleted") : o.shards;
    if (glob && !shards.length) {
      bad(`obligation ${o.id}: shard_by ${o.shard_glob} matches no files`);
    }
    const deps = o.needs.flatMap((n) => byObligation.get(n) || []);
    const inputs = digestOf({ covered, deps: deps.map((d) => d.task_key) });
    const envDigest = digestOf({ platform, env: Object.fromEntries(o.env.map((n) => [n, env[n] ?? null])) });
    const made = (shards.length ? shards : ["all"]).map((shard) => {
      const run = invocation(o.runner, shard, shards.length > 0);
      const shardDigest = Object.hasOwn(blobs, shard) && !Object.hasOwn(covered, shard) ? digestOf([inputs, blobs[shard]]) : inputs;
      return {
        id: `${o.id}/${shard}`,
        obligation: o.id,
        shard,
        kind: o.kind,
        ...run,
        min_executed: o.min_executed,
        timeout_minutes: o.timeout_minutes,
        needs: deps.map((d) => d.id),
        inputs_digest: shardDigest,
        env_digest: envDigest,
        engine_digest: engine,
        task_key: digestOf({ o, shard, run, inputs: shardDigest, env: envDigest, engine }),
        proposed: extra.includes(o),
      };
    });
    byObligation.set(o.id, made);
    tasks.push(...made);
  }
  for (const id of first) {
    if (!byObligation.has(id) && !tasks.some((t) => t.id === id)) {
      bad(`proposal.first names unknown work ${id}`);
    }
  }
  const rank = (/** @type {Task} */ t) => {
    const i = first.findIndex((id) => id === t.id || id === t.obligation);
    return i < 0 ? first.length : i;
  };
  // Stable topological order that honors preferences.
  /** @type {Task[]} */
  const sorted = [];
  const done = new Set();
  const pending = tasks.map((t, i) => ({ t, i })).sort((a, b) => rank(a.t) - rank(b.t) || a.i - b.i).map((x) => x.t);
  while (pending.length) {
    const i = pending.findIndex((t) => t.needs.every((n) => done.has(n)));
    const [t] = pending.splice(i, 1);
    sorted.push(t);
    done.add(t.id);
  }
  return { plan: "ci/plan@1", tree, policy_digest: policy.digest, plan_digest: digestOf(sorted.map((t) => t.task_key).sort()), tasks: sorted };
}

/** @param {unknown} n */
const isCount = (n) => typeof n === "number" && Number.isInteger(n) && n >= 0;

/**
 * Why one record cannot discharge a task, or "".
 * @param {Task} task
 * @param {Record<string, any>} e
 * @param {number} now
 * @param {number} maxAgeMs
 */
function rejection(task, e, now, maxAgeMs) {
  if (e.obligation !== task.obligation || e.shard !== task.shard) return "names a different obligation or shard";
  if (e.inputs_digest !== task.inputs_digest || e.env_digest !== task.env_digest || e.engine_digest !== task.engine_digest) return "digests do not match the plan";
  if (!isObject(e.producer) || e.producer.kind !== "executor") return "was not produced by the executor";
  if (!Number.isInteger(e.producer.attempt) || e.producer.attempt < 1) return "has no valid attempt";
  const at = typeof e.created_at === "string" ? Date.parse(e.created_at) : NaN;
  if (!Number.isFinite(at) || at > now + 5 * 60 * 1000 || now - at > maxAgeMs) return "is stale or has an invalid time";
  if (!OUTCOMES.includes(e.outcome)) return "has an unknown outcome";
  if (e.outcome !== "pass") return `outcome is ${e.outcome}`;
  if (e.exit_code !== 0) return "exit code is not 0";
  const c = e.counts;
  if (!isObject(c) || !isCount(c.executed) || !isCount(c.failed) || !isCount(c.skipped)) return "counts are invalid";
  if (c.failed > 0) return `${c.failed} failed`;
  if (c.executed < task.min_executed) return `executed ${c.executed}, needs ${task.min_executed}`;
  return "";
}

/**
 * Decide whether every planned shard is discharged.
 * Unsigned evidence counts only inside the run that produced it.
 * @param {Plan} plan
 * @param {unknown[]} evidence
 * @param {{ run: string, now: number, maxAgeHours?: number }} ctx
 */
function verify(plan, evidence, ctx) {
  const maxAgeMs = (ctx.maxAgeHours ?? 24) * 3600 * 1000;
  /** @type {Map<string, Record<string, any>[]>} */
  const byKey = new Map();
  /** @type {{ task: string, reason: string }[]} */
  const ignored = [];
  for (const e of evidence) {
    if (!isObject(e) || e.evidence !== "ci/evidence@1" || typeof e.task_key !== "string") {
      ignored.push({ task: "", reason: "not an evidence record" });
    } else if (!ctx.run || !isObject(e.producer) || e.producer.run !== ctx.run) {
      ignored.push({ task: `${e.obligation}/${e.shard}`, reason: "unsigned evidence from another run" });
    } else {
      byKey.set(e.task_key, [...(byKey.get(e.task_key) || []), e]);
    }
  }
  /** @type {{ obligation: string, shard: string, by: string, evidence: string }[]} */
  const discharged = [];
  /** @type {{ obligation: string, shard: string, reason: string }[]} */
  const missing = [];
  const ok = new Set();
  for (const task of plan.tasks) {
    const records = byKey.get(task.task_key) || [];
    let reason = "";
    if (!records.length) reason = "no evidence";
    else if (records.length > 1) reason = `${records.length} evidence records for one shard`;
    else reason = rejection(task, records[0], ctx.now, maxAgeMs);
    if (!reason && !task.needs.every((n) => ok.has(n))) reason = "a dependency is not discharged";
    const where = { obligation: task.obligation, shard: task.shard };
    if (reason) {
      missing.push({ ...where, reason });
    } else {
      ok.add(task.id);
      discharged.push({ ...where, by: "executed", evidence: digestOf(records[0]) });
    }
  }
  return {
    proof: "ci/proof@1",
    tree: plan.tree,
    policy_digest: plan.policy_digest,
    plan_digest: plan.plan_digest,
    run: ctx.run,
    signed: false,
    discharged,
    missing,
    ignored,
    verdict: plan.tasks.length > 0 && missing.length === 0 ? "pass" : "fail",
  };
}

module.exports = { canonical, sha256, digestOf, parsePolicy, effectivePolicy, parseProposal, buildPlan, verify };


/***/ },

/***/ 664
(module) {



/**
 * @param {unknown} text
 * @returns {string}
 */
function decode(text) {
  return String(text || "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

/**
 * @param {string} tag
 * @param {string} name
 * @returns {string}
 */
function attr(tag, name) {
  const match = tag.match(new RegExp(`(?:^|\\s)${name}\\s*=\\s*"([^"]*)"`, "i"));
  if (match) {
    return decode(match[1]);
  }
  const single = tag.match(new RegExp(`(?:^|\\s)${name}\\s*=\\s*'([^']*)'`, "i"));
  return single ? decode(single[1]) : "";
}

/**
 * @param {unknown} xml
 * @returns {string}
 */
function stripBom(xml) {
  return String(xml || "").replace(/^\uFEFF/, "");
}

/**
 * @param {unknown} xml
 * @returns {string}
 */
function suiteName(xml) {
  const text = stripBom(xml);
  const match = text.match(/<testsuite\b([^>]*)>/i);
  return match ? attr(match[1], "name") : "";
}

/**
 * @param {unknown} value
 * @returns {number | null}
 */
function parseCount(value) {
  const text = String(value || "").trim();
  if (!text) {
    return null;
  }
  if (!/^[0-9]+$/.test(text)) {
    return null;
  }
  return Number(text);
}

/**
 * @param {string} xml
 * @returns {{ start: number, end: number, attrs: string, inner: string }[]}
 */
function topLevelSuites(xml) {
  /** @type {{ start: number, end: number, attrs: string, inner: string }[]} */
  const suites = [];
  const openRe = /<testsuite\b([^>]*)>/gi;
  let match;
  while ((match = openRe.exec(xml))) {
    const start = match.index;
    const attrs = match[1] || "";
    const selfClosing = /\/\s*$/.test(attrs);
    if (selfClosing) {
      suites.push({ start, end: openRe.lastIndex, attrs, inner: "" });
      continue;
    }
    const close = xml.toLowerCase().indexOf("</testsuite>", openRe.lastIndex);
    if (close < 0) {
      return [];
    }
    const end = close + "</testsuite>".length;
    suites.push({ start, end, attrs, inner: xml.slice(openRe.lastIndex, close) });
    openRe.lastIndex = end;
  }
  return suites;
}

/**
 * Count tests from JUnit XML. Does not change failure parsing.
 *
 * @param {unknown} xml
 * @returns {{ status: "counted" | "error", executed: number | null, skipped: number | null, failed: number | null, message: string }}
 */
function parseJunitCounts(xml) {
  const counts = parseJunitHeaderCounts(xml);
  const observed = observedJunitFailures(stripBom(xml));
  if (observed > (counts.failed || 0)) {
    return { ...counts, failed: observed };
  }
  return counts;
}

/**
 * Failures visible below the header, so a header that under-reports cannot
 * hide a failed case. Output and comment bodies are ignored.
 *
 * @param {string} xml
 * @returns {number}
 */
function observedJunitFailures(xml) {
  const body = xml
    .replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(system-out|system-err)\b[^>]*>[\s\S]*?<\/\1>/gi, "");
  let cases = 0;
  const caseRe = /<testcase\b[^>]*?\/>|<testcase\b[^>]*>([\s\S]*?)<\/testcase>/gi;
  let match;
  while ((match = caseRe.exec(body))) {
    if (match[1] && /<(failure|error)\b/i.test(match[1])) {
      cases += 1;
    }
  }
  let suites = 0;
  for (const suite of topLevelSuites(body)) {
    suites += (parseCount(attr(suite.attrs, "failures")) || 0) + (parseCount(attr(suite.attrs, "errors")) || 0);
  }
  return Math.max(cases, suites);
}

/**
 * @param {unknown} xml
 * @returns {{ status: "counted" | "error", executed: number | null, skipped: number | null, failed: number | null, message: string }}
 */
function parseJunitHeaderCounts(xml) {
  const text = stripBom(xml);
  if (!String(text).trim()) {
    return { status: "error", executed: null, skipped: null, failed: null, message: "JUnit file is empty" };
  }
  if (!/<testsuites?\b/i.test(text) && !/<testcase\b/i.test(text)) {
    return { status: "error", executed: null, skipped: null, failed: null, message: "JUnit file has no testsuite" };
  }

  const suitesTag = text.match(/<testsuites\b([^>]*)>/i);
  if (suitesTag) {
    const tests = parseCount(attr(suitesTag[1], "tests"));
    const skipped = parseCount(attr(suitesTag[1], "skipped")) || 0;
    const failures = parseCount(attr(suitesTag[1], "failures")) || 0;
    const errors = parseCount(attr(suitesTag[1], "errors")) || 0;
    if (tests != null) {
      if (skipped > tests) {
        return {
          status: "error",
          executed: null,
          skipped: null,
          failed: null,
          message: "JUnit skipped count is larger than tests",
        };
      }
      return {
        status: "counted",
        executed: tests - skipped,
        skipped,
        failed: failures + errors,
        message: "junit testsuites attributes",
      };
    }
  }

  const suites = topLevelSuites(text);
  if (suites.length) {
    let tests = 0;
    let skipped = 0;
    let failed = 0;
    let sawTests = false;
    for (const suite of suites) {
      const suiteTests = parseCount(attr(suite.attrs, "tests"));
      const suiteSkipped = parseCount(attr(suite.attrs, "skipped"));
      const suiteFailures = parseCount(attr(suite.attrs, "failures")) || 0;
      const suiteErrors = parseCount(attr(suite.attrs, "errors")) || 0;
      if (suiteTests == null) {
        const cases = suite.inner.match(/<testcase\b/gi) || [];
        const skippedCases = suite.inner.match(/<skipped\b/gi) || [];
        tests += cases.length;
        skipped += skippedCases.length;
        failed += (suite.inner.match(/<(failure|error)\b/gi) || []).length;
        sawTests = true;
        continue;
      }
      sawTests = true;
      tests += suiteTests;
      skipped += suiteSkipped || 0;
      failed += suiteFailures + suiteErrors;
    }
    if (!sawTests) {
      return { status: "error", executed: null, skipped: null, failed: null, message: "JUnit counts are missing" };
    }
    if (skipped > tests) {
      return {
        status: "error",
        executed: null,
        skipped: null,
        failed: null,
        message: "JUnit skipped count is larger than tests",
      };
    }
    return {
      status: "counted",
      executed: tests - skipped,
      skipped,
      failed,
      message: "junit testsuite attributes",
    };
  }

  const cases = text.match(/<testcase\b[\s\S]*?(?:\/>|<\/testcase>)/gi) || [];
  if (!cases.length) {
    return { status: "error", executed: null, skipped: null, failed: null, message: "JUnit file has no test cases or counts" };
  }
  let skipped = 0;
  let failed = 0;
  for (const item of cases) {
    if (/<skipped\b/i.test(item)) {
      skipped += 1;
    } else if (/<(failure|error)\b/i.test(item)) {
      failed += 1;
    }
  }
  return {
    status: "counted",
    executed: cases.length - skipped,
    skipped,
    failed,
    message: "junit testcase elements",
  };
}

/**
 * @param {unknown} xml
 * @returns {{ test_id: string | null, message: string, expected: string | null, actual: string | null, log_excerpt: string[] }[]}
 */
function parseJunit(xml) {
  /** @type {{ test_id: string | null, message: string, expected: string | null, actual: string | null, log_excerpt: string[] }[]} */
  const failures = [];
  const text = stripBom(xml);
  const caseRe = /<testcase\b([^>]*)\/>|<testcase\b([^>]*)>([\s\S]*?)<\/testcase>/gi;
  let match;
  while ((match = caseRe.exec(text))) {
    const attrs = match[1] || match[2] || "";
    const body = match[3] || "";
    const classname = attr(attrs, "classname");
    const name = attr(attrs, "name");
    const testId = classname && name ? `${classname}::${name}` : name || classname;
    const failMatch = body.match(/<(failure|error)\b([^>]*)\/>|<(failure|error)\b([^>]*)>([\s\S]*?)<\/\3>/i);
    if (!failMatch) {
      continue;
    }
    const failAttrs = failMatch[2] || failMatch[4] || "";
    const failBody = decode((failMatch[5] || "").trim());
    const message = attr(failAttrs, "message") || failBody.split(/\r?\n/)[0] || "failure";
    failures.push({
      test_id: testId || null,
      message,
      expected: attr(failAttrs, "expected") || null,
      actual: attr(failAttrs, "actual") || null,
      log_excerpt: failBody ? failBody.split(/\r?\n/) : [],
    });
  }
  return failures;
}

/**
 * Failed JUnit cases with the attributes needed to match a selection.
 *
 * @param {unknown} xml
 * @returns {{ test_id: string | null, classname: string, name: string, file: string }[]}
 */
function parseJunitFailedCases(xml) {
  /** @type {{ test_id: string | null, classname: string, name: string, file: string }[]} */
  const failures = [];
  const text = stripBom(xml);
  const caseRe = /<testcase\b([^>]*)\/>|<testcase\b([^>]*)>([\s\S]*?)<\/testcase>/gi;
  let match;
  while ((match = caseRe.exec(text))) {
    const attrs = match[1] || match[2] || "";
    const body = match[3] || "";
    if (!/<(failure|error)\b/i.test(body)) {
      continue;
    }
    const classname = attr(attrs, "classname");
    const name = attr(attrs, "name");
    const testId = classname && name ? `${classname}::${name}` : name || classname;
    failures.push({
      test_id: testId || null,
      classname,
      name,
      file: attr(attrs, "file"),
    });
  }
  return failures;
}

module.exports = { parseJunit, parseJunitCounts, parseJunitFailedCases, suiteName, stripBom };


/***/ },

/***/ 556
(module, __unused_webpack_exports, __nccwpck_require__) {



const { stripBom } = __nccwpck_require__(664);

/**
 * @param {unknown} text
 * @returns {string}
 */
function normalize(text) {
  return stripBom(text).replace(/\r\n/g, "\n").replace(/\u001b\[[0-9;]*m/g, "");
}

/**
 * Cargo test harness summaries. `--list` output has no `test result:` line and
 * does not count as executed.
 *
 * @param {unknown} text
 * @returns {{ status: "counted" | "no-report" | "error", executed: number | null, skipped: number | null, failed: number | null, message: string }}
 */
function parseCargoCounts(text) {
  const body = normalize(text);
  if (!body.trim()) {
    return { status: "no-report", executed: null, skipped: null, failed: null, message: "cargo output is empty" };
  }
  const re = /test result:\s+\w+\.\s+(\d+)\s+passed;\s+(\d+)\s+failed;\s+(\d+)\s+ignored;/gi;
  let match;
  let passed = 0;
  let failed = 0;
  let ignored = 0;
  let found = 0;
  while ((match = re.exec(body))) {
    found += 1;
    passed += Number(match[1]);
    failed += Number(match[2]);
    ignored += Number(match[3]);
  }
  if (!found) {
    return {
      status: "no-report",
      executed: null,
      skipped: null,
      failed: null,
      message: "cargo output has no test result summary",
    };
  }
  return {
    status: "counted",
    executed: passed + failed,
    skipped: ignored,
    failed,
    message: "cargo test result lines",
  };
}

/**
 * @param {unknown} text
 * @returns {{ status: "counted" | "no-report" | "error", executed: number | null, skipped: number | null, failed: number | null, message: string }}
 */
function parsePytestCounts(text) {
  const body = normalize(text);
  if (!body.trim()) {
    return { status: "no-report", executed: null, skipped: null, failed: null, message: "pytest output is empty" };
  }
  const part = "\\d+ (?:passed|failed|skipped|errors?|xfailed|xpassed|warnings?|deselected|rerun|subtests? passed)";
  const tail = " in [0-9.]+s(?: \\([0-9:]+\\))?";
  const summaryRe = new RegExp(
    `^[ \\t]*(?:=+[ \\t]*(.+?)${tail}[ \\t]*=+|((?:${part})(?:, ${part})*)${tail})[ \\t]*$`,
    "gm",
  );
  let executed = 0;
  let failed = 0;
  let skipped = 0;
  let found = 0;
  let counted = 0;
  let match;
  while ((match = summaryRe.exec(body))) {
    found += 1;
    const line = match[1] || match[2];
    /**
     * @param {string} label
     */
    const grab = (label) => {
      const hit = line.match(new RegExp(`(?:^|,\\s*)(\\d+)\\s+${label}(?:,|$)`));
      return hit ? Number(hit[1]) : 0;
    };
    const lineFailed = grab("failed") + grab("errors?");
    const lineSkipped = grab("skipped");
    const lineExecuted = grab("passed") + grab("xfailed") + grab("xpassed") + lineFailed;
    if (lineExecuted + lineSkipped > 0 || /\\d+ (?:passed|failed|skipped|error)/.test(line)) {
      counted += 1;
    }
    executed += lineExecuted;
    failed += lineFailed;
    skipped += lineSkipped;
  }
  if (counted) {
    return { status: "counted", executed, skipped, failed, message: "pytest summary line" };
  }
  if (/no tests ran/i.test(body) || /collected 0 items/i.test(body)) {
    return { status: "counted", executed: 0, skipped: 0, failed: 0, message: "pytest collected no tests" };
  }
  return {
    status: "no-report",
    executed: null,
    skipped: null,
    failed: null,
    message: found ? "pytest summary has no counts" : "pytest summary line is missing",
  };
}

/**
 * @param {unknown} text
 * @param {string} [kind]
 * @returns {{ status: "counted" | "no-report" | "error", executed: number | null, skipped: number | null, failed: number | null, message: string }}
 */
function parseRunnerOutput(text, kind) {
  const label = String(kind || "").trim().toLowerCase();
  if (label && label !== "pytest" && label !== "cargo") {
    throw new Error(`runner-kind must be cargo, pytest, or empty; got ${JSON.stringify(kind)}`);
  }
  if (label === "pytest") {
    return parsePytestCounts(text);
  }
  if (label === "cargo" || !label) {
    const cargo = parseCargoCounts(text);
    if (label === "cargo") {
      return cargo;
    }
    if (cargo.status !== "no-report") {
      const pytest = parsePytestCounts(text);
      if (pytest.status === "counted" && pytest.executed) {
        return {
          status: "counted",
          executed: (cargo.executed || 0) + pytest.executed,
          skipped: (cargo.skipped || 0) + (pytest.skipped || 0),
          failed: (cargo.failed || 0) + (pytest.failed || 0),
          message: "cargo and pytest summaries",
        };
      }
      return cargo;
    }
  }
  return parsePytestCounts(text);
}

module.exports = { parseCargoCounts, parsePytestCounts, parseRunnerOutput };


/***/ },

/***/ 955
(module, __unused_webpack_exports, __nccwpck_require__) {



// Content digests over tracked files. New files enter the digest by default.

const crypto = __nccwpck_require__(598);
const fs = __nccwpck_require__(24);
const path = __nccwpck_require__(760);
const { spawnSync } = __nccwpck_require__(421);
const { InputError } = __nccwpck_require__(357);

const MAX_BUFFER = 256 * 1024 * 1024;

/**
 * @param {string} workdir
 * @param {string[]} args
 * @param {string} [input]
 * @returns {string}
 */
function git(workdir, args, input) {
  const result = spawnSync("git", args, { cwd: workdir, encoding: "utf8", input, maxBuffer: MAX_BUFFER });
  if (result.status !== 0) {
    throw new Error(`git ${args[0]} failed: ${String(result.stderr || result.error || "").trim()}`);
  }
  return result.stdout;
}

/** @param {unknown} value */
function posix(value) {
  return String(value).replace(/\\/g, "/").replace(/^\.\//, "");
}

/** @param {string} pattern */
function isGlob(pattern) {
  return /[*?[{]/.test(pattern);
}

/**
 * Strict glob: `**` spans directories, `*` and `?` stay inside one segment.
 * @param {string} pattern
 * @returns {RegExp}
 */
function strictGlob(pattern) {
  const text = posix(pattern);
  if (/[[\]{}]/.test(text)) {
    throw new InputError(`glob ${JSON.stringify(pattern)} is not supported; use *, **, and ? only`);
  }
  let out = "^";
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === "*" && text[i + 1] === "*") {
      i += 1;
      if (text[i + 1] === "/") {
        i += 1;
        out += "(?:.*/)?";
      } else {
        out += ".*";
      }
    } else if (ch === "*") {
      out += "[^/]*";
    } else if (ch === "?") {
      out += "[^/]";
    } else {
      out += ch.replace(/[.+^$()|\\]/g, "\\$&");
    }
  }
  return new RegExp(`${out}$`, "s");
}

/**
 * @typedef {{ mode: string, id: string }} TreeEntry
 */

/**
 * Tracked files under workdir, relative to it.
 * @param {string} workdir
 * @returns {Map<string, TreeEntry>}
 */
function listTracked(workdir) {
  /** @type {Map<string, TreeEntry>} */
  const files = new Map();
  for (const line of git(workdir, ["ls-files", "-s", "-z"]).split("\0")) {
    if (!line) {
      continue;
    }
    const tab = line.indexOf("\t");
    const [mode, id, stage] = line.slice(0, tab).split(" ");
    if (stage !== "0") {
      throw new Error(`unmerged path in index: ${line.slice(tab + 1)}`);
    }
    files.set(line.slice(tab + 1), { mode, id });
  }
  return files;
}

/**
 * Hash many files with one `git hash-object --stdin-paths`.
 * @param {string} workdir
 * @param {string[]} paths
 * @param {Map<string, TreeEntry>} [tracked]
 * @returns {Record<string, string>}
 */
function hashFiles(workdir, paths, tracked) {
  /** @type {Record<string, string>} */
  const out = {};
  /** @type {string[]} */
  const batch = [];
  for (const rel of paths) {
    const entry = tracked && tracked.get(rel);
    if (entry && entry.mode === "160000") {
      out[rel] = `gitlink:${entry.id}`;
      continue;
    }
    const full = path.resolve(workdir, rel);
    let stat;
    try {
      stat = fs.lstatSync(full);
    } catch {
      if (entry) {
        out[rel] = "deleted";
        continue;
      }
      throw new Error(`declared input is missing: ${rel}`);
    }
    if (stat.isSymbolicLink()) {
      out[rel] = `link:${fs.readlinkSync(full)}`;
    } else if (!stat.isFile()) {
      throw new Error(`declared input is not a file: ${rel}`);
    } else if (/[\r\n]/.test(rel) || rel.startsWith('"')) {
      out[rel] = git(workdir, ["hash-object", "--", rel]).trim();
    } else {
      batch.push(rel);
    }
  }
  if (batch.length) {
    // --stdin-paths resolves from the repository root.
    const prefix = git(workdir, ["rev-parse", "--show-prefix"]).trim();
    const input = batch.map((rel) => `${prefix}${rel}\n`).join("");
    const ids = git(workdir, ["hash-object", "--stdin-paths"], input).trim().split(/\r?\n/);
    if (ids.length !== batch.length) {
      throw new Error(`git hash-object returned ${ids.length} ids for ${batch.length} files`);
    }
    batch.forEach((rel, i) => {
      out[rel] = ids[i];
    });
  }
  if (tracked) {
    for (const rel of Object.keys(out)) {
      const entry = tracked.get(rel);
      if (entry && entry.mode === "100755") {
        out[rel] = `x:${out[rel]}`;
      }
    }
  }
  return out;
}

/**
 * Expand declared files, directories, and globs. A pattern that matches
 * nothing is an error.
 * @param {string} workdir
 * @param {unknown[]} inputs
 * @param {Map<string, TreeEntry>} tracked
 * @returns {string[]}
 */
function expandInputs(workdir, inputs, tracked) {
  /** @type {Set<string>} */
  const out = new Set();
  const all = [...tracked.keys()];
  for (const raw of inputs || []) {
    if (typeof raw !== "string" || !raw.trim()) {
      throw new InputError(`declared input must be a non-empty string; got ${JSON.stringify(raw)}`);
    }
    const rel = posix(raw);
    if (tracked.has(rel)) {
      out.add(rel);
      continue;
    }
    let matched = null;
    if (isGlob(rel)) {
      const re = strictGlob(rel);
      matched = all.filter((file) => re.test(file));
    } else {
      const full = path.resolve(workdir, rel);
      if (fs.existsSync(full) && fs.statSync(full).isDirectory()) {
        const prefix = rel === "." || rel === "./" ? "" : `${rel.replace(/\/+$/, "")}/`;
        matched = all.filter((file) => file.startsWith(prefix));
      }
    }
    if (matched === null) {
      out.add(rel);
    } else if (!matched.length) {
      throw new Error(`declared input matches no tracked files: ${rel}`);
    } else {
      matched.forEach((file) => out.add(file));
    }
  }
  return [...out].sort();
}

/**
 * Files covered by a digest: every tracked file except excluded ones, plus
 * every declared input. Declared inputs and `keep` files are never excluded.
 * @param {string} workdir
 * @param {{ inputs?: unknown[], exclude?: unknown, keep?: string[] }} spec
 * @returns {{ files: string[], tracked: Map<string, TreeEntry> }}
 */
function selectFiles(workdir, spec) {
  const exclude = spec.exclude == null ? [] : spec.exclude;
  if (!Array.isArray(exclude) || exclude.some((item) => typeof item !== "string" || !item)) {
    throw new InputError("exclude must be an array of glob strings");
  }
  const tracked = listTracked(workdir);
  const excluded = exclude.map((item) => strictGlob(item));
  const files = new Set(expandInputs(workdir, spec.inputs || [], tracked));
  for (const rel of spec.keep || []) {
    files.add(rel);
  }
  for (const rel of tracked.keys()) {
    if (rel.startsWith(".github/") || !excluded.some((re) => re.test(rel))) {
      files.add(rel);
    }
  }
  return { files: [...files].sort(), tracked };
}

/**
 * @param {Record<string, string>} blobs
 * @returns {string}
 */
function digestBlobs(blobs) {
  const hash = crypto.createHash("sha256");
  for (const rel of Object.keys(blobs).sort()) {
    hash.update(JSON.stringify([rel, blobs[rel]]));
    hash.update("\n");
  }
  return hash.digest("hex");
}

/**
 * @param {string} workdir
 * @param {{ inputs?: unknown[], exclude?: unknown, keep?: string[] }} spec
 */
function treeDigest(workdir, spec) {
  const { files, tracked } = selectFiles(workdir, spec);
  if (!files.length) {
    throw new Error("no tracked files to hash");
  }
  const blobs = hashFiles(workdir, files, tracked);
  return { digest: digestBlobs(blobs), blobs, count: files.length };
}

module.exports = { isGlob, strictGlob, listTracked, hashFiles, expandInputs, selectFiles, digestBlobs, treeDigest };


/***/ },

/***/ 646
(module, __unused_webpack_exports, __nccwpck_require__) {



const { stripBom } = __nccwpck_require__(664);

/**
 * @param {string} tag
 * @param {string} name
 * @returns {string}
 */
function attr(tag, name) {
  const match = tag.match(new RegExp(`(?:^|\\s)${name}\\s*=\\s*"([^"]*)"`, "i"));
  if (match) {
    return match[1];
  }
  const single = tag.match(new RegExp(`(?:^|\\s)${name}\\s*=\\s*'([^']*)'`, "i"));
  return single ? single[1] : "";
}

/**
 * @param {unknown} value
 * @returns {number | null}
 */
function parseCount(value) {
  const text = String(value || "").trim();
  if (!text || !/^[0-9]+$/.test(text)) {
    return null;
  }
  return Number(text);
}

/**
 * @param {unknown} xml
 * @returns {{ status: "counted" | "error", executed: number | null, skipped: number | null, failed: number | null, message: string }}
 */
function parseTrxCounts(xml) {
  const text = stripBom(xml);
  if (!String(text).trim()) {
    return { status: "error", executed: null, skipped: null, failed: null, message: "TRX file is empty" };
  }
  const counters = text.match(/<Counters\b([^>]*)\/?>/i);
  if (!counters) {
    return { status: "error", executed: null, skipped: null, failed: null, message: "TRX file has no Counters element" };
  }
  const total = parseCount(attr(counters[1], "total"));
  const executedAttr = parseCount(attr(counters[1], "executed"));
  const passed = parseCount(attr(counters[1], "passed")) || 0;
  const failed = ["failed", "error", "timeout", "aborted"].reduce(
    (sum, name) => sum + (parseCount(attr(counters[1], name)) || 0),
    0,
  );
  const notExecuted = parseCount(attr(counters[1], "notExecuted")) || 0;
  if (total == null && executedAttr == null) {
    return { status: "error", executed: null, skipped: null, failed: null, message: "TRX Counters are missing total and executed" };
  }
  const executed = executedAttr != null ? executedAttr : passed + failed;
  const skipped = notExecuted;
  if (total != null && executed > total) {
    return {
      status: "error",
      executed: null,
      skipped: null,
      failed: null,
      message: "TRX executed count is larger than total",
    };
  }
  return {
    status: "counted",
    executed,
    skipped,
    failed,
    message: "trx Counters",
  };
}

module.exports = { parseTrxCounts };


/***/ },

/***/ 844
(module, __unused_webpack_exports, __nccwpck_require__) {



const { errorMessage, InputError } = __nccwpck_require__(357);

const TRUE_ALIASES = ["1", "true", "yes", "on"];
const FALSE_ALIASES = ["0", "false", "no", "off"];
const KNOWN_TOOLCHAINS = ["rust", "python-uv", "node", "dotnet"];
const KNOWN_SHELLS = ["bash", "pwsh"];

/**
 * @param {unknown} value
 * @returns {string}
 */
function textOf(value) {
  return value == null ? "" : String(value);
}

/**
 * @param {unknown} raw
 * @param {string} name
 * @param {{ required?: boolean, defaultValue?: boolean }} [options]
 * @returns {boolean}
 */
function parseBoolean(raw, name, options) {
  const opts = options || {};
  const original = textOf(raw);
  const text = original.trim().toLowerCase();
  if (!text) {
    if (opts.required) {
      throw new InputError(`${name} is required and must be true or false`);
    }
    return Boolean(opts.defaultValue);
  }
  if (TRUE_ALIASES.includes(text)) {
    return true;
  }
  if (FALSE_ALIASES.includes(text)) {
    return false;
  }
  throw new InputError(
    `${name} must be true or false (aliases 1/yes/on and 0/no/off); got ${JSON.stringify(original)}`,
  );
}

/**
 * @param {unknown} raw
 * @param {string} name
 * @param {string[]} allowed
 * @param {string} fallback
 * @returns {string}
 */
function parseEnum(raw, name, allowed, fallback) {
  const text = textOf(raw).trim();
  if (!text) {
    return fallback;
  }
  if (!allowed.includes(text)) {
    throw new InputError(`${name} must be ${allowed.join(", ")}; got ${JSON.stringify(raw)}`);
  }
  return text;
}

/**
 * @param {unknown} raw
 * @param {string} [name]
 * @returns {string}
 */
function parseShell(raw, name) {
  const label = name || "shell";
  const text = textOf(raw).trim();
  const value = text || "bash";
  if (!KNOWN_SHELLS.includes(value)) {
    throw new InputError(`${label} must be bash or pwsh; got ${JSON.stringify(textOf(raw))}`);
  }
  return value;
}

/**
 * @param {unknown} raw
 * @param {string} [name]
 * @returns {string[]}
 */
function parseToolchains(raw, name) {
  const label = name || "toolchains";
  const text = textOf(raw).trim();
  if (!text) {
    return [];
  }
  const items = text.split(",").map((item) => item.trim());
  const seen = new Set();
  /** @type {string[]} */
  const out = [];
  for (const item of items) {
    if (!item) {
      throw new InputError(`${label} contains an empty name`);
    }
    if (!KNOWN_TOOLCHAINS.includes(item)) {
      throw new InputError(
        `${label} contains unknown name ${JSON.stringify(item)}; allowed: ${KNOWN_TOOLCHAINS.join(",")}`,
      );
    }
    if (seen.has(item)) {
      throw new InputError(`${label} repeats ${JSON.stringify(item)}`);
    }
    seen.add(item);
    out.push(item);
  }
  return out;
}

/**
 * @param {unknown} raw
 * @param {string} [name]
 * @returns {string[] | null}
 */
function parseRunsOn(raw, name) {
  const label = name || "runs-on";
  const text = textOf(raw).trim();
  if (!text) {
    return null;
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new InputError(`${label} must be a JSON array of runner labels: ${errorMessage(err)}`);
  }
  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new InputError(`${label} must be a non-empty JSON array of runner labels`);
  }
  for (const item of parsed) {
    if (typeof item !== "string" || !item.trim()) {
      throw new InputError(`${label} must be a non-empty JSON array of non-empty strings`);
    }
  }
  return parsed.map((item) => String(item).trim());
}

/**
 * @param {{ light?: boolean, lightRunsOn?: unknown, runsOn?: unknown, isPrivate?: boolean }} input
 * @returns {string}
 */
function resolveJobRunsOn(input) {
  const lightRunsOn = textOf(input.lightRunsOn).trim();
  const runsOn = textOf(input.runsOn).trim();
  if (input.light && lightRunsOn) {
    parseRunsOn(lightRunsOn, "light-runs-on");
    return lightRunsOn;
  }
  if (runsOn) {
    parseRunsOn(runsOn, "runs-on");
    return runsOn;
  }
  return input.isPrivate ? '["self-hosted"]' : '["ubuntu-latest"]';
}

/**
 * @param {unknown} raw
 * @param {string} name
 * @returns {boolean}
 */
function parseTrueFalse(raw, name) {
  const original = textOf(raw);
  const text = original.trim();
  if (!text || text === "false") {
    return false;
  }
  if (text === "true") {
    return true;
  }
  throw new InputError(`${name} must be true or false; got ${JSON.stringify(original)}`);
}

/**
 * @param {unknown} raw
 * @param {string} name
 * @param {number | null} [defaultValue]
 * @returns {number}
 */
function parseNonNegativeInt(raw, name, defaultValue) {
  const original = textOf(raw).trim();
  if (!original) {
    if (defaultValue == null) {
      throw new InputError(`${name} is required and must be an integer >= 0`);
    }
    return defaultValue;
  }
  if (!/^[0-9]+$/.test(original)) {
    throw new InputError(`${name} must be an integer >= 0; got ${JSON.stringify(textOf(raw))}`);
  }
  return Number(original);
}

/**
 * @param {unknown} raw
 * @param {string} name
 * @param {number | null} [defaultValue]
 * @returns {number}
 */
function parsePositiveInt(raw, name, defaultValue) {
  const value = parseNonNegativeInt(raw, name, defaultValue);
  if (value < 1) {
    throw new InputError(`${name} must be an integer >= 1; got ${JSON.stringify(textOf(raw))}`);
  }
  return value;
}

/**
 * @param {Record<string, unknown> | null | undefined} inputs
 * @returns {Record<string, unknown>}
 */
function validateProvided(inputs) {
  const src = inputs || {};
  /** @type {Record<string, unknown>} */
  const checked = {};
  if (Object.prototype.hasOwnProperty.call(src, "shell") && textOf(src.shell).trim()) {
    checked.shell = parseShell(src.shell, "shell");
  }
  if (Object.prototype.hasOwnProperty.call(src, "toolchains")) {
    checked.toolchains = parseToolchains(src.toolchains, "toolchains");
  }
  if (Object.prototype.hasOwnProperty.call(src, "runs-on") || Object.prototype.hasOwnProperty.call(src, "runsOn")) {
    checked.runsOn = parseRunsOn(src["runs-on"] != null ? src["runs-on"] : src.runsOn, "runs-on");
  }
  if (Object.prototype.hasOwnProperty.call(src, "fail-closed") || Object.prototype.hasOwnProperty.call(src, "failClosed")) {
    const raw = src["fail-closed"] != null ? src["fail-closed"] : src.failClosed;
    checked.failClosed = parseBoolean(raw, "fail-closed", { defaultValue: false });
  }
  if (Object.prototype.hasOwnProperty.call(src, "require-all-needs") || Object.prototype.hasOwnProperty.call(src, "requireAllNeeds")) {
    const raw = src["require-all-needs"] != null ? src["require-all-needs"] : src.requireAllNeeds;
    checked.requireAllNeeds = parseBoolean(raw, "require-all-needs", { defaultValue: false });
  }
  for (const key of ["rust", "python-uv", "node", "dotnet", "force-isolation"]) {
    if (Object.prototype.hasOwnProperty.call(src, key)) {
      checked[key] = parseBoolean(src[key], key, { defaultValue: false });
    }
  }
  if (Object.prototype.hasOwnProperty.call(src, "warmup")) {
    checked.warmup = parseNonNegativeInt(src.warmup, "warmup", 12);
  }
  if (Object.prototype.hasOwnProperty.call(src, "repeats")) {
    checked.repeats = parsePositiveInt(src.repeats, "repeats", 200);
  }
  if (Object.prototype.hasOwnProperty.call(src, "static-check") || Object.prototype.hasOwnProperty.call(src, "staticCheck")) {
    const raw = src["static-check"] != null ? src["static-check"] : src.staticCheck;
    checked.staticCheck = parseStaticCheck(raw);
  }
  if (Object.prototype.hasOwnProperty.call(src, "zero-work-guard") || Object.prototype.hasOwnProperty.call(src, "zeroWorkGuard")) {
    const raw = src["zero-work-guard"] != null ? src["zero-work-guard"] : src.zeroWorkGuard;
    checked.zeroWorkGuard = parseZeroWorkGuard(raw);
  }
  return checked;
}

/**
 * @param {unknown} raw
 * @returns {string}
 */
function parseStaticCheck(raw) {
  const text = textOf(raw).trim() || "off";
  if (text !== "off" && text !== "enforce" && text !== "report") {
    throw new InputError(`static-check must be off, enforce, or report; got ${JSON.stringify(raw)}`);
  }
  return text;
}

/**
 * @param {unknown} raw
 * @returns {string}
 */
function parseZeroWorkGuard(raw) {
  const text = textOf(raw).trim() || "off";
  if (text !== "off" && text !== "enforce" && text !== "report") {
    throw new InputError(`zero-work-guard must be off, enforce, or report; got ${JSON.stringify(raw)}`);
  }
  return text;
}

/**
 * @param {unknown} raw
 * @returns {string}
 */
function parseTestSelect(raw) {
  const text = textOf(raw).trim() || "off";
  if (text !== "off" && text !== "enforce" && text !== "report") {
    throw new InputError(`test-select must be off, enforce, or report; got ${JSON.stringify(raw)}`);
  }
  return text;
}

/**
 * @param {unknown} raw
 * @returns {string}
 */
function parseResultReuse(raw) {
  const text = textOf(raw).trim() || "off";
  if (text !== "off" && text !== "enforce" && text !== "report") {
    throw new InputError(`result-reuse must be off, enforce, or report; got ${JSON.stringify(raw)}`);
  }
  return text;
}

/**
 * Empty keeps tool defaults. Any other value must be an integer >= 1.
 * @param {unknown} raw
 * @returns {string}
 */
function parseMaxWorkers(raw) {
  const text = textOf(raw).trim();
  if (!text) {
    return "";
  }
  if (!/^[1-9][0-9]*$/.test(text)) {
    throw new InputError(`max-workers must be empty or an integer >= 1; got ${JSON.stringify(raw)}`);
  }
  return text;
}

/**
 * Workflow `if:` expressions compare raw input values, so a value that only
 * validates after trimming would select no step at all.
 *
 * @param {unknown} raw
 * @param {string} name
 * @param {(raw: unknown) => string} parse
 * @param {{ allowEmpty?: boolean }} [options]
 * @returns {string}
 */
function parseCanonical(raw, name, parse, options) {
  const text = textOf(raw);
  const value = parse(text);
  if (text === value || (text === "" && options && options.allowEmpty)) {
    return value;
  }
  throw new InputError(
    `${name} must be written exactly as ${JSON.stringify(value)} with no surrounding whitespace; got ${JSON.stringify(text)}`,
  );
}

module.exports = {
  parseCanonical,
  TRUE_ALIASES,
  FALSE_ALIASES,
  KNOWN_TOOLCHAINS,
  KNOWN_SHELLS,
  parseBoolean,
  parseEnum,
  parseShell,
  parseToolchains,
  parseRunsOn,
  resolveJobRunsOn,
  parseTrueFalse,
  parseNonNegativeInt,
  parsePositiveInt,
  parseStaticCheck,
  parseZeroWorkGuard,
  parseTestSelect,
  parseResultReuse,
  parseMaxWorkers,
  validateProvided,
};


/***/ },

/***/ 296
(module, __unused_webpack_exports, __nccwpck_require__) {



const fs = __nccwpck_require__(24);
const { parseZeroWorkGuard } = __nccwpck_require__(844);
const { isZeroWork } = __nccwpck_require__(818);
const { errorMessage } = __nccwpck_require__(357);
const { stripBom } = __nccwpck_require__(664);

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


/***/ },

/***/ 421
(module) {

module.exports = require("node:child_process");

/***/ },

/***/ 598
(module) {

module.exports = require("node:crypto");

/***/ },

/***/ 24
(module) {

module.exports = require("node:fs");

/***/ },

/***/ 760
(module) {

module.exports = require("node:path");

/***/ }

/******/ 	});
/************************************************************************/
/******/ 	// The module cache
/******/ 	var __webpack_module_cache__ = {};
/******/ 	
/******/ 	// The require function
/******/ 	function __nccwpck_require__(moduleId) {
/******/ 		// Check if module is in cache
/******/ 		var cachedModule = __webpack_module_cache__[moduleId];
/******/ 		if (cachedModule !== undefined) {
/******/ 			return cachedModule.exports;
/******/ 		}
/******/ 		// Create a new module (and put it into the cache)
/******/ 		var module = __webpack_module_cache__[moduleId] = {
/******/ 			// no module.id needed
/******/ 			// no module.loaded needed
/******/ 			exports: {}
/******/ 		};
/******/ 	
/******/ 		// Execute the module function
/******/ 		var threw = true;
/******/ 		try {
/******/ 			__webpack_modules__[moduleId](module, module.exports, __nccwpck_require__);
/******/ 			threw = false;
/******/ 		} finally {
/******/ 			if(threw) delete __webpack_module_cache__[moduleId];
/******/ 		}
/******/ 	
/******/ 		// Return the exports of the module
/******/ 		return module.exports;
/******/ 	}
/******/ 	
/************************************************************************/
/******/ 	/* webpack/runtime/asset-relocator-loader */
/******/ 	if (typeof __nccwpck_require__ !== 'undefined') __nccwpck_require__.ab = __dirname + "/";
/******/ 	
/************************************************************************/
/******/ 	
/******/ 	// startup
/******/ 	// Load entry module and return exports
/******/ 	// This entry module is referenced by other modules so it can't be inlined
/******/ 	var __webpack_exports__ = __nccwpck_require__(186);
/******/ 	module.exports = __webpack_exports__;
/******/ 	
/******/ })()
;