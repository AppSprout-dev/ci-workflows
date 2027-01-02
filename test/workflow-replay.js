"use strict";

// Executes a reusable workflow of this repository on the local machine.
// Conditions, inputs, outputs, shell steps, and bundled actions run as written.
// GitHub-hosted services (checkout, artifacts, cache, paths-filter) are emulated.
// Unknown actions, functions, or syntax fail the replay.

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const { spawn, spawnSync } = require("node:child_process");
const { parseYaml } = require("../tools/workflow-yaml");
const { classifyFiles, parseFilterYaml } = require("./dorny-match");

const ROOT = path.resolve(__dirname, "..");
const REPO = "example/replay";

const truthy = (v) => !(v === false || v === null || v === undefined || v === 0 || v === "" || Number.isNaN(v));
const str = (v) => (v === null || v === undefined ? "" : typeof v === "object" ? JSON.stringify(v) : String(v));
function num(v) {
  if (v === null || v === undefined) return 0;
  if (typeof v === "boolean") return v ? 1 : 0;
  return Number(v);
}
function equals(a, b) {
  a = a ?? null;
  b = b ?? null;
  if (typeof a === "string" && typeof b === "string") return a.toLowerCase() === b.toLowerCase();
  if (a === null || b === null || typeof a !== typeof b) return num(a) === num(b);
  return a === b;
}

function evaluate(expr, ctx, status) {
  const tokens = [];
  const re = /\s*(?:('(?:[^']|'')*')|(&&|\|\||==|!=|[()!,])|(-?\d+(?:\.\d+)?)(?![\w-])|([A-Za-z_][\w.-]*))/y;
  const text = expr.trim();
  while (re.lastIndex < text.length) {
    const at = re.lastIndex;
    const m = re.exec(text);
    if (!m) throw new Error(`unsupported expression near: ${text.slice(at)}`);
    if (m[1] !== undefined) tokens.push({ lit: m[1].slice(1, -1).replace(/''/g, "'") });
    else if (m[2]) tokens.push({ op: m[2] });
    else if (m[3]) tokens.push({ lit: Number(m[3]) });
    else tokens.push({ id: m[4] });
  }
  let i = 0;
  const isOp = (op) => tokens[i] && tokens[i].op === op;
  const take = (op) => {
    if (!isOp(op)) throw new Error(`expected ${op} in ${expr}`);
    i += 1;
  };
  const fns = {
    always: () => true,
    success: () => status.success,
    failure: () => !status.success,
    cancelled: () => false,
    fromJSON: (v) => JSON.parse(str(v)),
    toJSON: (v) => JSON.stringify(v, null, 2),
    contains: (a, b) => (Array.isArray(a) ? a.some((x) => equals(x, b)) : str(a).toLowerCase().includes(str(b).toLowerCase())),
    startsWith: (a, b) => str(a).toLowerCase().startsWith(str(b).toLowerCase()),
    hashFiles: () => "",
    format: (f, ...args) => str(f).replace(/\{\{|\}\}|\{(\d+)\}/g, (m, n) => (m === "{{" ? "{" : m === "}}" ? "}" : str(args[Number(n)]))),
  };
  function primary() {
    const t = tokens[i++];
    if (!t) throw new Error(`unexpected end of ${expr}`);
    if ("lit" in t) return t.lit;
    if (t.op === "(") {
      const v = or();
      take(")");
      return v;
    }
    if (!t.id) throw new Error(`unexpected ${t.op} in ${expr}`);
    if (isOp("(")) {
      i += 1;
      const args = [];
      while (!isOp(")")) {
        args.push(or());
        if (!isOp(")")) take(",");
      }
      take(")");
      if (!fns[t.id]) throw new Error(`unsupported function ${t.id}`);
      return fns[t.id](...args);
    }
    if (t.id === "true") return true;
    if (t.id === "false") return false;
    if (t.id === "null") return null;
    const parts = t.id.split(".");
    if (!(parts[0] in ctx)) throw new Error(`unsupported context ${parts[0]}`);
    let v = ctx;
    for (const p of parts) v = v !== null && typeof v === "object" && Object.hasOwn(v, p) ? v[p] : null;
    return v ?? null;
  }
  function unary() {
    if (isOp("!")) {
      i += 1;
      return !truthy(unary());
    }
    return primary();
  }
  function cmp() {
    let v = unary();
    while (isOp("==") || isOp("!=")) {
      const op = tokens[i++].op;
      const eq = equals(v, unary());
      v = op === "==" ? eq : !eq;
    }
    return v;
  }
  function and() {
    let v = cmp();
    while (isOp("&&")) {
      i += 1;
      const r = cmp();
      v = truthy(v) ? r : v;
    }
    return v;
  }
  function or() {
    let v = and();
    while (isOp("||")) {
      i += 1;
      const r = and();
      v = truthy(v) ? v : r;
    }
    return v;
  }
  const out = or();
  if (i < tokens.length) throw new Error(`trailing tokens in ${expr}`);
  return out;
}

function interpolate(value, ctx, status) {
  if (typeof value !== "string") return str(value);
  return value.replace(/\$\{\{((?:'(?:[^']|'')*'|[^'}]|\}(?!\}))*)\}\}/g, (_, e) => str(evaluate(e, ctx, status)));
}

function condition(raw, ctx, status) {
  if (raw === undefined) return status.success;
  let expr = String(raw).trim();
  const wrapped = /^\$\{\{([\s\S]*)\}\}$/.exec(expr);
  if (wrapped) expr = wrapped[1];
  if (!/\b(always|success|failure|cancelled)\s*\(/.test(expr) && !status.success) return false;
  return truthy(evaluate(expr, ctx, status));
}

function readCommandFile(file) {
  const out = {};
  const lines = fs.readFileSync(file, "utf8").split("\n");
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const multi = /^([^=<]+)<<(.+)$/.exec(line);
    if (multi) {
      const body = [];
      while (lines[++i] !== multi[2]) {
        if (i >= lines.length) throw new Error("unterminated command file entry");
        body.push(lines[i]);
      }
      out[multi[1]] = body.join("\n");
    } else if (line.includes("=")) {
      const at = line.indexOf("=");
      out[line.slice(0, at)] = line.slice(at + 1);
    }
  }
  return out;
}

function git(cwd, ...args) {
  const r = spawnSync("git", ["-c", "user.email=ci@example.com", "-c", "user.name=ci", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

function exec(bin, args, { cwd, env }) {
  return new Promise((resolve) => {
    const child = spawn(bin, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("error", (err) => resolve({ code: 1, out: String(err) }));
    child.on("close", (code) => resolve({ code: code ?? 1, out }));
  });
}

/** A shared fixture history and a local stand-in for the jobs API. */
async function createHarness({ changed = "fixtures/change.txt" } = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "replay-")));
  const origin = path.join(dir, "origin");
  fs.mkdirSync(origin);
  fs.cpSync(path.join(ROOT, "fixtures"), path.join(origin, "fixtures"), { recursive: true });
  fs.cpSync(path.join(ROOT, ".github"), path.join(origin, ".github"), { recursive: true });
  fs.writeFileSync(path.join(origin, "README.md"), "base\n");
  fs.writeFileSync(path.join(origin, ".gitignore"), ".ci-workflows/\n");
  git(origin, "init", "-q", "-b", "main");
  git(origin, "add", "-A");
  git(origin, "commit", "-q", "-m", "base");
  const base = git(origin, "rev-parse", "HEAD");
  fs.appendFileSync(path.join(origin, changed), "change\n");
  git(origin, "add", "-A");
  git(origin, "commit", "-q", "-m", "change");
  const head = git(origin, "rev-parse", "HEAD");
  const tools = path.join(dir, "tools");
  fs.mkdirSync(tools);
  if (process.env.RUNNER_TEMP && fs.existsSync(path.join(process.env.RUNNER_TEMP, "static-check-tools"))) {
    fs.cpSync(path.join(process.env.RUNNER_TEMP, "static-check-tools"), tools, { recursive: true });
  }
  const jobs = [];
  const server = http.createServer((req, res) => {
    const log = /\/actions\/jobs\/(\d+)\/logs/.exec(req.url);
    if (log) return res.end(jobs.find((j) => j.id === Number(log[1])).log);
    if (/\/actions\/runs\/\d+\/jobs/.test(req.url)) {
      res.setHeader("content-type", "application/json");
      return res.end(JSON.stringify({ total_count: jobs.length, jobs: jobs.map(({ log: _l, ...j }) => j) }));
    }
    res.statusCode = 404;
    res.end("{}");
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const api = `http://127.0.0.1:${server.address().port}`;
  return {
    dir, origin, base, head, tools, jobs, api, changed,
    addJob(job) {
      const entry = { id: jobs.length + 1, status: "completed", steps: [], log: "", ...job };
      jobs.push(entry);
      return entry;
    },
    apiEnv: () => ({ GITHUB_API_URL: api, GITHUB_REPOSITORY: REPO, GITHUB_RUN_ID: "1", GITHUB_TOKEN: "replay" }),
    async close() {
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

function cleanEnv() {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (!/^(GITHUB_|RUNNER_|INPUT_|CI_|ACTIONS_|NODE_TEST|STATE_)/.test(k) && k !== "CI") env[k] = v;
  }
  return env;
}

async function replay(h, caller, workflowFile, given, { event = "pull_request" } = {}) {
  const wf = parseYaml(fs.readFileSync(path.join(ROOT, workflowFile), "utf8"));
  const declared = wf.on.workflow_call.inputs;
  const inputs = {};
  for (const [k, spec] of Object.entries(declared)) inputs[k] = spec.default ?? (spec.type === "boolean" ? false : "");
  for (const [k, v] of Object.entries(given)) {
    if (!(k in declared)) throw new Error(`${caller}: unknown input ${k}`);
    inputs[k] = v;
  }
  const repoRef = { full_name: REPO, private: false, default_branch: "main" };
  const payload = event === "pull_request"
    ? { repository: repoRef, pull_request: { number: 1, labels: [], base: { sha: h.base, ref: "main", repo: repoRef }, head: { sha: h.head, ref: "change", repo: repoRef } } }
    : { repository: repoRef, before: h.base, after: h.head };
  const github = {
    workflow: "ci", event_name: event, event: payload, sha: h.head, token: "replay", repository: REPO,
    ref: event === "pull_request" ? "refs/pull/1/merge" : "refs/heads/main", run_id: "1",
  };
  const root = fs.mkdtempSync(path.join(h.dir, "call-"));
  const eventPath = path.join(root, "event.json");
  fs.writeFileSync(eventPath, JSON.stringify(payload));
  const artifacts = path.join(root, "artifacts");
  fs.mkdirSync(artifacts);
  const env = {};
  for (const [k, v] of Object.entries(wf.env || {})) env[k] = interpolate(v, { github, inputs }, { success: true });

  const results = {};
  const order = [];
  const needsOf = (job) => (job.needs === undefined ? [] : [].concat(job.needs));
  const visit = (id) => {
    if (order.includes(id)) return;
    needsOf(wf.jobs[id]).forEach(visit);
    order.push(id);
  };
  Object.keys(wf.jobs).forEach(visit);

  for (const id of order) {
    const job = wf.jobs[id];
    const needs = {};
    for (const n of needsOf(job)) needs[n] = results[n];
    const upstreamOk = Object.values(needs).every((n) => n.result === "success");
    const jobCtx = { status: "success", workflow_repository: "example/ci-workflows", workflow_sha: h.head };
    const ctx = { github, inputs, env, needs, job: jobCtx, steps: {}, runner: { os: "Linux", temp: path.join(root, id, "temp") } };
    const name = `${caller} / ${job.name || id}`;
    if (!condition(job.if, ctx, { success: upstreamOk })) {
      results[id] = { result: "skipped", outputs: {} };
      h.addJob({ name, conclusion: "skipped" });
      continue;
    }
    interpolate(job["runs-on"], ctx, { success: true });
    interpolate(job["timeout-minutes"], ctx, { success: true });
    const ws = path.join(root, id, "ws");
    const cmd = path.join(root, id, "cmd");
    for (const d of [ws, cmd, ctx.runner.temp]) fs.mkdirSync(d, { recursive: true });
    fs.symlinkSync(h.tools, path.join(ctx.runner.temp, "static-check-tools"));
    const entry = h.addJob({ name, conclusion: null, status: "in_progress" });
    const jobEnv = {
      ...cleanEnv(), ...env, CI: "true", GITHUB_ACTIONS: "true", GITHUB_WORKSPACE: ws, GITHUB_REPOSITORY: REPO,
      GITHUB_REPOSITORY_OWNER: "example", GITHUB_RUN_ID: "1", GITHUB_RUN_ATTEMPT: "1", GITHUB_SHA: h.head,
      GITHUB_REF: github.ref, GITHUB_EVENT_NAME: event, GITHUB_EVENT_PATH: eventPath, GITHUB_API_URL: h.api,
      GITHUB_JOB: id, GITHUB_WORKFLOW: "ci", RUNNER_TEMP: ctx.runner.temp, RUNNER_OS: "Linux",
      RUNNER_ENVIRONMENT: "github-hosted", RUNNER_NAME: "replay", GITHUB_STEP_SUMMARY: path.join(cmd, "summary"),
    };
    const status = { success: true };
    const posts = [];
    const runProc = async (bin, args, cwd, extra) => {
      const files = { GITHUB_OUTPUT: path.join(cmd, "out"), GITHUB_ENV: path.join(cmd, "env"), GITHUB_STATE: path.join(cmd, "state"), GITHUB_PATH: path.join(cmd, "path") };
      for (const f of Object.values(files)) fs.writeFileSync(f, "");
      const r = await exec(bin, args, { cwd, env: { ...jobEnv, ...files, ...extra } });
      entry.log += r.out;
      Object.assign(jobEnv, readCommandFile(files.GITHUB_ENV));
      return { ok: r.code === 0, outputs: readCommandFile(files.GITHUB_OUTPUT), state: readCommandFile(files.GITHUB_STATE) };
    };
    let n = 0;
    for (const step of job.steps) {
      const stepName = step.name || `Run ${step.uses || step.run}`;
      const stepId = step.id || `__${n++}`;
      ctx.steps[stepId] = { outputs: {}, outcome: "skipped", conclusion: "skipped" };
      if (!condition(step.if, ctx, status)) {
        entry.steps.push({ name: stepName, conclusion: "skipped" });
        continue;
      }
      const w = {};
      for (const [k, v] of Object.entries(step.with || {})) w[k] = interpolate(v, ctx, status);
      const extra = {};
      for (const [k, v] of Object.entries(step.env || {})) extra[k] = interpolate(v, ctx, status);
      entry.log += `##[group]${stepName}\n`;
      for (const [k, v] of Object.entries(w)) entry.log += `  ${k}: ${v}\n`;
      let res = { ok: true, outputs: {} };
      const uses = (step.uses || "").split("@")[0];
      if (step.run !== undefined) {
        const script = interpolate(step.run, ctx, status);
        entry.log += `${script}\n`;
        if (step.shell && step.shell !== "bash") throw new Error(`unsupported shell ${step.shell}`);
        const cwd = path.resolve(ws, interpolate(step["working-directory"] || ".", ctx, status));
        res = await runProc("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", script], cwd, extra);
      } else if (uses === "actions/checkout") {
        if (w.repository) fs.symlinkSync(ROOT, path.join(ws, w.path));
        else git(root, "clone", "-q", ...(w["fetch-depth"] === "0" ? [] : ["--depth", w["fetch-depth"] || "1"]), `file://${h.origin}`, ws);
      } else if (uses === "actions/cache") {
        // Cold cache.
      } else if (uses === "dorny/paths-filter") {
        const c = classifyFiles([h.changed], parseFilterYaml(w.filters), w["predicate-quantifier"]);
        res.outputs = { code: String(c.codeChanged), docs: String(c.docsChanged), other: String(c.otherChanged) };
      } else if (uses === "actions/upload-artifact") {
        const src = path.resolve(ws, w.path);
        if (fs.existsSync(src)) {
          fs.mkdirSync(path.join(artifacts, w.name));
          fs.copyFileSync(src, path.join(artifacts, w.name, path.basename(src)));
        } else if (w["if-no-files-found"] === "error") res.ok = false;
      } else if (uses === "actions/download-artifact") {
        const dest = path.resolve(ws, w.path || ".");
        if (w.name) {
          if (fs.existsSync(path.join(artifacts, w.name))) fs.cpSync(path.join(artifacts, w.name), dest, { recursive: true });
          else res.ok = false;
        } else {
          const re = new RegExp(`^${w.pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`);
          for (const a of fs.readdirSync(artifacts).filter((x) => re.test(x))) fs.cpSync(path.join(artifacts, a), path.join(dest, a), { recursive: true });
        }
      } else if (uses.startsWith("./")) {
        const actionDir = path.join(ws, uses);
        const meta = parseYaml(fs.readFileSync(path.join(actionDir, "action.yml"), "utf8"));
        const actionEnv = { ...extra, GITHUB_ACTION_PATH: actionDir };
        const key = (k) => `INPUT_${k.toUpperCase()}`;
        for (const [k, spec] of Object.entries(meta.inputs || {})) actionEnv[key(k)] = str(spec.default);
        for (const [k, v] of Object.entries(w)) {
          if (!(k in (meta.inputs || {}))) throw new Error(`${uses} has no input ${k}`);
          actionEnv[key(k)] = v;
        }
        res = await runProc(process.execPath, [path.join(actionDir, meta.runs.main)], ws, actionEnv);
        if (meta.runs.post) {
          const state = Object.fromEntries(Object.entries(res.state).map(([k, v]) => [`STATE_${k}`, v]));
          posts.unshift(() => runProc(process.execPath, [path.join(actionDir, meta.runs.post)], ws, { ...actionEnv, ...state }));
        }
      } else {
        throw new Error(`unsupported action ${step.uses}`);
      }
      const outcome = res.ok ? "success" : "failure";
      ctx.steps[stepId] = { outputs: res.outputs, outcome, conclusion: outcome };
      entry.steps.push({ name: stepName, conclusion: outcome });
      if (!res.ok) {
        status.success = false;
        jobCtx.status = "failure";
      }
    }
    for (const post of posts) if (!(await post()).ok) status.success = false;
    const outputs = {};
    for (const [k, v] of Object.entries(job.outputs || {})) {
      const value = interpolate(v, ctx, status);
      if (value !== "") outputs[k] = value;
    }
    results[id] = { result: status.success ? "success" : "failure", outputs };
    entry.status = "completed";
    entry.conclusion = results[id].result;
  }
  return { results, artifacts };
}

module.exports = { createHarness, replay, evaluate, exec, cleanEnv, ROOT };
