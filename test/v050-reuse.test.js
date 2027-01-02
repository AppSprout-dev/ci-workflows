"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { computeReuseKey, isForkPullRequest } = require("../lib/result-reuse");
const { sha256Canonical } = require("../lib/reuse");
const { trustFor, saveRecord, findRecord, restoreRecord, namespaceDir } = require("../lib/reuse-store");
const { hashFiles, strictGlob } = require("../lib/tree-digest");
const { makeCount } = require("../lib/counts");

const ROOT = path.resolve(__dirname, "..");
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "v050-reuse-"));
const MAIN = { GITHUB_EVENT_NAME: "push", GITHUB_REF: "refs/heads/main" };
const pr = (n) => ({ GITHUB_EVENT_NAME: "pull_request", GITHUB_REF: `refs/pull/${n}/merge` });

function git(dir, ...args) {
  const ran = spawnSync("git", ["-c", "user.email=ci@example.com", "-c", "user.name=ci", ...args], { cwd: dir, encoding: "utf8" });
  assert.equal(ran.status, 0, ran.stderr);
  return ran.stdout.trim();
}
function put(dir, rel, text) {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), text);
  git(dir, "add", "-A");
}
function repo(job = { inputs: ["src/app.py"] }) {
  const dir = tmp();
  git(dir, "init", "-q", "-b", "main");
  put(dir, "src/app.py", "x = 1\n");
  put(dir, ".github/workflows/ci.yml", "name: ci\n");
  put(dir, ".ci/reuse.json", JSON.stringify({ jobs: { test: job } }));
  git(dir, "commit", "-q", "-m", "base");
  return dir;
}
const keyOf = (workdir, extra = {}) =>
  computeReuseKey({ jobId: "test", command: "t", inputs: ["src/app.py"], workdir, reuseConfigPath: ".ci/reuse.json", workflowPath: "", ciWorkflowsSha: "e", repository: "o/r", env: {}, toolchains: {}, ...extra }).key;
const store = (root, env, extra = {}) => ({ root, repository: "o/r", trust: trustFor(env), ...extra });
const fields = { key: "k1", run_id: "5", run_attempt: 1, commit: "c" };

function action(dir, records, env, inputs) {
  const out = path.join(tmp(), "out");
  fs.writeFileSync(out, "");
  const all = { "job-id": "test", command: "t", "working-directory": dir, "record-dir": records, "reuse-mode": "enforce", ...inputs };
  const vars = { PATH: process.env.PATH, HOME: process.env.HOME, GITHUB_OUTPUT: out, GITHUB_REPOSITORY: "o/r", GITHUB_RUN_ID: "9", ...env };
  for (const [k, v] of Object.entries(all)) vars[`INPUT_${k.toUpperCase()}`] = v;
  const ran = spawnSync(process.execPath, [path.join(ROOT, "actions/result-reuse/src/index.js")], { cwd: dir, env: vars, encoding: "utf8" });
  return { status: ran.status, log: ran.stdout + ran.stderr, report: JSON.parse(fs.readFileSync(path.join(dir, "result-reuse.json"), "utf8")) };
}

describe("reuse keys", () => {
  it("change when a new tracked file appears", () => {
    const dir = repo();
    const before = keyOf(dir);
    fs.writeFileSync(path.join(dir, "generated.txt"), "untracked");
    assert.equal(keyOf(dir), before);
    git(dir, "add", "generated.txt");
    assert.notEqual(keyOf(dir), before);
  });

  it("honor exclusions but never exclude workflows or declared inputs", () => {
    const dir = repo();
    const exclude = ["docs/**", "**/*.yml", "src/**"];
    const before = keyOf(dir, { exclude });
    put(dir, "docs/a.md", "a");
    assert.equal(keyOf(dir, { exclude }), before);
    put(dir, ".github/workflows/ci.yml", "name: other\n");
    const mid = keyOf(dir, { exclude });
    assert.notEqual(mid, before);
    put(dir, "src/app.py", "x = 2\n");
    assert.notEqual(keyOf(dir, { exclude }), mid);
  });

  it("expand globs and directories and reject empty matches", () => {
    const dir = repo();
    assert.ok(keyOf(dir, { inputs: ["src/**/*.py", "src"] }));
    assert.throws(() => keyOf(dir, { inputs: ["lib/*.py"] }), /matches no tracked files/);
    assert.throws(() => keyOf(dir, { inputs: ["nope.py"] }), /missing/);
    assert.equal(strictGlob("a/**/b").test("a/xb"), false);
    assert.equal(strictGlob("a/**/b").test("a/b"), true);
  });

  it("cover files outside a subdirectory", () => {
    const dir = repo();
    const sub = path.join(dir, "src");
    const before = keyOf(sub, { inputs: ["app.py"] });
    put(dir, "top.txt", "1");
    assert.notEqual(keyOf(sub, { inputs: ["app.py"] }), before);
  });

  it("batch hashing matches per-file hashing", () => {
    const dir = repo();
    put(dir, "with space.txt", "s");
    put(dir, '"quoted".txt', "q");
    const files = ["src/app.py", "with space.txt", '"quoted".txt'];
    const got = hashFiles(dir, files);
    for (const f of files) assert.equal(got[f], git(dir, "hash-object", "--", f));
  });
});

describe("reuse trust", () => {
  it("never lets main or another PR read a PR record", () => {
    const root = tmp();
    saveRecord(store(root, pr(1)), fields, {});
    assert.ok(findRecord(store(root, pr(1)), "k1").record);
    assert.equal(findRecord(store(root, MAIN), "k1").record, null);
    assert.equal(findRecord(store(root, pr(2)), "k1").record, null);
    // Copying the file into the protected namespace does not help.
    const from = namespaceDir(root, "o/r", trustFor(pr(1)).namespace);
    const to = namespaceDir(root, "o/r", "protected");
    fs.cpSync(from, to, { recursive: true });
    assert.equal(findRecord(store(root, MAIN), "k1").tampered, true);
  });

  it("lets PRs read protected records", () => {
    const root = tmp();
    saveRecord(store(root, MAIN), fields, {});
    assert.equal(findRecord(store(root, pr(3)), "k1").record.tier, "protected");
  });

  it("treats only direct runs on the protected branch as protected", () => {
    for (const event of ["pull_request", "pull_request_target", "merge_group", "workflow_run", ""]) {
      assert.equal(trustFor({ ...MAIN, GITHUB_EVENT_NAME: event }).tier, "scoped");
    }
    assert.equal(trustFor({ ...MAIN, GITHUB_REF: "refs/heads/dev" }).tier, "scoped");
    assert.equal(trustFor({ ...MAIN, GITHUB_REF: "refs/heads/dev" }, "dev").tier, "protected");
  });

  it("rejects records whose hash was recomputed without the key", () => {
    const root = tmp();
    const s = store(root, MAIN, { hmacKey: "secret" });
    const record = saveRecord(s, fields, {});
    const forged = { ...record, run_id: "6" };
    forged.record_hmac = sha256Canonical(forged);
    fs.writeFileSync(path.join(namespaceDir(root, "o/r", "protected"), "k1.json"), JSON.stringify(forged));
    assert.equal(findRecord(s, "k1").tampered, true);
  });

  it("expires old records", () => {
    const root = tmp();
    saveRecord(store(root, MAIN, { now: Date.now() - 200 * 3600e3 }), fields, {});
    assert.match(findRecord(store(root, MAIN), "k1").reason, /expired/);
  });

  it("treats unreadable or deleted origins as foreign", () => {
    const dir = tmp();
    const event = path.join(dir, "e.json");
    const env = { GITHUB_REPOSITORY: "o/r", GITHUB_EVENT_PATH: event };
    fs.writeFileSync(event, JSON.stringify({ pull_request: { head: { repo: null } } }));
    assert.equal(isForkPullRequest("pull_request", env), true);
    fs.writeFileSync(event, "{");
    assert.equal(isForkPullRequest("pull_request", env), true);
    fs.writeFileSync(event, JSON.stringify({ pull_request: { head: { repo: { full_name: "o/r" } } } }));
    assert.equal(isForkPullRequest("pull_request", env), false);
  });

  it("refuses failing reports and restores counted runs without JUnit", () => {
    const root = tmp();
    const dir = tmp();
    const s = store(root, MAIN);
    const junitPath = path.join(dir, "j.xml");
    const workCountPath = path.join(dir, "w.json");
    fs.writeFileSync(junitPath, '<testsuite tests="1" failures="1"><testcase name="a"><failure/></testcase></testsuite>');
    assert.throws(() => saveRecord(s, fields, { junitPath }), /failed tests/);
    fs.rmSync(junitPath);
    fs.writeFileSync(workCountPath, JSON.stringify(makeCount("test", { source: "runner-output", executed: 3, skipped: 0, failed: 0, status: "counted" })));
    const record = saveRecord(s, fields, { junitPath, workCountPath });
    fs.rmSync(workCountPath);
    assert.equal(restoreRecord(s, record, { junitPath, workCountPath }).ok, true);
    assert.ok(fs.existsSync(workCountPath));
    fs.writeFileSync(path.join(namespaceDir(root, "o/r", "protected"), "k1.work-count.json"), "{}");
    assert.equal(restoreRecord(s, record, { junitPath, workCountPath }).ok, false);
  });
});

describe("result-reuse action", () => {
  it("round-trips on main and isolates PR records", () => {
    const dir = repo();
    const records = tmp();
    assert.equal(action(dir, records, pr(1), { mode: "record" }).report.recorded, true);
    assert.equal(action(dir, records, MAIN, { mode: "lookup" }).report.skip, false);
    assert.equal(action(dir, records, MAIN, { mode: "record" }).report.trust_tier, "protected");
    assert.equal(action(dir, records, MAIN, { mode: "lookup" }).report.skip, true);
  });

  it("does not record when inputs changed during the run", () => {
    const dir = repo();
    const records = tmp();
    action(dir, records, MAIN, { mode: "lookup" });
    fs.writeFileSync(path.join(dir, "src/app.py"), "x = 3\n");
    const { report } = action(dir, records, MAIN, { mode: "record" });
    assert.equal(report.recorded, false);
    assert.match(report.record_reason, /inputs changed/);
  });

  it("report mode applies the same restore checks as enforce", () => {
    const dir = repo();
    const records = tmp();
    action(dir, records, MAIN, { mode: "record" });
    const { report } = action(dir, records, MAIN, { mode: "lookup", "reuse-mode": "report", "junit-path": path.join(records, "j.xml") });
    assert.equal(report.would_reuse, false);
  });
});
