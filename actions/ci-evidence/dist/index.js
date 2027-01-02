/******/ (() => { // webpackBootstrap
/******/ 	"use strict";
/******/ 	var __webpack_modules__ = ({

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

/***/ 319
(module, __unused_webpack_exports, __nccwpck_require__) {



// Executor and file store around the pure planner and verifier.

const crypto = __nccwpck_require__(598);
const fs = __nccwpck_require__(24);
const os = __nccwpck_require__(161);
const path = __nccwpck_require__(760);
const { spawn, spawnSync } = __nccwpck_require__(421);
const ev = __nccwpck_require__(743);
const { InputError, errorMessage } = __nccwpck_require__(357);
const { walkFiles } = __nccwpck_require__(62);
const { listTracked, hashFiles } = __nccwpck_require__(955);
const { readWorkCount } = __nccwpck_require__(818);
const { parseJunit, stripBom } = __nccwpck_require__(664);
const { clipLine, clipExcerpt } = __nccwpck_require__(283);

/** @typedef {import("./evidence").Plan} Plan */
/** @typedef {import("./evidence").Task} Task */

const DEFAULT_POLICY = ".ci/policy.json";
const MAX_LOG = 4 * 1024 * 1024;

/** @param {string} cwd @param {string[]} args */
function git(cwd, args) {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return { ok: r.status === 0, out: r.stdout || "" };
}

/** @param {string} text @param {string} what */
function parseJson(text, what) {
  try {
    return JSON.parse(stripBom(text));
  } catch (err) {
    throw new InputError(`${what} is not valid JSON: ${errorMessage(err)}`);
  }
}

/**
 * Base revision for policy. On a pull request it comes from the event.
 * @param {NodeJS.ProcessEnv} env
 */
function eventBase(env) {
  const event = env.GITHUB_EVENT_NAME || "";
  if (!["pull_request", "pull_request_target", "merge_group"].includes(event)) {
    return "";
  }
  const payload = parseJson(fs.readFileSync(String(env.GITHUB_EVENT_PATH), "utf8"), "event payload");
  const base = event === "merge_group" ? payload.merge_group && payload.merge_group.base_sha : payload.pull_request && payload.pull_request.base && payload.pull_request.base.sha;
  if (!base) {
    throw new InputError(`${event} event has no base commit`);
  }
  return String(base);
}

/**
 * @param {string} root
 * @param {string} policyPath
 * @param {string} base
 */
function loadPolicy(root, policyPath, base) {
  const rel = policyPath.replace(/\\/g, "/").replace(/^\.\//, "");
  if (path.isAbsolute(rel) || rel.split("/").includes("..")) {
    throw new InputError("policy path must be inside the repository");
  }
  const file = path.join(root, rel);
  const head = fs.existsSync(file) ? parseJson(fs.readFileSync(file, "utf8"), rel) : null;
  let before = null;
  if (base) {
    if (base.startsWith("-") || !git(root, ["cat-file", "-e", `${base}^{commit}`]).ok) {
      throw new InputError(`base commit ${base} is not available; fetch full history`);
    }
    const shown = git(root, ["show", `${base}:${rel}`]);
    if (shown.ok) {
      before = parseJson(shown.out, `${base}:${rel}`);
    }
  }
  return ev.effectivePolicy(before, head);
}

/** @param {string} root */
function snapshot(root) {
  const tracked = listTracked(root);
  return hashFiles(root, [...tracked.keys()], tracked);
}

/** @param {string} dir */
function repoRoot(dir) {
  const r = git(dir, ["rev-parse", "--show-toplevel"]);
  if (!r.ok) {
    throw new InputError(`${dir} is not inside a git repository`);
  }
  return r.out.trim();
}

/**
 * @param {{ dir: string, policy?: string, base?: string, proposal?: string, engine: string, env?: NodeJS.ProcessEnv }} o
 */
function planFor(o) {
  const env = o.env || process.env;
  const root = repoRoot(o.dir);
  const policy = loadPolicy(root, o.policy || DEFAULT_POLICY, eventBase(env) || o.base || "");
  const proposal = o.proposal ? parseJson(fs.readFileSync(o.proposal, "utf8"), o.proposal) : null;
  const plan = ev.buildPlan({ policy, blobs: snapshot(root), env, platform: `${process.platform}-${process.arch}`, engine: o.engine, proposal });
  return { root, plan };
}

/** @param {string} file @param {string} data */
function writeAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
}

/** @param {string} store @param {string} data */
function putBlob(store, data) {
  const id = ev.sha256(data);
  writeAtomic(path.join(store, "blobs", id.slice(7)), data);
  return id;
}

/** @param {string} store @param {string} id */
function getBlob(store, id) {
  if (!/^sha256:[0-9a-f]{64}$/.test(String(id))) {
    return null;
  }
  const file = walkFiles(store, (f) => path.basename(f) === id.slice(7))[0];
  if (!file) {
    return null;
  }
  const data = fs.readFileSync(file, "utf8");
  return ev.sha256(data) === id ? data : null;
}

/** @param {string} store @param {object} record */
function putEvidence(store, record) {
  writeAtomic(path.join(store, "evidence", `${ev.digestOf(record).slice(7)}.evidence.json`), `${JSON.stringify(record, null, 2)}\n`);
}

/** @param {string} store @returns {any[]} */
function readEvidence(store) {
  return walkFiles(store, (f) => f.endsWith(".evidence.json")).map((f) => {
    try {
      return JSON.parse(fs.readFileSync(f, "utf8"));
    } catch {
      return null;
    }
  });
}

function which(/** @type {string[]} */ names) {
  for (const n of names) {
    if (!spawnSync(n, ["--version"], { stdio: "ignore" }).error) {
      return n;
    }
  }
  return names[0];
}

/** @param {Task} task @param {string} toolsDir @param {string} junit @returns {string[]} */
function commandFor(task, toolsDir, junit) {
  if (task.shell === "bash") {
    return ["bash", "--noprofile", "--norc", "-eo", "pipefail", "-c", task.command];
  }
  if (task.shell === "pwsh") {
    return [which(["pwsh", "powershell"]), "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", path.join(toolsDir, "capture-test-output.ps1")];
  }
  const argv = [...task.argv];
  if (argv[0] === "python" && argv[2] === "pytest") {
    argv[0] = which(process.platform === "win32" ? ["python", "python3"] : ["python3", "python"]);
    argv.splice(3, 0, `--junitxml=${junit}`, "-o", "junit_family=xunit1");
  }
  return argv;
}

/**
 * @param {string[]} argv
 * @param {{ cwd: string, env: NodeJS.ProcessEnv, timeoutMs: number, echo: boolean }} o
 * @returns {Promise<{ code: number | null, timedOut: boolean, error: string, log: string }>}
 */
function execute(argv, o) {
  return new Promise((resolve) => {
    const win = process.platform === "win32";
    let log = "";
    let timedOut = false;
    const child = spawn(argv[0], argv.slice(1), { cwd: o.cwd, env: o.env, stdio: ["ignore", "pipe", "pipe"], detached: !win, windowsHide: true });
    const kill = () => {
      if (!child.pid) return;
      if (win) {
        spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
      } else {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {
          // Already gone.
        }
      }
    };
    const stop = () => {
      kill();
      process.exit(130);
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, o.timeoutMs);
    const take = (/** @type {Buffer} */ d) => {
      if (o.echo) process.stderr.write(d);
      log += d.toString();
      if (log.length > MAX_LOG * 2) log = log.slice(-MAX_LOG);
    };
    child.stdout.on("data", take);
    child.stderr.on("data", take);
    const finish = (/** @type {number | null} */ code, /** @type {string} */ error) => {
      clearTimeout(timer);
      process.removeListener("SIGINT", stop);
      process.removeListener("SIGTERM", stop);
      resolve({ code, timedOut, error, log });
    };
    child.on("error", (err) => finish(null, err.message));
    // Background children must not outlive the task or hold its pipes open.
    child.on("exit", () => {
      if (!win) kill();
    });
    child.on("close", (code) => finish(code, ""));
  });
}

/** @param {string} xml @param {string} root */
function junitCases(xml, root) {
  /** @type {{ id: string, ms: number, file: string, line: number | null, failed: boolean }[]} */
  const out = [];
  const attr = (/** @type {string} */ s, /** @type {string} */ n) => (new RegExp(`(?:^|\\s)${n}="([^"]*)"`).exec(s) || [])[1] || "";
  for (const m of stripBom(xml).matchAll(/<testcase\b([^>]*?)\/>|<testcase\b([^>]*)>([\s\S]*?)<\/testcase>/g)) {
    const a = m[1] ?? m[2] ?? "";
    const cls = attr(a, "classname");
    let file = attr(a, "file");
    if (file && path.isAbsolute(file)) file = path.relative(root, file);
    const line = Number.parseInt(attr(a, "line"), 10);
    const time = Number(attr(a, "time"));
    out.push({
      id: cls ? `${cls}::${attr(a, "name")}` : attr(a, "name"),
      ms: Number.isFinite(time) ? Math.round(time * 1000) : 0,
      file: file.replace(/\\/g, "/"),
      line: Number.isInteger(line) ? line : null,
      failed: /<(failure|error)\b/.test(m[3] || ""),
    });
  }
  return out;
}

/**
 * @param {Task} task
 * @param {string} outcome
 * @param {string} reason
 * @param {string} xml
 * @param {string} log
 * @param {string} root
 */
function failuresFor(task, outcome, reason, xml, log, root) {
  const repro = { argv: ["ci", "run", "--only", task.id], env_digest: task.env_digest };
  const make = (/** @type {Record<string, any>} */ f) => ({
    failure: "ci/failure@1",
    fingerprint: ev.digestOf([task.obligation, task.shard, f.test_id, f.class]),
    task: task.id,
    ...f,
    repro,
    untrusted: ["test_id", "message", "expected", "actual", "location", "log_excerpt"],
  });
  const cases = junitCases(xml, root).filter((c) => c.failed);
  const parsed = xml ? parseJunit(xml) : [];
  if (outcome === "fail" && parsed.length) {
    return parsed.slice(0, 50).map((f, i) => {
      const c = cases[i];
      return make({
        class: "test-failure",
        test_id: clipLine(f.test_id),
        message: clipLine(f.message),
        expected: f.expected == null ? null : clipLine(f.expected),
        actual: f.actual == null ? null : clipLine(f.actual),
        location: c && c.file ? { path: clipLine(c.file), line: c.line } : null,
        log_excerpt: clipExcerpt(f.log_excerpt),
      });
    });
  }
  const tail = log.split(/\r?\n/).filter((l) => l.trim()).slice(-8);
  return [make({ class: outcome === "fail" ? "command-failure" : outcome, test_id: null, message: clipLine(reason), expected: null, actual: null, location: null, log_excerpt: clipExcerpt(tail) })];
}

/**
 * @param {Task} task
 * @param {{ root: string, store: string, run: string, attempt: number, toolsDir: string, echo?: boolean, timeoutMs?: number }} o
 */
async function runTask(task, o) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ci-task-"));
  try {
    const junit = path.join(tmp, "junit.xml");
    const caller = path.join(tmp, "count.json");
    const output = path.join(tmp, "output.txt");
    /** @type {NodeJS.ProcessEnv} */
    const env = { ...process.env, CI_JUNIT_PATH: junit, CI_WORK_COUNT_PATH: caller, CI_SHARD: task.shard, CI_OBLIGATION: task.obligation, CI_RUNNER_OUTPUT_PATH: "" };
    if (task.shell === "pwsh") env.TEST_COMMAND = task.command;
    const started = Date.now();
    const r = await execute(commandFor(task, o.toolsDir, junit), { cwd: o.root, env, timeoutMs: o.timeoutMs ?? task.timeout_minutes * 60000, echo: Boolean(o.echo) });
    const wall = Date.now() - started;
    fs.writeFileSync(output, r.log);
    const count = readWorkCount({ job: task.obligation, junitPath: junit, runnerOutputPath: output, callerPath: caller });
    const counts = { executed: count.executed || 0, failed: count.failed || 0, skipped: count.skipped || 0 };
    let outcome = "pass";
    let reason = "";
    if (r.timedOut) [outcome, reason] = ["timeout", `timed out after ${wall} ms`];
    else if (r.error) [outcome, reason] = ["error", r.error];
    else if (r.code !== 0) [outcome, reason] = ["fail", `exit code ${r.code}`];
    else if (counts.failed > 0) [outcome, reason] = ["fail", `${counts.failed} failed`];
    else if (count.status === "error" && task.min_executed > 0) [outcome, reason] = ["error", count.message || "unreadable report"];
    else if (counts.executed < task.min_executed) [outcome, reason] = ["fail", `executed ${counts.executed}, needs ${task.min_executed}`];

    const xml = fs.existsSync(junit) ? fs.readFileSync(junit, "utf8") : "";
    /** @type {Record<string, string>} */
    const artifacts = {};
    if (xml) {
      artifacts.junit = putBlob(o.store, xml);
      const timings = junitCases(xml, o.root).map((c) => JSON.stringify({ task: task.id, test_id: clipLine(c.id), ms: c.ms, failed: c.failed }));
      artifacts.timings = putBlob(o.store, `${timings.join("\n")}\n`);
    }
    const record = {
      evidence: "ci/evidence@1",
      task_key: task.task_key,
      obligation: task.obligation,
      shard: task.shard,
      inputs_digest: task.inputs_digest,
      env_digest: task.env_digest,
      engine_digest: task.engine_digest,
      outcome,
      exit_code: r.code,
      counts,
      artifacts,
      failures: outcome === "pass" ? [] : failuresFor(task, outcome, reason, xml, r.log, o.root),
      cost: { wall_ms: wall },
      producer: { kind: "executor", run: o.run, attempt: o.attempt },
      created_at: new Date().toISOString(),
      signature: null,
    };
    putEvidence(o.store, record);
    return record;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/**
 * Tasks for one worker. Dependents stay with their dependencies' group only
 * when a single worker runs; otherwise each worker runs what it needs.
 * @param {Plan} plan
 * @param {{ only?: string, slice?: string }} o
 */
function selectTasks(plan, o) {
  let chosen = plan.tasks;
  if (o.only) {
    chosen = chosen.filter((t) => t.id === o.only || t.obligation === o.only);
    if (!chosen.length) throw new InputError(`no task matches ${o.only}`);
  }
  if (o.slice) {
    const m = /^(\d+)\/(\d+)$/.exec(o.slice);
    const [i, n] = m ? [Number(m[1]), Number(m[2])] : [0, 0];
    if (i < 1 || i > n) throw new InputError("--slice must look like 1/3");
    const ids = plan.tasks.map((t) => t.id).sort();
    chosen = chosen.filter((t) => ids.indexOf(t.id) % n === i - 1);
  }
  return chosen;
}

/**
 * Run tasks in plan order. A task whose dependency did not pass is left
 * without evidence.
 * @param {Plan} plan
 * @param {Task[]} tasks
 * @param {Parameters<typeof runTask>[1] & { failFast?: boolean }} o
 */
async function runTasks(plan, tasks, o) {
  const prior = readEvidence(o.store);
  const passed = new Set(ev.verify(plan, prior, { run: o.run, now: Date.now() }).discharged.map((d) => `${d.obligation}/${d.shard}`));
  const records = [];
  for (const task of tasks) {
    if (!task.needs.every((n) => passed.has(n))) {
      if (o.echo) process.stderr.write(`ci: ${task.id} blocked by a dependency\n`);
      continue;
    }
    if (o.echo) process.stderr.write(`ci: running ${task.id}\n`);
    const record = await runTask(task, o);
    records.push(record);
    if (record.outcome === "pass") passed.add(task.id);
    else if (o.failFast) break;
  }
  return records;
}

/**
 * @param {Plan} plan
 * @param {string} store
 * @param {string} run
 */
function explain(plan, store, run) {
  const records = readEvidence(store);
  const proof = ev.verify(plan, records, { run, now: Date.now() });
  const mine = records.filter((r) => r && r.producer && r.producer.run === run && plan.tasks.some((t) => t.task_key === r.task_key));
  const failures = mine.flatMap((r) => (Array.isArray(r.failures) ? r.failures : []));
  /** @type {{ test_id: string, ms: number, task: string }[]} */
  const timings = [];
  for (const r of mine) {
    const blob = r.artifacts && r.artifacts.timings ? getBlob(store, r.artifacts.timings) : null;
    for (const line of (blob || "").split("\n").filter(Boolean)) timings.push(JSON.parse(line));
  }
  timings.sort((a, b) => b.ms - a.ms);
  return { verdict: proof.verdict, missing: proof.missing, failures, slowest: timings.slice(0, 10) };
}

/** @param {NodeJS.ProcessEnv} env */
function runIdentity(env) {
  return {
    run: env.GITHUB_RUN_ID ? `${env.GITHUB_REPOSITORY || ""}/${env.GITHUB_RUN_ID}` : "",
    attempt: Number(env.GITHUB_RUN_ATTEMPT) || 1,
  };
}

module.exports = { DEFAULT_POLICY, planFor, runTask, runTasks, selectTasks, putEvidence, readEvidence, explain, runIdentity };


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

/***/ },

/***/ 975
(module) {

module.exports = require("node:util");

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
var __webpack_exports__ = {};


const src_crypto = __nccwpck_require__(598);
const fs = __nccwpck_require__(24);
const os = __nccwpck_require__(161);
const path = __nccwpck_require__(760);
const { parseArgs } = __nccwpck_require__(975);
const core = __nccwpck_require__(536);
const ev = __nccwpck_require__(743);
const runner = __nccwpck_require__(319);
const { InputError, errorMessage } = __nccwpck_require__(357);
const { writeJson } = __nccwpck_require__(62);

const TOOLS = __dirname;
const engine = () => ev.sha256(fs.readFileSync(__filename));

/**
 * @typedef {{ command: string, dir?: string, policy?: string, base?: string, proposal?: string, store?: string, run?: string, only?: string, slice?: string, failFast?: boolean, output?: string }} Options
 */

/** @param {string} store @param {string} given */
function resolveRun(store, given = "") {
  const known = given || runner.runIdentity(process.env).run;
  if (known) return known;
  const file = path.join(store, "run-id");
  if (!fs.existsSync(file)) throw new InputError(`no run recorded in ${store}`);
  return fs.readFileSync(file, "utf8").trim();
}

/** @param {Options} o */
async function dispatch(o) {
  if (!["plan", "run", "verify", "why"].includes(o.command)) {
    throw new InputError("expected one of plan, run, verify, why");
  }
  const { root, plan } = runner.planFor({ dir: o.dir || ".", policy: o.policy, base: o.base, proposal: o.proposal, engine: engine() });
  const store = path.resolve(o.store || path.join(process.env.RUNNER_TEMP || os.tmpdir(), `ci-evidence-${ev.sha256(root).slice(7, 19)}`));
  const rel = path.relative(root, store);
  if (!rel.startsWith("..") && !path.isAbsolute(rel)) {
    throw new InputError("the evidence store must be outside the repository");
  }
  let result;
  let ok = true;
  if (o.command === "plan") {
    result = plan;
  } else if (o.command === "run") {
    const id = runner.runIdentity(process.env);
    const run = o.run || id.run || `local-${src_crypto.randomUUID()}`;
    fs.mkdirSync(store, { recursive: true });
    fs.writeFileSync(path.join(store, "run-id"), run);
    const tasks = runner.selectTasks(plan, o);
    const records = await runner.runTasks(plan, tasks, { root, store, run, attempt: id.attempt, toolsDir: TOOLS, echo: true, failFast: o.failFast });
    ok = records.length === tasks.length && records.every((r) => r.outcome === "pass");
    result = o.only || o.slice
      ? { run, store, verdict: ok ? "pass" : "fail", partial: true, ran: records.map((r) => ({ task: `${r.obligation}/${r.shard}`, outcome: r.outcome })) }
      : { ...ev.verify(plan, runner.readEvidence(store), { run, now: Date.now() }), store };
    ok = result.verdict === "pass";
  } else if (o.command === "verify") {
    result = ev.verify(plan, runner.readEvidence(store), { run: resolveRun(store, o.run), now: Date.now() });
    ok = result.verdict === "pass";
  } else {
    result = runner.explain(plan, store, resolveRun(store, o.run));
  }
  if (o.output) writeJson(o.output, result);
  return { ok, result, store };
}

async function action() {
  const get = (/** @type {string} */ n) => core.getInput(n);
  const { ok, result, store } = await dispatch({
    command: get("mode") || "run",
    dir: get("working-directory"),
    policy: get("policy"),
    base: get("base-sha"),
    proposal: get("proposal"),
    store: get("store"),
    only: get("only"),
    slice: get("slice"),
    output: get("output-path"),
  });
  const doc = /** @type {any} */ (result);
  core.info(JSON.stringify(doc, null, 2));
  core.setOutput("store", store);
  core.setOutput("verdict", doc.verdict || "");
  core.setOutput("plan-digest", doc.plan_digest || "");
  if (doc.verdict) {
    await core.summary
      .addHeading(`ci-evidence: ${doc.verdict}`, 2)
      .addList([...(doc.discharged || []).map((/** @type {any} */ d) => `pass ${d.obligation}/${d.shard}`), ...(doc.missing || []).map((/** @type {any} */ d) => `FAIL ${d.obligation}/${d.shard}: ${d.reason}`)])
      .write();
  }
  if (!ok) core.setFailed("ci-evidence: not every obligation is satisfied");
}

async function cli(/** @type {string[]} */ args) {
  const str = { type: /** @type {const} */ ("string") };
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { dir: str, policy: str, base: str, proposal: str, store: str, run: str, only: str, slice: str, output: str, "fail-fast": { type: "boolean" } },
  });
  if (positionals.length !== 1) {
    throw new InputError("usage: ci <plan|run|verify|why> [--dir D] [--policy P] [--base SHA] [--proposal F] [--store D] [--run ID] [--only TASK] [--slice I/N] [--fail-fast] [--output F]");
  }
  const { ok, result } = await dispatch({ ...values, command: positionals[0], failFast: values["fail-fast"] });
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  if (!ok) process.exitCode = 1;
}

if (require.main === require.cache[eval('__filename')]) {
  if (process.argv[2] === "--cli") {
    cli(process.argv.slice(3)).catch((err) => {
      process.stderr.write(`ci: ${errorMessage(err)}\n`);
      process.exitCode = 2;
    });
  } else {
    action().catch((err) => core.setFailed(errorMessage(err)));
  }
}

module.exports = __webpack_exports__;
/******/ })()
;