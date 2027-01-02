"use strict";

const fs = require("node:fs");
const path = require("node:path");
const core = require("../../../lib/action");
const { walkFiles, writeJson } = require("../../../lib/io");
const { clipExcerpt, clipLine } = require("../../../lib/redact");
const { parseJunit, suiteName, stripBom } = require("../../../lib/junit");
const { errorMessage } = require("../../../lib/errors");
const { loadWorkCounts } = require("../../../lib/counts");
const { parseZeroWorkGuard } = require("../../../lib/validate");
const { evaluateZeroWork, loadAllowFile, parseZeroWorkJobs, utcToday } = require("../../../lib/zero-work");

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

if (require.main === module) {
  run().catch((err) => core.setFailed(errorMessage(err)));
}

module.exports = { buildSummary, collectJunit, fetchRunJobs, matchApiJob, failingStepName, validateSummary };
