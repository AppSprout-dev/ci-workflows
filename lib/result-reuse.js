"use strict";

const fs = require("node:fs");
const path = require("node:path");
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
