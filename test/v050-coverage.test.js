"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const g = require("../tools/coverage-gate");
const { planShards, shardMembers } = require("../lib/plants");
const { evaluate } = require("./workflow-replay");

const ROOT = path.resolve(__dirname, "..");
const SHA = "a".repeat(40);
const push = { GITHUB_EVENT_NAME: "push", GITHUB_REF: "refs/heads/main", GITHUB_SHA: SHA, GITHUB_REPOSITORY: "o/r", GITHUB_RUN_ID: "9" };
const pr = { ...push, GITHUB_EVENT_NAME: "pull_request", GITHUB_REF: "refs/pull/1/merge" };

function greenJobs(ctx) {
  const jobs = [];
  for (const [id, spec] of Object.entries(ctx.manifest.jobs)) {
    if (!spec.calls) {
      jobs.push({ name: id, conclusion: "success", steps: ctx.ci.jobs[id].steps.filter((s) => s.name).map((s) => ({ name: s.name, conclusion: "success" })) });
      continue;
    }
    for (const [child, conclusion] of Object.entries(spec.calls)) jobs.push({ name: `${id} / ${child}`, conclusion });
    if (spec.shards) {
      jobs.push({ name: `${id} / planted-failures`, conclusion: "skipped" });
      for (const s of planShards(ctx.plants, 3)) jobs.push({ name: `${id} / plant (${s})`, conclusion: "success" });
    }
  }
  return jobs;
}
const needs = (ctx, result, verified) => ({ verified, ...Object.fromEntries(Object.keys(ctx.manifest.jobs).map((id) => [id, { result }])) });
const run = (over = {}) => ({ id: 5, head_sha: SHA, event: "merge_group", status: "completed", conclusion: "success", path: ".github/workflows/ci.yml", head_branch: "gh-readonly-queue/main/pr-1-x", head_repository: { full_name: "o/r" }, created_at: new Date().toISOString(), updated_at: new Date().toISOString(), ...over });
const fakeApi = (jobs, runs = []) => async (route) => (route.includes("/runs?") ? { workflow_runs: runs } : { jobs });

describe("coverage manifest", () => {
  it("covers every pre-consolidation check", () => {
    const ctx = g.load();
    assert.deepEqual(g.checkManifest(ctx), []);
    assert.equal(Object.keys(ctx.manifest.baseline.checks).length, 33);
  });

  const breaks = {
    "a removed step": (c) => c.ci.jobs["self-tests"].steps.splice(5, 1),
    "an edited step": (c) => (c.ci.jobs["self-tests"].steps[5].run = "true"),
    "a conditional step": (c) => (c.ci.jobs["self-tests"].steps[5].if = "false"),
    "a step allowed to fail": (c) => (c.ci.jobs["self-tests"].steps[5]["continue-on-error"] = true),
    "a moved Windows check": (c) => (c.ci.jobs["windows-tests"]["runs-on"] = "ubuntu-latest"),
    "a job dropped from the gate": (c) => c.ci.jobs["ci-gate"].needs.pop(),
    "a disabled job": (c) => (c.ci.jobs.lint.if = "false"),
    "a removed trigger": (c) => delete c.ci.on.merge_group,
    "a removed baseline entry": (c) => delete c.manifest.baseline.checks["runner-env-linux"],
    "an unmapped entry": (c) => delete c.manifest.coverage["runner-env-linux"],
    "a changed scenario": (c) => (c.scenarios["history-self-test"]["shadow-reuse"] = false),
    "a weakened live call": (c) => delete c.ci.jobs["fast-gate-self-test"].with["static-check"],
    "a removed plant": (c) => c.plants.shift(),
    "a removed test file": (c) => (c.tests = c.tests.filter((f) => f !== "test/counts.test.js")),
  };
  for (const [what, mutate] of Object.entries(breaks)) {
    it(`rejects ${what}`, () => {
      const ctx = structuredClone(g.load());
      mutate(ctx);
      assert.ok(g.checkManifest(ctx).length > 0);
    });
  }

  it("requires each grouped suite to have run", () => {
    const { manifest, tests } = g.load();
    const one = '<testcase name="a" file="/w/test/work-count.test.js"/>';
    const two = '<testcase name="b" file="/w/test/counts.test.js"><system-out/></testcase>';
    assert.deepEqual(g.checkSuite(manifest, "work-count-linux", one + two, tests), []);
    assert.equal(g.checkSuite(manifest, "work-count-linux", one, tests).length, 1);
    assert.equal(g.checkSuite(manifest, "work-count-linux", one + two.replace("system-out", "skipped"), tests).length, 1);
    assert.equal(g.checkSuite(manifest, "work-count-linux", one + two.replace("system-out", "failure"), tests).length, 1);
  });
});

describe("coverage gate", () => {
  const ctx = g.load();
  const skipped = { result: "skipped", outputs: {} };

  it("passes only when every covered step succeeded", async () => {
    const jobs = greenJobs(ctx);
    assert.deepEqual((await g.gate(ctx, needs(ctx, "success", skipped), pr, fakeApi(jobs), 0)).errors, []);
    jobs[1].steps[3].conclusion = "skipped";
    assert.ok((await g.gate(ctx, needs(ctx, "success", skipped), pr, fakeApi(jobs), 0)).errors.length);
    const noShard = greenJobs(ctx).filter((j) => !j.name.includes("shard-2"));
    assert.ok(g.checkRun(ctx, noShard).length);
    const noAggregate = greenJobs(ctx).filter((j) => !(j.name.endsWith("/ planted-failures") && j.conclusion === "success"));
    assert.ok(g.checkRun(ctx, noAggregate).length);
  });

  it("fails when jobs were skipped without a verified run", async () => {
    assert.ok((await g.gate(ctx, needs(ctx, "skipped", skipped), pr, fakeApi([]), 0)).errors.length);
    assert.ok((await g.gate(ctx, needs(ctx, "success", { result: "failure" }), push, fakeApi(greenJobs(ctx)), 0)).errors.length);
  });

  it("reuses only a green merge queue run of the same commit", async () => {
    const jobs = [...greenJobs(ctx), { name: "ci-gate", conclusion: "success" }];
    const claim = { result: "success", outputs: { reuse: "true", "run-id": "5" } };
    assert.deepEqual(await g.gate(ctx, needs(ctx, "skipped", claim), push, fakeApi(jobs, [run()]), 0), { errors: [], reused: "5" });
    assert.ok((await g.gate(ctx, needs(ctx, "skipped", claim), pr, fakeApi(jobs, [run()]), 0)).errors.length);
    for (const bad of [{ conclusion: "failure" }, { head_sha: "b".repeat(40) }, { event: "pull_request" }, { head_branch: "main" }, { head_repository: { full_name: "x/r" } }, { updated_at: "2020-01-01T00:00:00Z" }, { path: ".github/workflows/other.yml" }]) {
      assert.equal(await g.findVerified(ctx, push, fakeApi(jobs, [run(bad)])), "", JSON.stringify(bad));
    }
    const newer = run({ id: 6, conclusion: "failure", created_at: new Date(Date.now() + 1000).toISOString() });
    assert.equal(await g.findVerified(ctx, push, fakeApi(jobs, [run(), newer])), "");
    assert.equal(await g.findVerified(ctx, push, fakeApi(greenJobs(ctx), [run()])), "");
  });
});

describe("plant shards", () => {
  it("assigns every plant to exactly one shard", () => {
    const ids = ["a", "b", "c", "d", "e"];
    assert.deepEqual(planShards(ids, 0), ids);
    assert.deepEqual(planShards(ids, 3).flatMap((s) => shardMembers(ids, s)).sort(), ids);
    assert.equal(planShards(["a"], 3).length, 1);
    assert.throws(() => planShards(ids, -1));
    assert.throws(() => shardMembers(ids, "shard-4-of-3"));
  });

  it("aggregates shard reports and fails on a missing plant", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "shards-"));
    const ids = g.load().plants;
    const write = (rel, doc) => {
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      fs.writeFileSync(path.join(dir, rel), JSON.stringify(doc));
    };
    write("control.json", { control: "green", result: "pass" });
    const agg = () => spawnSync(process.execPath, [path.join(ROOT, "tools/aggregate-planted-failures.js"), "--catalog", path.join(ROOT, "plants/catalog.json"), "--control", "control.json", "--plants", "p"], { cwd: dir }).status;
    const shards = planShards(ids, 3);
    const put = (s) => write(`p/${s}/planted-failures.json`, { plants: shardMembers(ids, s).map((id) => ({ id, expected: "red", observed: "red", result: "caught" })) });
    shards.slice(1).forEach(put);
    assert.equal(agg(), 1);
    put(shards[0]);
    assert.equal(agg(), 0);
    fs.rmSync(dir, { recursive: true });
  });
});

describe("workflow expressions", () => {
  it("follows GitHub semantics", () => {
    const ctx = { inputs: { a: "", b: "Off", c: true } };
    const ev = (e) => evaluate(e, ctx, { success: true });
    assert.equal(ev("inputs.a != '' && inputs.a || 'x'"), "x");
    assert.equal(ev("inputs.b == 'off'"), true);
    assert.equal(ev("inputs.c == true && !inputs.missing"), true);
    assert.equal(ev(`format('{{"m":"{0}"}}', inputs.b)`), '{"m":"Off"}');
    assert.throws(() => ev("nope()"));
  });
});
