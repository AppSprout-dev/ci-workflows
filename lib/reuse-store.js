"use strict";

// Authenticated, namespaced store for passing results.
//
// Records written by runs on the protected branch live in `protected`. Every
// other run writes to a namespace of its own ref and may read `protected`.
// Protected runs read only `protected`, so a pull request can never supply a
// result that the default branch reuses.

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { canonicalize } = require("./reuse");
const { parseJunitCounts } = require("./junit");
const { parseWorkCountFile } = require("./counts");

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
