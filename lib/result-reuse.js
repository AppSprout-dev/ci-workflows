"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { InputError } = require("./errors");
const { treeDigest, isGlob, strictGlob, digestBlobs } = require("./tree-digest");
const { isForeignRun, DEFAULT_MAX_AGE_HOURS } = require("./reuse-store");
const {
  computeKey,
  eligibility,
  writeRecord,
  readRecord,
  detectToolchains,
  fileSha256,
  sha256Canonical,
} = require("./reuse");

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
