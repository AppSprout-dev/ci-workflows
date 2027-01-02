/******/ (() => { // webpackBootstrap
/******/ 	"use strict";
/******/ 	var __webpack_modules__ = ({

/***/ 785
(module, __unused_webpack_exports, __nccwpck_require__) {



const fs = __nccwpck_require__(24);
const path = __nccwpck_require__(760);
const core = __nccwpck_require__(536);
const { walkFiles, writeJson } = __nccwpck_require__(62);
const { clipExcerpt, clipLine } = __nccwpck_require__(283);
const { parseJunit, suiteName, stripBom } = __nccwpck_require__(664);
const { errorMessage } = __nccwpck_require__(357);
const { loadWorkCounts } = __nccwpck_require__(818);
const { parseZeroWorkGuard } = __nccwpck_require__(844);
const { evaluateZeroWork, loadAllowFile, parseZeroWorkJobs, utcToday } = __nccwpck_require__(296);

/**
 * @typedef {{ test_id: string | null, message: string, expected: string | null, actual: string | null, log_excerpt: string[] }} JunitFailure
 * @typedef {{ name?: string, conclusion?: string, steps?: { name?: string, conclusion?: string }[] }} ApiJob
 */

const SCHEMA_VERSION = "1.3.0";

/**
 * @param {Record<string, JunitFailure[]>} grouped
 * @param {string} key
 * @param {JunitFailure[]} parsed
 */
function indexJunit(grouped, key, parsed) {
  if (!key) {
    return;
  }
  grouped[key] = (grouped[key] || []).concat(parsed);
}

/**
 * @param {string} junitDir
 * @returns {Record<string, JunitFailure[]>}
 */
function collectJunit(junitDir) {
  /** @type {Record<string, JunitFailure[]>} */
  const grouped = {};
  for (const file of walkFiles(junitDir, (full) => full.endsWith(".xml"))) {
    const xml = stripBom(fs.readFileSync(file, "utf8"));
    const parent = path.basename(path.dirname(file));
    const fileKey = parent && parent !== path.basename(junitDir) ? parent : path.basename(file, ".xml");
    const parsed = parseJunit(xml).map((item) => ({
      ...item,
      message: clipLine(item.message),
      log_excerpt: clipExcerpt(item.log_excerpt),
    }));
    const keys = new Set([fileKey]);
    if (fileKey.startsWith("junit-")) {
      keys.add(fileKey.slice("junit-".length));
    }
    const named = suiteName(xml);
    if (named) {
      keys.add(named);
    }
    for (const key of keys) {
      indexJunit(grouped, key, parsed);
    }
  }
  return grouped;
}

/**
 * @param {Record<string, JunitFailure[]>} junit
 * @param {string} name
 * @returns {JunitFailure[]}
 */
function junitForJob(junit, name) {
  const found = junit[name] || junit[`junit-${name}`];
  // fast-gate uploads test-after-build results as junit-test.
  if (!found && name === "test-after-build") {
    return junit.test || [];
  }
  return found || [];
}

/**
 * @param {string} logDir
 * @param {string} job
 * @returns {string[]}
 */
function excerptFromLogs(logDir, job) {
  const files = walkFiles(logDir, (full) => full.endsWith(".txt") || full.includes(job));
  for (const file of files) {
    const lines = fs.readFileSync(file, "utf8").split(/\r?\n/);
    const interesting = lines.filter((line) => /error|fail|assert|exception/i.test(line));
    if (interesting.length) {
      return clipExcerpt(interesting);
    }
    if (lines.length) {
      return clipExcerpt(lines.slice(-8));
    }
  }
  return [];
}

/**
 * @param {ApiJob[] | unknown} apiJobs
 * @param {string} needName
 * @returns {ApiJob | null}
 */
function matchApiJob(apiJobs, needName) {
  const jobs = Array.isArray(apiJobs) ? apiJobs : [];
  return (
    jobs.find((job) => job && job.name === needName) ||
    jobs.find((job) => job && String(job.name || "").endsWith(` / ${needName}`)) ||
    jobs.find((job) => job && String(job.name || "").endsWith(`/${needName}`)) ||
    null
  );
}

/**
 * @param {ApiJob | null} apiJob
 * @returns {string | null}
 */
function failingStepName(apiJob) {
  if (!apiJob || !Array.isArray(apiJob.steps)) {
    return null;
  }
  const failed = apiJob.steps.find((step) => step && step.conclusion === "failure");
  return failed && failed.name ? String(failed.name) : null;
}

/**
 * @param {unknown} raw
 * @returns {ApiJob[]}
 */
function parseJobsPayload(raw) {
  if (!raw) {
    return [];
  }
  const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
  if (Array.isArray(parsed)) {
    return /** @type {ApiJob[]} */ (parsed);
  }
  if (parsed && typeof parsed === "object" && Array.isArray(/** @type {{ jobs?: unknown }} */ (parsed).jobs)) {
    return /** @type {ApiJob[]} */ (/** @type {{ jobs: unknown[] }} */ (parsed).jobs);
  }
  return [];
}

/**
 * @param {{ token?: string, repo?: string, runId?: string, apiUrl?: string, fetchImpl?: typeof fetch }} opts
 * @returns {Promise<ApiJob[]>}
 */
async function fetchRunJobs({ token, repo, runId, apiUrl, fetchImpl }) {
  if (!token || !repo || !runId) {
    return [];
  }
  const fetchFn = fetchImpl || globalThis.fetch;
  if (typeof fetchFn !== "function") {
    return [];
  }
  const jobs = [];
  const base = String(apiUrl || "https://api.github.com").replace(/\/$/, "");
  for (let page = 1; page <= 10; page += 1) {
    const url = `${base}/repos/${repo}/actions/runs/${runId}/jobs?per_page=100&page=${page}&filter=latest`;
    const response = await fetchFn(url, {
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${token}`,
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "AppSprout-dev-ci-summary",
      },
    });
    if (!response.ok) {
      throw new Error(`jobs API returned ${response.status}`);
    }
    const payload = await response.json();
    const batch = Array.isArray(payload.jobs) ? payload.jobs : [];
    jobs.push(...batch);
    if (batch.length < 100) {
      break;
    }
  }
  return jobs;
}

/**
 * @param {{ needs: Record<string, { result?: string, outputs?: Record<string, unknown> }>, junitDir: string, logDir: string, env: NodeJS.ProcessEnv, apiJobs?: ApiJob[], staticCheck?: Record<string, unknown> | null, workCounts?: Record<string, import("../../../lib/counts").WorkCount>, zeroWorkGuard?: string, zeroWorkJobs?: string, allowJobs?: { job: string, reason: string, expires: string | null }[], testCommand?: string, testSelection?: Record<string, unknown> | null, resultReuse?: Record<string, unknown> | null }} input
 */
function buildSummary({ needs, junitDir, logDir, env, apiJobs, staticCheck, workCounts, zeroWorkGuard, zeroWorkJobs, allowJobs, testCommand, testSelection, resultReuse }) {
  const jobs = [];
  const failedJobs = [];
  const junit = collectJunit(junitDir);

  for (const [name, payload] of Object.entries(needs || {})) {
    const result = payload && payload.result ? String(payload.result) : "";
    const outputs = (payload && payload.outputs) || {};
    /** @type {{ job: string, result: string, outcome?: string, reused_from_run?: string, work?: Record<string, unknown> }} */
    const jobRow = { job: name, result };
    if (outputs.outcome === "ran" || outputs.outcome === "reused") {
      jobRow.outcome = String(outputs.outcome);
    }
    if (outputs.reused_from_run) {
      jobRow.reused_from_run = String(outputs.reused_from_run);
    }
    jobs.push(jobRow);
    if (result === "cancelled") {
      failedJobs.push({
        job: name,
        step: null,
        test_id: null,
        message: `job ${name} was cancelled or timed out`,
        expected: "success or intentional skip",
        actual: result,
        log_excerpt: excerptFromLogs(logDir, name),
      });
      continue;
    }
    if (result !== "failure") {
      continue;
    }
    const step = failingStepName(matchApiJob(apiJobs, name));
    const junitFailures = junitForJob(junit, name);
    if (junitFailures.length) {
      for (const item of junitFailures) {
        failedJobs.push({
          job: name,
          step,
          test_id: item.test_id || null,
          message: item.message,
          expected: item.expected,
          actual: item.actual,
          log_excerpt: item.log_excerpt || [],
        });
      }
    } else {
      failedJobs.push({
        job: name,
        step,
        test_id: null,
        message: `job ${name} result is ${result}`,
        expected: "success or intentional skip",
        actual: result,
        log_excerpt: excerptFromLogs(logDir, name),
      });
    }
  }

  let conclusion = "success";
  if (jobs.some((item) => item.result === "failure")) {
    conclusion = "failure";
  } else if (jobs.some((item) => item.result === "cancelled")) {
    conclusion = "cancelled";
  }

  if (staticCheck && Array.isArray(staticCheck.findings)) {
    for (const raw of staticCheck.findings) {
      const finding = /** @type {{ baseline?: boolean, file?: string, line?: number, column?: number, rule?: string, tool?: string, severity?: string, message?: string }} */ (
        raw
      );
      if (finding.baseline) {
        continue;
      }
      failedJobs.push({
        job: "changes",
        step: "Run static-check",
        test_id: null,
        message: String(finding.message || "static-check finding"),
        expected: null,
        actual: null,
        log_excerpt: [],
        file: finding.file || null,
        line: finding.line == null ? null : Number(finding.line),
        column: finding.column == null ? null : Number(finding.column),
        rule: finding.rule || null,
        tool: finding.tool || null,
        severity: finding.severity || null,
      });
    }
  }

  const guardMode = parseZeroWorkGuard(zeroWorkGuard);
  /** @type {ReturnType<typeof evaluateZeroWork> | null} */
  let zeroWork = null;
  if (guardMode !== "off") {
    zeroWork = evaluateZeroWork({
      needs,
      commands: { test: testCommand || "" },
      mode: guardMode,
      guardedJobs: parseZeroWorkJobs(zeroWorkJobs),
      workCounts: workCounts || {},
      allowJobs: allowJobs || [],
      today: utcToday(),
      skipEmptyTestCommand: true,
    });
    for (const jobRow of jobs) {
      const record = zeroWork.records[jobRow.job];
      if (record) {
        jobRow.work = {
          kind: record.kind,
          source: record.source,
          executed: record.executed,
          skipped: record.skipped,
          files_checked: record.files_checked,
          status: record.status,
          guard: record.guard,
          verdict: record.verdict,
        };
      }
    }
    if (guardMode === "enforce") {
      for (const job of zeroWork.failedJobs) {
        const record = zeroWork.records[job];
        failedJobs.push({
          job,
          step: null,
          test_id: null,
          message: record && record.reason ? `zero-work: ${job} ${record.reason}` : `zero-work: ${job} did no counted work`,
          expected: "executed > 0",
          actual: record && record.executed != null ? String(record.executed) : record ? record.status : "missing",
          log_excerpt: [],
          rule: "zero-work",
        });
      }
    }
  }

  if (guardMode === "enforce" && zeroWork && zeroWork.failed) {
    conclusion = "failure";
  }

  /** @type {{ schema_version: string, repo: string, sha: string, run_id: string, run_attempt: number, workflow: string, conclusion: string, jobs: { job: string, result: string, outcome?: string, reused_from_run?: string, work?: Record<string, unknown> }[], failed_jobs: { job: string, step: string | null, test_id: string | null, message: string, expected: string | null, actual: string | null, log_excerpt: string[], file?: string | null, line?: number | null, column?: number | null, rule?: string | null, tool?: string | null, severity?: string | null }[], static_check?: Record<string, unknown>, zero_work_guard?: { mode: string, guarded_jobs: string[], failed_jobs: string[] }, test_selection?: Record<string, unknown>, result_reuse?: Record<string, unknown> }} */
  const summary = {
    schema_version: SCHEMA_VERSION,
    repo: env.GITHUB_REPOSITORY || "",
    sha: env.GITHUB_SHA || "",
    run_id: env.GITHUB_RUN_ID || "",
    run_attempt: Number(env.GITHUB_RUN_ATTEMPT || "1"),
    workflow: env.GITHUB_WORKFLOW || "",
    conclusion,
    jobs,
    failed_jobs: failedJobs,
  };
  const changes = (needs && needs.changes) || {};
  const outputs = changes.outputs || {};
  const staticResult = outputs.static_check == null ? "" : String(outputs.static_check);
  if (staticResult && staticResult !== "off") {
    summary.static_check = {
      result: staticResult,
      mode: staticCheck && staticCheck.mode ? staticCheck.mode : undefined,
      scope: staticCheck && staticCheck.scope ? staticCheck.scope : undefined,
      tools: staticCheck && Array.isArray(staticCheck.tools) ? staticCheck.tools : undefined,
      findings: staticCheck && Array.isArray(staticCheck.findings) ? staticCheck.findings.length : undefined,
      new_findings: staticCheck && staticCheck.new_findings != null ? staticCheck.new_findings : undefined,
      baseline_findings:
        staticCheck && staticCheck.baseline_findings != null ? staticCheck.baseline_findings : undefined,
    };
  }
  if (zeroWork) {
    summary.zero_work_guard = {
      mode: zeroWork.mode,
      guarded_jobs: zeroWork.guardedJobs,
      failed_jobs: zeroWork.failedJobs,
    };
  }
  if (testSelection && typeof testSelection === "object") {
    summary.test_selection = testSelection;
  }
  if (resultReuse && typeof resultReuse === "object") {
    summary.result_reuse = resultReuse;
  }
  return summary;
}

/**
 * @param {unknown} summary
 * @returns {boolean}
 */
function validateSummary(summary) {
  if (!summary || typeof summary !== "object") {
    return false;
  }
  const doc = /** @type {{ schema_version?: string, jobs?: unknown, failed_jobs?: unknown }} */ (summary);
  // Minor versions only add fields.
  if (typeof doc.schema_version !== "string" || !/^1\.\d+\.\d+$/.test(doc.schema_version)) {
    return false;
  }
  return Array.isArray(doc.jobs) && Array.isArray(doc.failed_jobs);
}

/**
 * @param {string} filePath
 * @returns {Record<string, unknown> | null}
 */
function readOptionalJson(filePath) {
  if (!filePath || !fs.existsSync(filePath)) {
    return null;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

async function run() {
  const needs = JSON.parse(core.getInput("needs-json", { required: true }));
  const junitDir = core.getInput("junit-dir") || "junit-artifacts";
  const logDir = core.getInput("log-dir") || "job-logs";
  const outputPath = core.getInput("output-path") || "ci-summary.json";
  const token = core.getInput("github-token") || process.env.GITHUB_TOKEN || "";
  /** @type {ApiJob[]} */
  let apiJobs = [];
  const jobsJson = core.getInput("jobs-json");
  if (jobsJson) {
    apiJobs = parseJobsPayload(jobsJson);
  } else if (token) {
    try {
      apiJobs = await fetchRunJobs({
        token,
        repo: process.env.GITHUB_REPOSITORY,
        runId: process.env.GITHUB_RUN_ID,
        apiUrl: process.env.GITHUB_API_URL,
      });
    } catch (err) {
      core.info(`ci-summary: jobs API unavailable (${errorMessage(err)}); failed_jobs[].step stays null`);
      apiJobs = [];
    }
  } else {
    core.info("ci-summary: no github-token; failed_jobs[].step stays null unless jobs-json is provided");
  }
  const staticCheckPath = core.getInput("static-check-json");
  /** @type {Record<string, unknown> | null} */
  let staticCheck = null;
  if (staticCheckPath && fs.existsSync(staticCheckPath)) {
    staticCheck = JSON.parse(fs.readFileSync(staticCheckPath, "utf8"));
  }
  const zeroWorkGuard = parseZeroWorkGuard(core.getInput("zero-work-guard"));
  const workCountDir = core.getInput("work-count-dir");
  const allowPath = core.getInput("zero-work-allow-file") || ".ci/zero-work-allow.json";
  const summary = buildSummary({
    needs,
    junitDir,
    logDir,
    env: process.env,
    apiJobs,
    staticCheck,
    workCounts: zeroWorkGuard === "off" ? {} : loadWorkCounts(workCountDir),
    zeroWorkGuard,
    zeroWorkJobs: core.getInput("zero-work-jobs"),
    allowJobs: zeroWorkGuard === "off" ? [] : loadAllowFile(allowPath).jobs,
    testCommand: core.getInput("test-command"),
    testSelection: readOptionalJson(core.getInput("test-select-json")),
    resultReuse: readOptionalJson(core.getInput("result-reuse-json")),
  });
  writeJson(outputPath, summary);
  core.info(JSON.stringify(summary, null, 2));
  core.setOutput("conclusion", summary.conclusion);
  core.setOutput("summary-path", outputPath);

  const lines = [
    `schema: ${summary.schema_version}`,
    `repo: ${summary.repo}`,
    `sha: ${summary.sha}`,
    `run: ${summary.run_id} attempt ${summary.run_attempt}`,
    `conclusion: ${summary.conclusion}`,
  ];
  const summaryWriter = core.summary.addHeading("CI summary", 2).addList(lines);
  if (summary.failed_jobs.length) {
    summaryWriter.addHeading("Failed jobs", 3).addList(
      summary.failed_jobs.map((item) => {
        const testId = item.test_id || "(no test id)";
        const step = item.step || "(no step)";
        return `${item.job} / ${step} / ${testId}: ${item.message}`;
      }),
    );
  } else {
    summaryWriter.addRaw("No failed jobs.\n");
  }
  const selection = summary.test_selection && typeof summary.test_selection === "object" ? summary.test_selection : null;
  const reuse = summary.result_reuse && typeof summary.result_reuse === "object" ? summary.result_reuse : null;
  /** @type {string[]} */
  const reportLines = [];
  if (selection && selection.select_mode === "report") {
    const missed =
      selection.would_have_missed == null
        ? `unknown (${selection.junit_status || "no JUnit"})`
        : selection.would_have_missed
          ? `yes: ${Array.isArray(selection.missed_tests) ? selection.missed_tests.join(", ") : ""}`
          : "no";
    reportLines.push(`test-select report ran the full suite; would-have-missed: ${missed}`);
  }
  if (reuse && reuse.reuse_mode === "report") {
    const correct =
      reuse.reuse_would_have_been_correct == null
        ? "not applicable"
        : reuse.reuse_would_have_been_correct
          ? "yes"
          : "no";
    reportLines.push(
      `result-reuse report ran the job; would-reuse: ${reuse.would_reuse ? "yes" : "no"}; source run: ${reuse.reused_from_run || "none"}; reuse would have been correct: ${correct}`,
    );
  }
  if (reportLines.length) {
    summaryWriter.addHeading("Report mode", 3).addList(reportLines);
  }
  await summaryWriter.write();
}

if (require.main === require.cache[eval('__filename')]) {
  run().catch((err) => core.setFailed(errorMessage(err)));
}

module.exports = { buildSummary, collectJunit, fetchRunJobs, matchApiJob, failingStepName, validateSummary };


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

/***/ 62
(module, __unused_webpack_exports, __nccwpck_require__) {



const fs = __nccwpck_require__(24);
const path = __nccwpck_require__(760);

/**
 * @param {string} filePath
 * @param {unknown} fallback
 * @returns {unknown}
 */
function readJson(filePath, fallback) {
  if (!filePath || !fs.existsSync(filePath)) {
    return fallback;
  }
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

/**
 * @param {string} filePath
 * @param {unknown} value
 */
function writeJson(filePath, value) {
  fs.mkdirSync(path.dirname(path.resolve(filePath)), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

/**
 * @param {string} dir
 * @param {(full: string) => boolean} [predicate]
 * @returns {string[]}
 */
function walkFiles(dir, predicate) {
  /** @type {string[]} */
  const out = [];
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
      } else if (!predicate || predicate(full)) {
        out.push(full);
      }
    }
  };
  walk(dir);
  return out.sort();
}

module.exports = { readJson, writeJson, walkFiles };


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

/***/ 283
(module) {



const SECRET_RE =
  /(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|Bearer\s+[A-Za-z0-9._\-]+|x-access-token:[^@\s]+)/gi;

const MAX_LINE_LEN = 240;
const MAX_EXCERPT_LINES = 8;

/**
 * @param {unknown} text
 * @returns {string}
 */
function redact(text) {
  return String(text || "").replace(SECRET_RE, "[redacted]");
}

/**
 * @param {unknown} text
 * @returns {string}
 */
function clipLine(text) {
  const cleaned = redact(String(text || "").replace(/\r?\n$/, ""));
  if (cleaned.length > MAX_LINE_LEN) {
    return `${cleaned.slice(0, MAX_LINE_LEN - 3)}...`;
  }
  return cleaned;
}

/**
 * @param {unknown[] | null | undefined} lines
 * @returns {string[]}
 */
function clipExcerpt(lines) {
  return (lines || []).slice(0, MAX_EXCERPT_LINES).map(clipLine);
}

module.exports = { redact, clipLine, clipExcerpt, MAX_EXCERPT_LINES };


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
/******/ 	var __webpack_exports__ = __nccwpck_require__(785);
/******/ 	module.exports = __webpack_exports__;
/******/ 	
/******/ })()
;