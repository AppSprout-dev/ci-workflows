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

/**
 * @typedef {{ test_id: string | null, message: string, expected: string | null, actual: string | null, log_excerpt: string[] }} JunitFailure
 * @typedef {{ name?: string, conclusion?: string, steps?: { name?: string, conclusion?: string }[] }} ApiJob
 */

const SCHEMA_VERSION = "1.1.0";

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
  return junit[name] || junit[`junit-${name}`] || [];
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
 * @param {{ needs: Record<string, { result?: string, outputs?: Record<string, unknown> }>, junitDir: string, logDir: string, env: NodeJS.ProcessEnv, apiJobs?: ApiJob[], staticCheck?: Record<string, unknown> | null }} input
 */
function buildSummary({ needs, junitDir, logDir, env, apiJobs, staticCheck }) {
  const jobs = [];
  const failedJobs = [];
  const junit = collectJunit(junitDir);

  for (const [name, payload] of Object.entries(needs || {})) {
    const result = payload && payload.result ? String(payload.result) : "";
    const outputs = (payload && payload.outputs) || {};
    /** @type {{ job: string, result: string, outcome?: string, reused_from_run?: string }} */
    const jobRow = { job: name, result };
    if (outputs.outcome === "ran" || outputs.outcome === "reused") {
      jobRow.outcome = String(outputs.outcome);
    }
    if (outputs.reused_from_run) {
      jobRow.reused_from_run = String(outputs.reused_from_run);
    }
    jobs.push(jobRow);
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

  /** @type {{ schema_version: string, repo: string, sha: string, run_id: string, run_attempt: number, workflow: string, conclusion: string, jobs: { job: string, result: string, outcome?: string, reused_from_run?: string }[], failed_jobs: { job: string, step: string | null, test_id: string | null, message: string, expected: string | null, actual: string | null, log_excerpt: string[], file?: string | null, line?: number | null, column?: number | null, rule?: string | null, tool?: string | null, severity?: string | null }[], static_check?: Record<string, unknown> }} */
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
  if (doc.schema_version !== "1.0.0" && doc.schema_version !== "1.1.0") {
    return false;
  }
  return Array.isArray(doc.jobs) && Array.isArray(doc.failed_jobs);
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
  const summary = buildSummary({
    needs,
    junitDir,
    logDir,
    env: process.env,
    apiJobs,
    staticCheck,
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

module.exports = { getInput, setOutput, setFailed, info, error, summary };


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

module.exports = { errorMessage };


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

module.exports = { parseJunit, parseJunitCounts, suiteName, stripBom };


/***/ },

/***/ 283
(module) {



const SECRET_RE =
  /(ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|Bearer\s+[A-Za-z0-9._\-]+|x-access-token:[^@\s]+)/gi;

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