"use strict";

const { describe, it, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const ev = require("../lib/evidence");
const runner = require("../lib/evidence-run");
const { buildSummary, validateSummary } = require("../actions/ci-summary/src/index");
const { codeOwnersFor } = require("../actions/static-check/src/approval");
const { shadowProof } = require("../lib/evidence-shadow");

const ROOT = path.resolve(__dirname, "..");
const NOW = Date.parse("2027-01-02T00:00:00Z");
const policy = (...obligations) => ({ policy: "ci/policy@1", obligations });
const check = (id, more = {}) => ({ id, kind: "check", runner: { adapter: "command", argv: ["true"] }, ...more });
const unit = { id: "unit", kind: "test", runner: { adapter: "pytest" }, shard_by: { files: "tests/*.py" }, inputs: { exclude: ["docs/**"] }, needs: ["build"] };
const blobs = { "tests/a.py": "1", "tests/b.py": "2", "src/x.py": "3", "docs/r.md": "4" };
const plan = (doc, more = {}) => ev.buildPlan({ policy: ev.effectivePolicy(null, doc), blobs, engine: "e", ...more });
const record = (t, more = {}) => ({ evidence: "ci/evidence@1", task_key: t.task_key, obligation: t.obligation, shard: t.shard, inputs_digest: t.inputs_digest, env_digest: t.env_digest, engine_digest: t.engine_digest, outcome: "pass", exit_code: 0, counts: { executed: 2, failed: 0, skipped: 0 }, producer: { kind: "executor", run: "r1", attempt: 1 }, created_at: "2027-01-02T00:00:00Z", ...more });
const verdict = (p, records) => ev.verify(p, records, { run: "r1", now: NOW });

describe("evidence policy and plan", () => {
  it("rejects malformed policies", () => {
    for (const doc of [
      {}, policy(), policy(check("a"), check("a")), policy(check("a", { needs: ["b"] })),
      policy(check("a", { needs: ["b"] }), check("b", { needs: ["a"] })),
      policy(check("a", { kind: "test", min_executed: 0 })), policy(check("a", { satisfied: true })),
      policy(check("a", { skip: {} })), policy(check("a", { runner: { adapter: "command" } })), policy(check("../a")),
    ]) assert.throws(() => ev.parsePolicy(doc), JSON.stringify(doc));
    assert.throws(() => plan(policy(check("a", { shard_by: { files: "none/*" } }))), /matches no files/);
  });

  it("orders dependencies and keys tasks by content", () => {
    const doc = policy(unit, check("build"));
    const p = plan(doc);
    assert.deepEqual(p.tasks.map((t) => t.id), ["build/all", "unit/tests/a.py", "unit/tests/b.py"]);
    assert.equal(plan(doc).plan_digest, p.plan_digest);
    assert.notEqual(plan(doc, { blobs: { ...blobs, "src/new.py": "9" } }).plan_digest, p.plan_digest);
    assert.notEqual(plan(doc, { engine: "f" }).plan_digest, p.plan_digest);
    const solo = policy({ ...unit, needs: [] });
    assert.equal(plan(solo, { blobs: { ...blobs, "docs/r.md": "5" } }).plan_digest, plan(solo).plan_digest);
  });

  it("keeps base obligations when a change edits the policy", () => {
    const base = policy(check("a"), check("b"));
    const head = policy(check("a", { runner: { adapter: "command", argv: ["other"] } }), check("c", { needs: ["a"] }));
    const merged = ev.effectivePolicy(base, head).obligations;
    assert.deepEqual(merged.map((o) => o.id).sort(), ["a", "a@next", "b", "c"]);
    assert.deepEqual(merged.find((o) => o.id === "c").needs, ["a@next"]);
    assert.equal(ev.effectivePolicy(base, null).obligations.length, 2);
  });

  it("lets agents reorder and add work only", () => {
    const doc = policy(check("build"), unit, check("lint"));
    const p = plan(doc, { proposal: { proposal: "ci/proposal@1", first: ["lint"], extra: [check("more")] } });
    assert.equal(p.tasks[0].id, "lint/all");
    assert.equal(p.tasks.length, 5);
    assert.equal(verdict(p, p.tasks.filter((t) => !t.proposed).map((t) => record(t))).verdict, "fail");
    assert.equal(verdict(p, p.tasks.filter((t) => t.proposed).map((t) => record(t))).verdict, "fail");
    for (const field of ["skip", "satisfied", "evidence", "verdict"]) {
      assert.throws(() => plan(doc, { proposal: { proposal: "ci/proposal@1", [field]: ["lint"] } }), /unknown field/);
    }
    assert.throws(() => plan(doc, { proposal: { proposal: "ci/proposal@1", first: ["nope"] } }));
  });
});

describe("evidence verifier", () => {
  const p = plan(policy(check("build"), unit));
  const good = p.tasks.map((t) => record(t));
  it("passes with one valid record per shard", () => assert.equal(verdict(p, good).verdict, "pass"));
  const cases = {
    "missing": (r) => r.slice(0, 2),
    "duplicate": (r) => [...r, r[1]],
    "failed outcome": (r) => [r[0], { ...r[1], outcome: "fail" }, r[2]],
    "unknown outcome": (r) => [r[0], { ...r[1], outcome: "skipped" }, r[2]],
    "nonzero exit": (r) => [r[0], { ...r[1], exit_code: 1 }, r[2]],
    "failed count": (r) => [r[0], { ...r[1], counts: { executed: 2, failed: 1, skipped: 0 } }, r[2]],
    "zero work": (r) => [r[0], { ...r[1], counts: { executed: 0, failed: 0, skipped: 3 } }, r[2]],
    "string count": (r) => [r[0], { ...r[1], counts: { executed: "2", failed: 0, skipped: 0 } }, r[2]],
    "wrong shard": (r) => [r[0], { ...r[1], shard: "x" }, r[2]],
    "wrong inputs": (r) => [r[0], { ...r[1], inputs_digest: "x" }, r[2]],
    "wrong engine": (r) => [r[0], { ...r[1], engine_digest: "x" }, r[2]],
    "agent producer": (r) => [r[0], { ...r[1], producer: { kind: "agent", run: "r1", attempt: 1 } }, r[2]],
    "other run": (r) => [r[0], { ...r[1], producer: { kind: "executor", run: "r0", attempt: 1 } }, r[2]],
    "stale": (r) => [r[0], { ...r[1], created_at: "2026-01-01T00:00:00Z" }, r[2]],
    "future": (r) => [r[0], { ...r[1], created_at: "2028-01-01T00:00:00Z" }, r[2]],
    "failed dependency": (r) => r.slice(1),
  };
  for (const [name, mutate] of Object.entries(cases)) {
    it(`fails on ${name}`, () => assert.equal(verdict(p, mutate(good)).verdict, "fail"));
  }
  it("fails an empty plan and an empty run id", () => {
    assert.equal(verdict({ ...p, tasks: [] }, []).verdict, "fail");
    assert.equal(ev.verify(p, good, { run: "", now: NOW }).verdict, "fail");
  });
});

describe("evidence executor", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "evidence-"));
  after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(GITHUB_|RUNNER_|NODE_TEST|INPUT_)/.test(k)));
  const git = (cwd, ...args) => {
    const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  let n = 0;
  const repo = (doc, files = {}) => {
    const dir = path.join(tmp, `repo${n++}`);
    for (const [f, body] of Object.entries({ ".ci/policy.json": JSON.stringify(doc), ...files })) {
      fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
      fs.writeFileSync(path.join(dir, f), body);
    }
    git(dir, "init", "-q");
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "init");
    return dir;
  };
  const ci = (dir, ...args) => {
    const r = spawnSync(process.execPath, [path.join(ROOT, "tools/ci.js"), ...args, "--dir", dir, "--store", `${dir}-store`], { encoding: "utf8", env });
    return { code: r.status, doc: r.stdout ? JSON.parse(r.stdout) : null, err: r.stderr };
  };
  const junit = (body, fails) => `require("fs").writeFileSync(process.env.CI_JUNIT_PATH, '<testsuite tests="2" failures="${fails}"><testcase classname="c" name="one" time="0.5"/>${body}</testsuite>')`;
  const node = (id, code, more = {}) => ({ id, kind: "test", runner: { adapter: "command", argv: [process.execPath, "-e", code] }, ...more });

  it("runs, verifies, and invalidates on change", () => {
    const dir = repo(policy(node("t", junit('<testcase name="two"/>', 0), { shards: ["a", "b"] })), { "f.txt": "1" });
    assert.equal(ci(dir, "plan").doc.tasks.length, 2);
    assert.equal(ci(dir, "run", "--run", "x", "--slice", "1/2").code, 0);
    assert.equal(ci(dir, "verify", "--run", "x").code, 1);
    assert.equal(ci(dir, "run", "--run", "x", "--slice", "2/2").code, 0);
    assert.equal(ci(dir, "verify", "--run", "x").doc.verdict, "pass");
    assert.equal(ci(dir, "why", "--run", "x").doc.slowest[0].ms, 500);
    fs.writeFileSync(path.join(dir, "f.txt"), "2");
    assert.equal(ci(dir, "verify", "--run", "x").code, 1);
  });

  it("reports masked failures with location and redaction", () => {
    const token = `ghs_${"a".repeat(30)}`;
    const dir = repo(policy(node("t", junit(`<testcase classname="c" name="two" file="f.js" line="7"><failure message="bad ${token}"/></testcase>`, 1)), check("after", { needs: ["t"] })));
    const r = ci(dir, "run");
    assert.equal(r.code, 1);
    const why = ci(dir, "why").doc;
    assert.equal(why.missing.length, 2);
    assert.deepEqual(why.failures[0].location, { path: "f.js", line: 7 });
    assert.equal(why.failures[0].message, "bad [redacted]");
    assert.deepEqual(why.failures[0].repro.argv, ["ci", "run", "--only", "t/all"]);
  });

  it("fails zero work, strict shell errors, and missing binaries", () => {
    const dir = repo(policy(node("zero", "0"), check("sh", { runner: { adapter: "command", command: "false | cat" } }), check("bin", { runner: { adapter: "command", argv: ["no-such-binary-xyz"] } })));
    const r = ci(dir, "run");
    assert.equal(r.code, 1);
    assert.equal(r.doc.discharged.length, 0);
  });

  it("enforces timeouts", async () => {
    const p = plan(policy(check("slow", { runner: { adapter: "command", argv: [process.execPath, "-e", "setTimeout(()=>{},60000)"] } })));
    const rec = await runner.runTask(p.tasks[0], { root: tmp, store: path.join(tmp, "s"), run: "r", attempt: 1, toolsDir: path.join(ROOT, "tools"), timeoutMs: 200 });
    assert.equal(rec.outcome, "timeout");
  });

  it("runs pytest shards and PowerShell commands", () => {
    const hasPwsh = !spawnSync("pwsh", ["-v"]).error;
    const obs = [{ id: "py", kind: "test", runner: { adapter: "pytest" }, shard_by: { files: "test_*.py" } }];
    if (hasPwsh) obs.push(check("ps", { runner: { adapter: "command", shell: "pwsh", command: "if ($env:CI_SHARD -ne 'all') { exit 3 }" } }));
    const dir = repo(policy(...obs), { "test_a.py": "def test_a():\n    assert True\n" });
    const r = ci(dir, "run");
    assert.equal(r.code, 0, r.err);
  });

  it("reads policy from the base commit", () => {
    const dir = repo(policy(check("a", { runner: { adapter: "command", command: "false" } })));
    const base = git(dir, "rev-parse", "HEAD");
    fs.writeFileSync(path.join(dir, ".ci/policy.json"), JSON.stringify(policy(check("a"))));
    assert.equal(ci(dir, "run", "--base", base).code, 1);
    assert.equal(ci(dir, "plan", "--base", "0".repeat(40)).code, 2);
  });

  it("reads approvers from the base commit in GitHub order", () => {
    const dir = repo(policy(check("a")), { ".github/CODEOWNERS": "* @owner\n", CODEOWNERS: "* @other\n" });
    const base = git(dir, "rev-parse", "HEAD");
    assert.deepEqual(codeOwnersFor(dir, "x.json"), ["owner"]);
    fs.writeFileSync(path.join(dir, ".github/CODEOWNERS"), "* @self\n");
    assert.deepEqual(codeOwnersFor(dir, "x.json", base), ["owner"]);
  });

  it("summarizes test-after-build failures and cancelled jobs", () => {
    const junitDir = path.join(tmp, "junit");
    fs.mkdirSync(path.join(junitDir, "junit-test"), { recursive: true });
    fs.writeFileSync(path.join(junitDir, "junit-test/junit.xml"), '<testsuite><testcase name="t"><failure message="m"/></testcase></testsuite>');
    const s = buildSummary({ needs: { "test-after-build": { result: "failure" }, lint: { result: "cancelled" } }, junitDir, logDir: "", env: {} });
    assert.equal(s.failed_jobs[0].test_id, "t");
    assert.equal(s.failed_jobs[1].actual, "cancelled");
    assert.equal(validateSummary({ ...s, schema_version: "1.9.0" }), true);
    assert.equal(validateSummary({ ...s, schema_version: "2.0.0" }), false);
  });
});

describe("fast-gate shadow evidence", () => {
  const ok = { result: "success" };
  const needs = { changes: { result: "success", outputs: { run_heavy: "true", docs_only: "false" } }, docs: ok, lint: ok, test: ok, build: ok, "test-after-build": { result: "skipped" } };
  const commands = { lint: "l", test: "t", build: "b" };
  const shadow = (n, more = {}) => shadowProof({ needs: n, commands, requireWork: false, workCounts: {}, commit: "c", run: "r", attempt: 1, now: NOW, ...more }).verdict;
  it("matches the gate on common shapes", () => {
    assert.equal(shadow(needs), "pass");
    assert.equal(shadow({ ...needs, lint: { result: "failure" } }), "fail");
    assert.equal(shadow({ ...needs, test: { result: "skipped" } }), "fail");
    assert.equal(shadow(needs, { requireWork: true }), "fail");
    assert.equal(shadow({ ...needs, test: { result: "success", outputs: { report_failures: "1" } } }), "fail");
    const s = { result: "skipped" };
    assert.equal(shadow({ changes: { result: "success", outputs: { run_heavy: "false", docs_only: "true" } }, docs: ok, lint: s, test: s, build: s }), "pass");
  });
  it("logs disagreement and rejects unknown modes", () => {
    const gate = (mode) => spawnSync(process.execPath, [path.join(ROOT, "actions/ci-gate/src/index.js")], { encoding: "utf8", env: { ...process.env, "INPUT_NEEDS-JSON": JSON.stringify({ ...needs, extra: { result: "failure" } }), "INPUT_LINT-COMMAND": "l", "INPUT_TEST-COMMAND": "t", "INPUT_BUILD-COMMAND": "b", INPUT_EVIDENCE: mode } });
    const r = gate("report");
    assert.equal(r.status, 1);
    assert.match(r.stdout, /DISAGREES/);
    assert.equal(gate("bogus").status, 1);
  });
});
