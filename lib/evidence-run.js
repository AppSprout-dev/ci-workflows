"use strict";

// Executor and file store around the pure planner and verifier.

const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");
const ev = require("./evidence");
const { InputError, errorMessage } = require("./errors");
const { walkFiles } = require("./io");
const { listTracked, hashFiles } = require("./tree-digest");
const { readWorkCount } = require("./counts");
const { parseJunit, stripBom } = require("./junit");
const { clipLine, clipExcerpt } = require("./redact");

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
