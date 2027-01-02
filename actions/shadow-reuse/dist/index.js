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
  readRecord,
  shadowDecision,
  configChanged,
} = __nccwpck_require__(220);
const { computeReuseKey } = __nccwpck_require__(386);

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
  const recordDir = core.getInput("record-dir") || path.join(process.env.RUNNER_TEMP || ".", "shadow-reuse");
  const workflowPath = core.getInput("workflow-path") || ".github/workflows/fast-gate.yml";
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
      fork: String(process.env.GITHUB_EVENT_NAME || "") === "pull_request" && Boolean(job.fork),
    });
    let decision = { prediction: "would-run", reason: eligible.reason, skip: false };
    if (eligible.eligible) {
      const key = computeReuseKey({
        jobId,
        command,
        args: Array.isArray(job.args) ? job.args : [],
        inputs: job.inputs,
        workdir,
        reuseConfigPath: configPath,
        workflowPath,
        ciWorkflowsSha: core.getInput("ci-workflows-sha") || process.env.GITHUB_SHA || "",
        envNames: Array.isArray(job.env) ? job.env : [],
        extra,
      });
      const record = readRecord(recordDir, key.key);
      const changed = configChanged(workdir, baseSha, [configPath, workflowPath, ...(job.inputs || [])]);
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

/***/ 386
(module, __unused_webpack_exports, __nccwpck_require__) {



const fs = __nccwpck_require__(24);
const path = __nccwpck_require__(760);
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
  if (String(eventName || vars.GITHUB_EVENT_NAME || "") !== "pull_request") {
    return false;
  }
  const head = String(vars.GITHUB_HEAD_REF_REPO || vars.CI_FORK_REPO || "");
  const base = String(vars.GITHUB_REPOSITORY || "");
  if (head && base && head !== base) {
    return true;
  }
  return String(vars.CI_FORK_PR || "") === "true";
}

/**
 * @param {{ jobId: string, command: string, args?: string[], inputs: string[], workdir: string, reuseConfigPath: string, workflowPath: string, ciWorkflowsSha: string, envNames?: string[], extra?: Record<string, unknown>, repository?: string, env?: NodeJS.ProcessEnv }} input
 */
function computeReuseKey(input) {
  const env = input.env || process.env;
  const repository = String(input.repository || env.GITHUB_REPOSITORY || "");
  if (!repository) {
    throw new Error("repository identity is missing");
  }
  const cargoManifests = listCargoManifests(input.workdir);
  const inputs = [...new Set([...(input.inputs || []), ...cargoManifests])];
  const envNames = cargoManifests.length
    ? [...new Set([...(input.envNames || []), ...CARGO_REUSE_ENV])]
    : input.envNames || [];
  const base = computeKey({
    jobId: input.jobId,
    command: input.command,
    args: input.args || [],
    inputs,
    workdir: input.workdir,
    reuseConfigPath: input.reuseConfigPath,
    workflowPath: input.workflowPath,
    ciWorkflowsSha: input.ciWorkflowsSha,
    toolchains: detectToolchains(),
    envNames,
    env,
    repository,
  });
  if (!input.extra) {
    return base;
  }
  const payload = { ...base.payload, extra: input.extra };
  return { key: sha256Canonical(payload), payload };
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
  const missing = cargoRequiredInputs(workdir).filter((rel) => !declared.has(rel));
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

/***/ 220
(module, __unused_webpack_exports, __nccwpck_require__) {



const crypto = __nccwpck_require__(598);
const fs = __nccwpck_require__(24);
const path = __nccwpck_require__(760);
const { spawnSync } = __nccwpck_require__(421);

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
 * @param {{ jobId: string, command: string, args?: string[], inputs: string[], workdir: string, reuseConfigPath: string, workflowPath: string, ciWorkflowsSha: string, toolchains?: Record<string, string>, envNames?: string[], env?: NodeJS.ProcessEnv, osName?: string, arch?: string, runnerImage?: string, repository?: string }} input
 */
function computeKey(input) {
  /** @type {Record<string, string>} */
  const blobs = {};
  for (const rel of input.inputs || []) {
    blobs[rel.replace(/\\/g, "/")] = gitBlobId(input.workdir, rel);
  }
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
  for (const rel of paths) {
    const result = spawnSync("git", ["diff", "--quiet", baseSha, "--", rel], { cwd: workdir });
    if (result.status !== 0) {
      return true;
    }
  }
  return false;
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
    const result = spawnSync(command, args, { encoding: "utf8" });
    if (result.status === 0) {
      out[command] = String(result.stdout || result.stderr || "").trim();
    }
  };
  capture("dotnet", ["--version"]);
  capture("rustc", ["-V"]);
  capture("cargo", ["-V"]);
  capture("python3", ["--version"]);
  capture("node", ["--version"]);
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
/******/ 	var __webpack_exports__ = __nccwpck_require__(897);
/******/ 	module.exports = __webpack_exports__;
/******/ 	
/******/ })()
;