/******/ (() => { // webpackBootstrap
/******/ 	"use strict";
/******/ 	var __webpack_modules__ = ({

/***/ 897
(module, __unused_webpack_exports, __nccwpck_require__) {



const fs = __nccwpck_require__(24);
const path = __nccwpck_require__(760);
const core = __nccwpck_require__(536);
const { errorMessage } = __nccwpck_require__(357);
const {
  eligibility,
  shadowDecision,
  configChanged,
} = __nccwpck_require__(220);
const { computeReuseKey, jobKeyOptions, engineIdentity, DEFAULT_WORKFLOW } = __nccwpck_require__(386);
const { trustFor, findRecord, isForeignRun } = __nccwpck_require__(44);

/**
 * @param {string} filePath
 */
function readReuseConfig(filePath) {
  if (!filePath || !fs.existsSync(filePath)) {
    return { jobs: {} };
  }
  const raw = JSON.parse(fs.readFileSync(filePath, "utf8"));
  if (!raw || typeof raw !== "object") {
    throw new Error("reuse config must be an object");
  }
  return raw;
}

async function run() {
  const workdir = core.getInput("working-directory") || ".";
  const jobId = core.getInput("job-id", { required: true });
  const command = core.getInput("command") || "";
  const configPath = core.getInput("config") || ".ci/reuse.json";
  const recordDir = core.getInput("record-dir") || path.join(process.env.CI_RUNNER_CACHE_ROOT || process.env.RUNNER_TEMP || ".", "result-reuse");
  const workflowPath = core.getInput("workflow-path") || DEFAULT_WORKFLOW;
  const baseSha = core.getInput("base-sha") || "";
  const kind = core.getInput("kind") || jobId;
  const extraRaw = core.getInput("extra-json") || "";
  try {
    /** @type {Record<string, unknown>} */
    let extra = {};
    if (extraRaw) {
      extra = JSON.parse(extraRaw);
    }
    const config = readReuseConfig(path.resolve(workdir, configPath));
    const job = (config.jobs && config.jobs[jobId]) || { inputs: [] };
    const eligible = eligibility(jobId, {
      kind,
      nondeterministic: Boolean(job.nondeterministic),
      inputs: job.inputs || [],
      fork: String(process.env.GITHUB_EVENT_NAME || "") === "pull_request" && Boolean(job.fork) || isForeignRun(process.env),
    });
    let decision = { prediction: "would-run", reason: eligible.reason, skip: false };
    if (eligible.eligible) {
      const options = jobKeyOptions(job);
      const key = computeReuseKey({
        jobId,
        command,
        args: options.args,
        inputs: options.inputs,
        exclude: options.exclude,
        workdir,
        reuseConfigPath: configPath,
        workflowPath,
        ciWorkflowsSha: core.getInput("ci-workflows-sha") || engineIdentity(__dirname),
        envNames: options.envNames,
        extra,
      });
      const { record } = findRecord(
        {
          root: recordDir,
          repository: String(process.env.GITHUB_REPOSITORY || ""),
          trust: trustFor(process.env, core.getInput("integration-branch")),
          hmacKey: core.getInput("hmac-key"),
          maxAgeHours: options.maxAgeHours,
        },
        key.key,
      );
      const changed = configChanged(workdir, baseSha, [configPath, workflowPath, ...Object.keys(key.payload.inputs)]);
      decision = shadowDecision({
        eligible: true,
        reason: eligible.reason,
        record,
        configChanged: changed,
      });
      core.setOutput("key", key.key);
    }
    core.setOutput("prediction", decision.prediction);
    core.setOutput("skip", "false");
    core.info(`shadow-reuse: ${decision.prediction}; ${decision.reason}; job still runs in full`);
    await core.summary
      .addHeading("shadow-reuse", 2)
      .addList([
        `job: ${jobId}`,
        `prediction: ${decision.prediction}`,
        decision.reason,
        "shadow mode never skips or changes the job result",
      ])
      .write();
  } catch (err) {
    core.setOutput("prediction", "would-run");
    core.setOutput("skip", "false");
    core.info(`shadow-reuse: would-run; ${errorMessage(err)}; job still runs in full`);
  }
}

if (require.main === require.cache[eval('__filename')]) {
  run().catch((err) => {
    core.info(`shadow-reuse: would-run; ${errorMessage(err)}; job still runs in full`);
  });
}

module.exports = { run };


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

/***/ 386
(module, __unused_webpack_exports, __nccwpck_require__) {



const fs = __nccwpck_require__(24);
const os = __nccwpck_require__(161);
const path = __nccwpck_require__(760);
const { spawnSync } = __nccwpck_require__(421);
const { InputError } = __nccwpck_require__(357);
const { treeDigest, isGlob, strictGlob, digestBlobs } = __nccwpck_require__(955);
const { isForeignRun, DEFAULT_MAX_AGE_HOURS } = __nccwpck_require__(44);
const {
  computeKey,
  eligibility,
  writeRecord,
  readRecord,
  detectToolchains,
  fileSha256,
  sha256Canonical,
} = __nccwpck_require__(220);

/**
 * @param {string} eventName
 * @param {NodeJS.ProcessEnv} [env]
 */
function isForkPullRequest(eventName, env) {
  const vars = env || process.env;
  return isForeignRun({ ...vars, GITHUB_EVENT_NAME: String(eventName || vars.GITHUB_EVENT_NAME || "") });
}

/**
 * The caller workflow named by GITHUB_WORKFLOW_REF, when it is in this checkout.
 * @param {string} workdir
 * @param {string} configured
 * @param {NodeJS.ProcessEnv} env
 */
function resolveWorkflowPath(workdir, configured, env) {
  if (configured && configured !== DEFAULT_WORKFLOW) {
    return configured;
  }
  const ref = String(env.GITHUB_WORKFLOW_REF || "");
  const prefix = `${env.GITHUB_REPOSITORY || ""}/`;
  if (env.GITHUB_REPOSITORY && ref.startsWith(prefix)) {
    const rel = ref.slice(prefix.length).split("@")[0];
    const root = env.GITHUB_WORKSPACE || workdir;
    const full = path.resolve(root, rel);
    if (rel && fs.existsSync(full)) {
      return full;
    }
  }
  return DEFAULT_WORKFLOW;
}

const DEFAULT_WORKFLOW = ".github/workflows/fast-gate.yml";
const REUSE_KEY_VERSION = 2;

/**
 * @param {{ jobId: string, command: string, args?: string[], inputs: string[], exclude?: unknown, workdir: string, reuseConfigPath: string, workflowPath: string, ciWorkflowsSha: string, envNames?: string[], extra?: Record<string, unknown>, repository?: string, env?: NodeJS.ProcessEnv, toolchains?: Record<string, string> }} input
 */
function computeReuseKey(input) {
  const env = input.env || process.env;
  const repository = String(input.repository || env.GITHUB_REPOSITORY || "");
  if (!repository) {
    throw new Error("repository identity is missing");
  }
  const cargoManifests = listCargoManifests(input.workdir);
  const envNames = cargoManifests.length
    ? [...new Set([...(input.envNames || []), ...CARGO_REUSE_ENV])]
    : input.envNames || [];
  const tree = treeDigest(input.workdir, {
    inputs: input.inputs || [],
    exclude: input.exclude,
    keep: [...cargoManifests, ...cargoRequiredInputs(input.workdir)],
  });
  const base = computeKey({
    jobId: input.jobId,
    command: input.command,
    args: input.args || [],
    inputs: [],
    blobs: tree.blobs,
    workdir: input.workdir,
    reuseConfigPath: input.reuseConfigPath,
    workflowPath: resolveWorkflowPath(input.workdir, input.workflowPath, env),
    ciWorkflowsSha: input.ciWorkflowsSha,
    toolchains: input.toolchains || detectToolchains(),
    envNames,
    env,
    repository,
    runnerImage: [env.ImageOS || env.RUNNER_OS || "", env.ImageVersion || "", os.release()].join("/"),
  });
  const payload = {
    ...base.payload,
    key_version: REUSE_KEY_VERSION,
    outer_tree: outerTree(input.workdir),
    ...(input.extra ? { extra: input.extra } : {}),
  };
  return { key: sha256Canonical({ ...payload, inputs: tree.digest }), payload };
}

/**
 * When workdir is a subdirectory, cover the rest of the repository too.
 * @param {string} workdir
 */
function outerTree(workdir) {
  const prefix = spawnSync("git", ["rev-parse", "--show-prefix"], { cwd: workdir, encoding: "utf8" });
  if (prefix.status !== 0) {
    throw new Error("could not locate the repository root");
  }
  const inside = prefix.stdout.trim();
  if (!inside) {
    return "";
  }
  const listed = spawnSync("git", ["ls-files", "-s", "-z", "--full-name", ":/"], {
    cwd: workdir,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
  if (listed.status !== 0) {
    throw new Error("could not list files outside the working directory");
  }
  /** @type {Record<string, string>} */
  const blobs = {};
  for (const line of listed.stdout.split("\0")) {
    const tab = line.indexOf("\t");
    if (tab > 0 && !line.slice(tab + 1).startsWith(inside)) {
      blobs[line.slice(tab + 1)] = line.slice(0, tab);
    }
  }
  return `${inside}:${digestBlobs(blobs)}`;
}

/**
 * Key inputs shared by result-reuse and shadow-reuse.
 * @param {any} job
 */
function jobKeyOptions(job) {
  const hours = job.max_age_hours == null ? DEFAULT_MAX_AGE_HOURS : job.max_age_hours;
  if (typeof hours !== "number" || !(hours > 0) || hours > 24 * 90) {
    throw new InputError(`max_age_hours must be a number above 0 and at most 2160; got ${JSON.stringify(hours)}`);
  }
  return {
    args: Array.isArray(job.args) ? job.args : [],
    inputs: job.inputs || [],
    exclude: job.exclude,
    envNames: Array.isArray(job.env) ? job.env : [],
    maxAgeHours: hours,
  };
}

/**
 * Identity of this action's code when the caller passes no commit.
 * @param {string} actionDir
 */
function engineIdentity(actionDir) {
  const shared = path.resolve(actionDir, "..", "..", "result-reuse", path.basename(actionDir), "index.js");
  const file = fs.existsSync(shared) ? shared : path.join(actionDir, "index.js");
  return `engine:${fileSha256(file)}`;
}

/**
 * @param {{ eligible: boolean, reason: string, record: { run_id?: string, junit_sha256?: string } | null, fork: boolean, tampered: boolean }} input
 */
function reuseDecision(input) {
  if (input.fork) {
    return { skip: false, outcome: "ran", reason: "fork pull requests never reuse results" };
  }
  if (!input.eligible) {
    return { skip: false, outcome: "ran", reason: input.reason };
  }
  if (input.tampered) {
    return { skip: false, outcome: "ran", reason: "reuse record failed integrity check" };
  }
  if (input.record && input.record.run_id) {
    return {
      skip: true,
      outcome: "reused",
      reason: `reused from run ${input.record.run_id}`,
      reused_from_run: String(input.record.run_id),
    };
  }
  return { skip: false, outcome: "ran", reason: "no matching passing result" };
}

/**
 * @param {string} dir
 * @param {string} key
 */
function inspectRecord(dir, key) {
  const file = path.join(dir, `${key}.json`);
  if (!fs.existsSync(file)) {
    return { record: null, tampered: false };
  }
  const record = readRecord(dir, key);
  if (!record) {
    return { record: null, tampered: true };
  }
  const expected = String(process.env.GITHUB_REPOSITORY || "");
  if (!expected || String(record.repository || "") !== expected) {
    return { record: null, tampered: true };
  }
  return { record, tampered: false };
}

/**
 * @param {string} dir
 * @param {Record<string, unknown>} record
 * @param {{ junitPath?: string, workCountPath?: string }} artifacts
 */
function saveSuccess(dir, record, artifacts) {
  fs.mkdirSync(dir, { recursive: true });
  const body = { ...record };
  if (artifacts.junitPath && fs.existsSync(artifacts.junitPath)) {
    const dest = path.join(dir, `${record.key}.junit.xml`);
    fs.copyFileSync(artifacts.junitPath, dest);
    body.junit_sha256 = fileSha256(dest);
  }
  if (artifacts.workCountPath && fs.existsSync(artifacts.workCountPath)) {
    const dest = path.join(dir, `${record.key}.work-count.json`);
    fs.copyFileSync(artifacts.workCountPath, dest);
    body.work_count_sha256 = fileSha256(dest);
  }
  return writeRecord(dir, body);
}

/**
 * @param {string} dir
 * @param {string} key
 * @param {{ junitPath?: string, workCountPath?: string }} artifacts
 */
function restoreSuccess(dir, key, artifacts) {
  const inspected = inspectRecord(dir, key);
  if (!inspected.record) {
    return { ok: false, reason: inspected.tampered ? "reuse record failed integrity check" : "no matching record" };
  }
  const record = inspected.record;
  if (artifacts.junitPath) {
    const src = path.join(dir, `${key}.junit.xml`);
    if (!fs.existsSync(src)) {
      return { ok: false, reason: "reused JUnit report is missing" };
    }
    if (record.junit_sha256 && fileSha256(src) !== record.junit_sha256) {
      return { ok: false, reason: "reused JUnit report failed integrity check" };
    }
    fs.mkdirSync(path.dirname(path.resolve(artifacts.junitPath)), { recursive: true });
    fs.copyFileSync(src, artifacts.junitPath);
  }
  if (artifacts.workCountPath) {
    const src = path.join(dir, `${key}.work-count.json`);
    if (fs.existsSync(src)) {
      if (record.work_count_sha256 && fileSha256(src) !== record.work_count_sha256) {
        return { ok: false, reason: "reused work-count failed integrity check" };
      }
      fs.mkdirSync(path.dirname(path.resolve(artifacts.workCountPath)), { recursive: true });
      fs.copyFileSync(src, artifacts.workCountPath);
    }
  }
  return { ok: true, reason: `reused from run ${record.run_id}`, record };
}

const CARGO_REUSE_ENV = ["RUSTFLAGS", "CARGO_ENCODED_RUSTFLAGS", "CARGO_BUILD_TARGET"];

/**
 * @param {string} workdir
 * @returns {string[]}
 */
function listCargoManifests(workdir) {
  if (!fs.existsSync(path.join(workdir, "Cargo.toml"))) {
    return [];
  }
  /** @type {string[]} */
  const out = [];
  /**
   * @param {string} dir
   */
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === "target" || entry.name === ".git" || entry.name === "node_modules") {
        continue;
      }
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.name === "Cargo.toml") {
        out.push(path.relative(workdir, full).replace(/\\/g, "/"));
      }
    }
  };
  walk(workdir);
  return out.sort();
}

/**
 * @param {string} workdir
 */
function cargoRequiredInputs(workdir) {
  /** @type {string[]} */
  const required = [];
  const candidates = [
    "Cargo.toml",
    "Cargo.lock",
    "rust-toolchain",
    "rust-toolchain.toml",
    ".cargo/config.toml",
    ".cargo/config",
  ];
  for (const rel of candidates) {
    if (fs.existsSync(path.join(workdir, rel))) {
      required.push(rel);
    }
  }
  return required;
}

/**
 * Cargo jobs reuse only when the declared inputs cover the lockfile, toolchain,
 * and workspace config. A missing declaration runs the job.
 * @param {string} workdir
 * @param {string[]} inputs
 */
function cargoReuseInputsComplete(workdir, inputs) {
  if (!fs.existsSync(path.join(workdir, "Cargo.toml"))) {
    return { ok: true, reason: "not a cargo workspace" };
  }
  const declared = new Set((inputs || []).map((item) => String(item).replace(/\\/g, "/")));
  const covers = (/** @type {string} */ rel) =>
    declared.has(rel) ||
    [...declared].some((item) =>
      isGlob(item) ? strictGlob(item).test(rel) : item === "." || item === "./" || rel.startsWith(`${item.replace(/\/+$/, "")}/`),
    );
  const missing = cargoRequiredInputs(workdir).filter((rel) => !covers(rel));
  if (missing.length) {
    return { ok: false, reason: `cargo reuse requires declared inputs: ${missing.join(", ")}` };
  }
  return { ok: true, reason: "cargo reuse inputs are declared" };
}

/**
 * @param {string} jobId
 * @param {{ kind?: string, nondeterministic?: boolean, inputs?: string[] }} job
 * @param {boolean} fork
 * @param {string} [workdir]
 */
function reuseEligibility(jobId, job, fork, workdir) {
  if (fork) {
    return { eligible: false, reason: "fork pull requests are not eligible" };
  }
  const base = eligibility(jobId, { ...job, fork: false });
  if (!base.eligible) {
    return base;
  }
  if (workdir) {
    const cargo = cargoReuseInputsComplete(workdir, (job && job.inputs) || []);
    if (!cargo.ok) {
      return { eligible: false, reason: cargo.reason };
    }
  }
  return base;
}

module.exports = {
  isForkPullRequest,
  jobKeyOptions,
  engineIdentity,
  DEFAULT_WORKFLOW,
  computeReuseKey,
  reuseDecision,
  inspectRecord,
  saveSuccess,
  restoreSuccess,
  reuseEligibility,
  cargoRequiredInputs,
  cargoReuseInputsComplete,
};


/***/ },

/***/ 44
(module, __unused_webpack_exports, __nccwpck_require__) {



// Authenticated, namespaced store for passing results.
//
// Records written by runs on the protected branch live in `protected`. Every
// other run writes to a namespace of its own ref and may read `protected`.
// Protected runs read only `protected`, so a pull request can never supply a
// result that the default branch reuses.

const crypto = __nccwpck_require__(598);
const fs = __nccwpck_require__(24);
const path = __nccwpck_require__(760);
const { canonicalize } = __nccwpck_require__(220);
const { parseJunitCounts } = __nccwpck_require__(664);
const { parseWorkCountFile } = __nccwpck_require__(818);

const STORE_VERSION = 2;
const DEFAULT_MAX_AGE_HOURS = 168;
const PROTECTED_EVENTS = new Set(["push", "schedule", "workflow_dispatch"]);
const ARTIFACTS = /** @type {const} */ ([
  ["junit", "junitPath", ".junit.xml"],
  ["work_count", "workCountPath", ".work-count.json"],
]);

/** @param {string | Buffer} data */
function sha256(data) {
  return crypto.createHash("sha256").update(data).digest("hex");
}

/**
 * @param {NodeJS.ProcessEnv} env
 * @returns {{ present: boolean, payload: any }}
 */
function readEvent(env) {
  const file = env.GITHUB_EVENT_PATH || "";
  if (!file) {
    return { present: false, payload: null };
  }
  try {
    return { present: true, payload: JSON.parse(fs.readFileSync(file, "utf8")) };
  } catch {
    return { present: true, payload: null };
  }
}

/**
 * True when a run may carry code from outside the repository. An event that
 * cannot be read, or a deleted head repository, counts as foreign.
 * @param {NodeJS.ProcessEnv} env
 */
function isForeignRun(env) {
  const event = String(env.GITHUB_EVENT_NAME || "");
  const repo = String(env.GITHUB_REPOSITORY || "");
  if (String(env.CI_FORK_PR || "") === "true") {
    return true;
  }
  const isPull = event === "pull_request" || event === "pull_request_target";
  if (!isPull && event !== "workflow_run") {
    return false;
  }
  const declared = String(env.GITHUB_HEAD_REF_REPO || env.CI_FORK_REPO || "");
  if (declared && declared !== repo) {
    return true;
  }
  const { present, payload } = readEvent(env);
  if (!present) {
    return event !== "pull_request";
  }
  if (!payload || typeof payload !== "object") {
    return true;
  }
  const head = isPull
    ? payload.pull_request && payload.pull_request.head && payload.pull_request.head.repo
    : payload.workflow_run && payload.workflow_run.head_repository;
  return !head || !repo || String(head.full_name || "") !== repo;
}

/**
 * @typedef {{ tier: "protected" | "scoped", namespace: string, readable: string[], event: string, ref: string }} Trust
 */

/**
 * @param {NodeJS.ProcessEnv} env
 * @param {string} [integrationBranch]
 * @returns {Trust}
 */
function trustFor(env, integrationBranch) {
  const event = String(env.GITHUB_EVENT_NAME || "");
  const ref = String(env.GITHUB_REF || "");
  const { payload } = readEvent(env);
  const fallback = payload && payload.repository && payload.repository.default_branch;
  const branch = String(integrationBranch || fallback || "main").replace(/^refs\/heads\//, "");
  if (PROTECTED_EVENTS.has(event) && ref === `refs/heads/${branch}` && !isForeignRun(env)) {
    return { tier: "protected", namespace: "protected", readable: ["protected"], event, ref };
  }
  // Without a ref there is no stable identity, so scope to the run.
  const scope = ref || `run:${env.GITHUB_RUN_ID || "local"}`;
  const namespace = `scoped-${sha256(scope).slice(0, 24)}`;
  return { tier: "scoped", namespace, readable: ["protected", namespace], event, ref };
}

/**
 * @param {string} root
 * @param {string} repository
 * @param {string} namespace
 */
function namespaceDir(root, repository, namespace) {
  return path.join(root, `v${STORE_VERSION}`, sha256(repository).slice(0, 16), namespace);
}

/**
 * @param {string} file
 * @param {string | Buffer} data
 * @param {number} [mode]
 */
function writeAtomic(file, data, mode) {
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  fs.writeFileSync(tmp, data, { mode: mode || 0o644 });
  fs.renameSync(tmp, file);
}

/**
 * Per-namespace HMAC key. A caller-supplied key wins; otherwise one is
 * generated beside the records on first write.
 * @param {string} dir
 * @param {string} namespace
 * @param {string} supplied
 * @param {boolean} create
 * @returns {Buffer | null}
 */
function storeKey(dir, namespace, supplied, create) {
  if (supplied) {
    return crypto.createHmac("sha256", supplied).update(`ci-workflows/reuse/${namespace}`).digest();
  }
  const file = path.join(dir, "hmac.key");
  if (!fs.existsSync(file)) {
    if (!create) {
      return null;
    }
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${file}.${crypto.randomBytes(6).toString("hex")}.tmp`;
    fs.writeFileSync(tmp, crypto.randomBytes(32).toString("hex"), { mode: 0o600 });
    try {
      fs.linkSync(tmp, file);
    } catch (err) {
      if (/** @type {NodeJS.ErrnoException} */ (err).code !== "EEXIST") {
        throw err;
      }
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  }
  const text = fs.readFileSync(file, "utf8").trim();
  if (!/^[0-9a-f]{64}$/.test(text)) {
    throw new Error("reuse store key is unreadable");
  }
  return Buffer.from(text, "hex");
}

/**
 * @param {Record<string, unknown>} record
 * @param {Buffer} key
 */
function recordMac(record, key) {
  const copy = { ...record };
  delete copy.record_hmac;
  return crypto.createHmac("sha256", key).update(JSON.stringify(canonicalize(copy))).digest("hex");
}

/**
 * Why a report cannot back a passing result, or "".
 * @param {string} kind
 * @param {Buffer} data
 */
function reportProblem(kind, data) {
  const text = data.toString("utf8");
  if (kind === "junit") {
    const counts = parseJunitCounts(text);
    if ((counts.failed || 0) > 0) {
      return `JUnit report contains ${counts.failed} failed tests`;
    }
    return counts.status === "counted" ? "" : "JUnit report is unreadable";
  }
  const count = parseWorkCountFile(text);
  if ((count.failed || 0) > 0) {
    return `work count contains ${count.failed} failed tests`;
  }
  return count.status === "error" ? "work count is unreadable" : "";
}

/**
 * @typedef {{ root: string, repository: string, trust: Trust, hmacKey?: string, maxAgeHours?: number, now?: number }} Store
 * @typedef {{ junitPath?: string, workCountPath?: string }} ArtifactPaths
 */

/** @param {Store} store */
function maxAgeMs(store) {
  const hours = store.maxAgeHours == null ? DEFAULT_MAX_AGE_HOURS : store.maxAgeHours;
  return hours * 3600 * 1000;
}

/**
 * @param {Store} store
 * @param {{ key: string, run_id: string, run_attempt: number, commit: string }} fields
 * @param {ArtifactPaths} artifacts
 */
function saveRecord(store, fields, artifacts) {
  /** @type {Record<string, string>} */
  const hashes = {};
  /** @type {[string, Buffer][]} */
  const pending = [];
  for (const [kind, prop, suffix] of ARTIFACTS) {
    const src = artifacts[prop];
    if (src && fs.existsSync(src)) {
      const data = fs.readFileSync(src);
      const problem = reportProblem(kind, data);
      if (problem) {
        throw new Error(`not recorded: ${problem}`);
      }
      hashes[kind] = sha256(data);
      pending.push([`${fields.key}${suffix}`, data]);
    }
  }
  const dir = namespaceDir(store.root, store.repository, store.trust.namespace);
  fs.mkdirSync(dir, { recursive: true });
  const key = /** @type {Buffer} */ (storeKey(dir, store.trust.namespace, store.hmacKey || "", true));
  const now = store.now == null ? Date.now() : store.now;
  /** @type {Record<string, unknown>} */
  const record = {
    store_version: STORE_VERSION,
    ...fields,
    result: "success",
    repository: store.repository,
    tier: store.trust.tier,
    namespace: store.trust.namespace,
    event: store.trust.event,
    ref: store.trust.ref,
    created: new Date(now).toISOString(),
    artifacts: hashes,
  };
  record.record_hmac = recordMac(record, key);
  for (const [name, data] of pending) {
    writeAtomic(path.join(dir, name), data);
  }
  writeAtomic(path.join(dir, `${fields.key}.json`), `${JSON.stringify(record, null, 2)}\n`);
  pruneExpired(path.dirname(dir), now - maxAgeMs(store));
  return record;
}

/**
 * @param {string} repoDir
 * @param {number} cutoff
 */
function pruneExpired(repoDir, cutoff) {
  try {
    for (const ns of fs.readdirSync(repoDir)) {
      const dir = path.join(repoDir, ns);
      for (const name of fs.readdirSync(dir)) {
        const file = path.join(dir, name);
        if (name !== "hmac.key" && fs.statSync(file).mtimeMs < cutoff) {
          fs.rmSync(file, { force: true });
        }
      }
    }
  } catch {
    // Pruning is best effort. Expired records are rejected on read anyway.
  }
}

/**
 * @param {Store} store
 * @param {string} namespace
 * @param {string} key
 * @returns {{ record: any, tampered: boolean, reason: string }}
 */
function readFrom(store, namespace, key) {
  const dir = namespaceDir(store.root, store.repository, namespace);
  const file = path.join(dir, `${key}.json`);
  if (!fs.existsSync(file)) {
    return { record: null, tampered: false, reason: "" };
  }
  const tampered = { record: null, tampered: true, reason: "reuse record failed integrity check" };
  let record;
  try {
    record = JSON.parse(fs.readFileSync(file, "utf8"));
    const secret = storeKey(dir, namespace, store.hmacKey || "", false);
    if (!record || typeof record !== "object" || !secret || !/^[0-9a-f]{64}$/.test(String(record.record_hmac))) {
      return tampered;
    }
    if (!crypto.timingSafeEqual(Buffer.from(record.record_hmac, "hex"), Buffer.from(recordMac(record, secret), "hex"))) {
      return tampered;
    }
  } catch {
    return tampered;
  }
  const tier = namespace === "protected" ? "protected" : "scoped";
  if (
    record.store_version !== STORE_VERSION ||
    record.key !== key ||
    record.result !== "success" ||
    record.repository !== store.repository ||
    record.namespace !== namespace ||
    record.tier !== tier ||
    (tier === "protected" && !PROTECTED_EVENTS.has(record.event))
  ) {
    return tampered;
  }
  const age = (store.now == null ? Date.now() : store.now) - Date.parse(record.created);
  if (!(age >= -300000 && age <= maxAgeMs(store))) {
    return { record: null, tampered: false, reason: "reuse record expired" };
  }
  return { record, tampered: false, reason: "" };
}

/**
 * @param {Store} store
 * @param {string} key
 */
function findRecord(store, key) {
  let miss = { record: /** @type {any} */ (null), tampered: false, reason: "" };
  for (const namespace of store.trust.readable) {
    const found = readFrom(store, namespace, key);
    if (found.record) {
      return found;
    }
    if (found.tampered || (found.reason && !miss.reason)) {
      miss = found;
    }
  }
  return miss;
}

/**
 * Check, and unless `dryRun` restore, the artifacts behind a record.
 * @param {Store} store
 * @param {any} record
 * @param {ArtifactPaths} artifacts
 * @param {boolean} [dryRun]
 * @returns {{ ok: boolean, reason: string }}
 */
function restoreRecord(store, record, artifacts, dryRun) {
  const dir = namespaceDir(store.root, store.repository, record.namespace);
  const hashes = record.artifacts || {};
  /** @type {Record<string, Buffer>} */
  const data = {};
  for (const [kind, , suffix] of ARTIFACTS) {
    if (!hashes[kind]) {
      continue;
    }
    const src = path.join(dir, `${record.key}${suffix}`);
    const body = fs.existsSync(src) ? fs.readFileSync(src) : null;
    if (!body || sha256(body) !== hashes[kind]) {
      return { ok: false, reason: `reused ${kind} report failed integrity check` };
    }
    const problem = reportProblem(kind, body);
    if (problem) {
      return { ok: false, reason: `reused ${problem}` };
    }
    data[kind] = body;
  }
  if (artifacts.junitPath && !data.junit) {
    const count = data.work_count && artifacts.workCountPath ? parseWorkCountFile(data.work_count.toString("utf8")) : null;
    if (!count || count.status !== "counted" || !((count.executed || 0) > 0)) {
      return { ok: false, reason: "reused JUnit report is missing" };
    }
  }
  if (artifacts.workCountPath && !data.work_count) {
    return { ok: false, reason: "reused work count is missing" };
  }
  if (!dryRun) {
    for (const [kind, prop] of ARTIFACTS) {
      const dest = artifacts[prop];
      if (!dest) {
        continue;
      }
      if (data[kind]) {
        fs.mkdirSync(path.dirname(path.resolve(dest)), { recursive: true });
        writeAtomic(dest, data[kind]);
      } else {
        fs.rmSync(dest, { force: true });
      }
    }
  }
  return { ok: true, reason: `reused from run ${record.run_id}` };
}

module.exports = {
  DEFAULT_MAX_AGE_HOURS,
  isForeignRun,
  trustFor,
  namespaceDir,
  recordMac,
  saveRecord,
  findRecord,
  restoreRecord,
  writeAtomic,
};


/***/ },

/***/ 220
(module, __unused_webpack_exports, __nccwpck_require__) {



const crypto = __nccwpck_require__(598);
const fs = __nccwpck_require__(24);
const path = __nccwpck_require__(760);
const { spawnSync } = __nccwpck_require__(421);
const { hashFiles } = __nccwpck_require__(955);

const REUSE_FORMAT_VERSION = 1;
const NEVER_ELIGIBLE = new Set(["perf", "perf-gate", "nightly", "paid", "paid-gpu", "gpu", "hardware"]);

/**
 * @param {unknown} value
 * @returns {unknown}
 */
function canonicalize(value) {
  if (Array.isArray(value)) {
    return value.map((item) => canonicalize(item));
  }
  if (value && typeof value === "object") {
    /** @type {Record<string, unknown>} */
    const out = {};
    for (const key of Object.keys(value).sort()) {
      out[key] = canonicalize(/** @type {Record<string, unknown>} */ (value)[key]);
    }
    return out;
  }
  return value;
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function sha256Canonical(value) {
  return crypto.createHash("sha256").update(JSON.stringify(canonicalize(value))).digest("hex");
}

/**
 * @param {string} filePath
 * @returns {string}
 */
function fileSha256(filePath) {
  return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

/**
 * @param {string} workdir
 * @param {string} relPath
 * @returns {string}
 */
function gitBlobId(workdir, relPath) {
  const result = spawnSync("git", ["hash-object", relPath], { cwd: workdir, encoding: "utf8" });
  if (result.status === 0 && result.stdout.trim()) {
    return result.stdout.trim();
  }
  const full = path.resolve(workdir, relPath);
  if (!fs.existsSync(full)) {
    throw new Error(`declared input is missing: ${relPath}`);
  }
  return fileSha256(full);
}

/**
 * @param {string} workdir
 * @param {string[]} inputs
 * @returns {Record<string, string>}
 */
function hashInputs(workdir, inputs) {
  const rels = inputs.map((rel) => rel.replace(/\\/g, "/"));
  try {
    return hashFiles(workdir, rels);
  } catch {
    // Outside a usable git setup, keep the per-file fallback.
    /** @type {Record<string, string>} */
    const blobs = {};
    for (const rel of rels) {
      blobs[rel] = gitBlobId(workdir, rel);
    }
    return blobs;
  }
}

/**
 * @param {{ jobId: string, command: string, args?: string[], inputs: string[], workdir: string, reuseConfigPath: string, workflowPath: string, ciWorkflowsSha: string, toolchains?: Record<string, string>, envNames?: string[], env?: NodeJS.ProcessEnv, osName?: string, arch?: string, runnerImage?: string, repository?: string, blobs?: Record<string, string> }} input
 */
function computeKey(input) {
  const blobs = input.blobs || hashInputs(input.workdir, input.inputs || []);
  const reusePath = path.resolve(input.workdir, input.reuseConfigPath);
  const workflowPath = path.resolve(input.workdir, input.workflowPath);
  const env = input.env || process.env;
  /** @type {Record<string, string>} */
  const declaredEnv = {};
  for (const name of input.envNames || []) {
    declaredEnv[name] = env[name] == null ? "" : String(env[name]);
  }
  const payload = {
    reuse_format_version: REUSE_FORMAT_VERSION,
    job_id: input.jobId,
    command: input.command,
    args: input.args || [],
    inputs: blobs,
    reuse_config_sha256: fs.existsSync(reusePath) ? fileSha256(reusePath) : "",
    workflow_sha256: fs.existsSync(workflowPath) ? fileSha256(workflowPath) : "",
    ci_workflows_sha: input.ciWorkflowsSha || "",
    toolchains: input.toolchains || {},
    os: input.osName || process.platform,
    arch: input.arch || process.arch,
    runner_image: input.runnerImage || env.ImageOS || env.RUNNER_OS || "",
    repository: input.repository || env.GITHUB_REPOSITORY || "",
    env: declaredEnv,
  };
  return { key: sha256Canonical(payload), payload };
}

/**
 * @param {string} jobId
 * @param {{ kind?: string, nondeterministic?: boolean, inputs?: string[], fork?: boolean }} job
 */
function eligibility(jobId, job) {
  const kind = String((job && job.kind) || jobId || "").toLowerCase();
  if (NEVER_ELIGIBLE.has(kind) || NEVER_ELIGIBLE.has(String(jobId || "").toLowerCase())) {
    return { eligible: false, reason: `${jobId} is never eligible for reuse` };
  }
  if (job && job.nondeterministic) {
    return { eligible: false, reason: "job is marked nondeterministic" };
  }
  if (job && job.fork) {
    return { eligible: false, reason: "fork pull requests are not eligible" };
  }
  if (!job || !Array.isArray(job.inputs) || job.inputs.length === 0) {
    return { eligible: false, reason: "job has no declared inputs" };
  }
  return { eligible: true, reason: "eligible for shadow lookup" };
}

/**
 * @param {Record<string, unknown>} record
 * @returns {string}
 */
function recordHash(record) {
  const copy = { ...record };
  delete copy.record_sha256;
  return sha256Canonical(copy);
}

/**
 * @param {string} dir
 * @param {Record<string, unknown>} record
 */
function writeRecord(dir, record) {
  if (record.result !== "success") {
    throw new Error("only successful results are recorded");
  }
  const body = { ...record, record_sha256: "" };
  body.record_sha256 = recordHash(body);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${record.key}.json`), `${JSON.stringify(body, null, 2)}\n`);
  return body;
}

/**
 * @param {string} dir
 * @param {string} key
 * @param {NodeJS.ProcessEnv} [env]
 */
function readRecord(dir, key, env) {
  const file = path.join(dir, `${key}.json`);
  if (!fs.existsSync(file)) {
    return null;
  }
  try {
    const record = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!record || record.record_sha256 !== recordHash(record)) {
      return null;
    }
    if (record.key !== key || record.result !== "success") {
      return null;
    }
    const expected = String((env || process.env).GITHUB_REPOSITORY || "");
    const stored = String(record.repository || "");
    if (!expected || !stored || stored !== expected) {
      return null;
    }
    return record;
  } catch {
    return null;
  }
}

/**
 * @param {{ eligible: boolean, reason: string, record: { run_id?: string } | null, configChanged: boolean }} input
 */
function shadowDecision(input) {
  if (!input.eligible) {
    return { prediction: "would-run", reason: input.reason, skip: false };
  }
  if (input.configChanged) {
    return { prediction: "would-run", reason: "reuse config or declared inputs changed", skip: false };
  }
  if (input.record && input.record.run_id) {
    return {
      prediction: "would-reuse",
      reason: `would reuse from run ${input.record.run_id}`,
      skip: false,
      reused_from_run: String(input.record.run_id),
    };
  }
  return { prediction: "would-run", reason: "no matching record", skip: false };
}

/**
 * @param {string} workdir
 * @param {string} baseSha
 * @param {string[]} paths
 */
function configChanged(workdir, baseSha, paths) {
  if (!baseSha) {
    return true;
  }
  const present = spawnSync("git", ["cat-file", "-e", `${baseSha}^{commit}`], { cwd: workdir });
  if (present.status !== 0) {
    return true;
  }
  if (!paths.length) {
    return false;
  }
  const result = spawnSync("git", ["diff", "--name-only", "--relative", "-z", "--no-renames", baseSha, "--"], {
    cwd: workdir,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
  if (result.status !== 0) {
    return true;
  }
  const changed = new Set(result.stdout.split("\0").filter(Boolean));
  return paths.some((rel) => changed.has(rel.replace(/\\/g, "/").replace(/^\.\//, "")));
}

/**
 * @returns {Record<string, string>}
 */
function detectToolchains() {
  /** @type {Record<string, string>} */
  const out = {};
  /**
   * @param {string} command
   * @param {string[]} args
   */
  const capture = (command, args) => {
    const result = spawnSync(command, args, { encoding: "utf8", timeout: 30000 });
    if (result.status === 0) {
      out[command] = String(result.stdout || result.stderr || "").trim();
    } else if (!result.error || /** @type {NodeJS.ErrnoException} */ (result.error).code !== "ENOENT") {
      out[command] = "probe-failed";
    }
  };
  capture("dotnet", ["--version"]);
  capture("rustc", ["-V"]);
  capture("cargo", ["-V"]);
  capture("python3", ["--version"]);
  capture("node", ["--version"]);
  capture("uv", ["--version"]);
  return out;
}

module.exports = {
  REUSE_FORMAT_VERSION,
  canonicalize,
  sha256Canonical,
  computeKey,
  eligibility,
  writeRecord,
  readRecord,
  shadowDecision,
  configChanged,
  detectToolchains,
  recordHash,
  fileSha256,
};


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

/***/ 161
(module) {

module.exports = require("node:os");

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
/******/ 	var __webpack_exports__ = __nccwpck_require__(897);
/******/ 	module.exports = __webpack_exports__;
/******/ 	
/******/ })()
;