"use strict";

const { saveRecord, trustFor } = require("../lib/reuse-store");
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const {
  computeKey,
  eligibility,
  writeRecord,
  readRecord,
  shadowDecision,
  configChanged,
  fileSha256,
} = require("../lib/reuse");
const { computeReuseKey } = require("../lib/result-reuse");

/**
 * @param {string} dir
 * @param {string[]} args
 */
function git(dir, args) {
  const result = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
  if (result.status !== 0) {
    throw new Error(result.stderr || result.stdout);
  }
  return result.stdout.trim();
}

/**
 * @returns {string}
 */
function repo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "reuse-"));
  git(dir, ["init", "-q", "-b", "main"]);
  git(dir, ["config", "user.email", "ci@example.com"]);
  git(dir, ["config", "user.name", "ci"]);
  fs.writeFileSync(path.join(dir, "src.cs"), "class A {}\n");
  fs.writeFileSync(path.join(dir, "build.dll"), "dll-sha-aaaa\n");
  fs.mkdirSync(path.join(dir, ".ci"));
  fs.writeFileSync(
    path.join(dir, ".ci/reuse.json"),
    JSON.stringify({ jobs: { test: { inputs: ["src.cs"] } } }),
  );
  fs.mkdirSync(path.join(dir, ".github/workflows"), { recursive: true });
  fs.writeFileSync(path.join(dir, ".github/workflows/fast-gate.yml"), "name: fast-gate\n");
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "-m", "base"]);
  return dir;
}

describe("shadow reuse", () => {
  it("changes the key when a declared input changes", () => {
    const dir = repo();
    const first = computeKey({
      jobId: "test",
      command: "dotnet test",
      inputs: ["src.cs"],
      workdir: dir,
      reuseConfigPath: ".ci/reuse.json",
      workflowPath: ".github/workflows/fast-gate.yml",
      ciWorkflowsSha: "abc",
    });
    fs.writeFileSync(path.join(dir, "src.cs"), "class B {}\n");
    const second = computeKey({
      jobId: "test",
      command: "dotnet test",
      inputs: ["src.cs"],
      workdir: dir,
      reuseConfigPath: ".ci/reuse.json",
      workflowPath: ".github/workflows/fast-gate.yml",
      ciWorkflowsSha: "abc",
    });
    assert.notEqual(first.key, second.key);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("keeps the same key when only the embedded commit SHA in a DLL changes", () => {
    const dir = repo();
    const first = computeKey({
      jobId: "test",
      command: "dotnet test",
      inputs: ["src.cs"],
      workdir: dir,
      reuseConfigPath: ".ci/reuse.json",
      workflowPath: ".github/workflows/fast-gate.yml",
      ciWorkflowsSha: "abc",
    });
    const before = fileSha256(path.join(dir, "build.dll"));
    fs.writeFileSync(path.join(dir, "build.dll"), "dll-sha-bbbb\n");
    const after = fileSha256(path.join(dir, "build.dll"));
    const second = computeKey({
      jobId: "test",
      command: "dotnet test",
      inputs: ["src.cs"],
      workdir: dir,
      reuseConfigPath: ".ci/reuse.json",
      workflowPath: ".github/workflows/fast-gate.yml",
      ciWorkflowsSha: "abc",
    });
    assert.notEqual(before, after);
    assert.equal(first.key, second.key);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("ignores a corrupt record and never marks a job skipped", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "reuse-rec-"));
    fs.writeFileSync(path.join(dir, "abc.json"), "{not json");
    assert.equal(readRecord(dir, "abc"), null);
    const written = writeRecord(dir, {
      key: "good",
      result: "success",
      run_id: "99",
      run_attempt: 1,
      commit: "abc",
      event: "push",
      ref: "refs/heads/main",
      created: "2026-12-31T00:00:00Z",
      repository: "example/app",
    });
    const previousRepo = process.env.GITHUB_REPOSITORY;
    process.env.GITHUB_REPOSITORY = "example/app";
    const tampered = { ...written, run_id: "100" };
    fs.writeFileSync(path.join(dir, "good.json"), JSON.stringify(tampered));
    assert.equal(readRecord(dir, "good"), null);
    const decision = shadowDecision({
      eligible: true,
      reason: "eligible",
      record: { run_id: "99" },
      configChanged: false,
    });
    assert.equal(decision.prediction, "would-reuse");
    assert.equal(decision.skip, false);
    writeRecord(dir, {
      key: "good",
      result: "success",
      run_id: "99",
      run_attempt: 1,
      commit: "abc",
      event: "push",
      ref: "refs/heads/main",
      created: "2026-12-31T00:00:00Z",
      repository: "example/app",
    });
    process.env.GITHUB_REPOSITORY = "example/other";
    assert.equal(readRecord(dir, "good"), null);
    if (previousRepo === undefined) {
      delete process.env.GITHUB_REPOSITORY;
    } else {
      process.env.GITHUB_REPOSITORY = previousRepo;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("never treats perf, nightly, paid, GPU, or hardware jobs as eligible", () => {
    for (const job of ["perf", "nightly", "paid-gpu", "gpu", "hardware"]) {
      const result = eligibility(job, { kind: job, inputs: ["src.cs"] });
      assert.equal(result.eligible, false, job);
    }
    assert.equal(eligibility("test", { inputs: [] }).eligible, false);
    assert.equal(eligibility("test", { inputs: ["src.cs"] }).eligible, true);
  });

  it("predicts reuse when the base commit is present and declared inputs are unchanged", () => {
    const dir = repo();
    const base = spawnSync("git", ["rev-parse", "HEAD"], { cwd: dir, encoding: "utf8" }).stdout.trim();
    fs.writeFileSync(path.join(dir, "notes.txt"), "later\n");
    git(dir, ["add", "-A"]);
    git(dir, ["commit", "-q", "-m", "unrelated"]);
    const changed = configChanged(dir, base, [".ci/reuse.json", ".github/workflows/fast-gate.yml", "src.cs"]);
    assert.equal(changed, false);
    const decision = shadowDecision({
      eligible: true,
      reason: "eligible",
      record: { run_id: "42" },
      configChanged: changed,
    });
    assert.equal(decision.prediction, "would-reuse");
    assert.equal(decision.skip, false);

    const shallow = fs.mkdtempSync(path.join(os.tmpdir(), "reuse-shallow-"));
    git(shallow, ["clone", "-q", "--no-local", "--depth", "1", dir, "."]);
    assert.equal(configChanged(shallow, base, ["src.cs"]), true);
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(shallow, { recursive: true, force: true });
  });

  it("forces a full run when the reuse config changed", () => {
    const decision = shadowDecision({
      eligible: true,
      reason: "eligible",
      record: { run_id: "99" },
      configChanged: true,
    });
    assert.equal(decision.prediction, "would-run");
    assert.equal(decision.skip, false);
  });

  it("computes the same key as result-reuse for the same inputs", () => {
    const dir = repo();
    const records = fs.mkdtempSync(path.join(os.tmpdir(), "shadow-eq-"));
    const repository = "example/app";
    const key = computeReuseKey({
      jobId: "test",
      command: "dotnet test",
      inputs: ["src.cs"],
      workdir: dir,
      reuseConfigPath: ".ci/reuse.json",
      workflowPath: ".github/workflows/fast-gate.yml",
      ciWorkflowsSha: "abc",
      extra: {},
      repository,
    });
    saveRecord(
      { root: records, repository, trust: trustFor({ GITHUB_EVENT_NAME: "push", GITHUB_REF: "refs/heads/main" }) },
      { key: key.key, run_id: "42", run_attempt: 1, commit: "abc" },
      {},
    );
    const shadowOut = path.join(dir, "shadow.out");
    const reuseOut = path.join(dir, "reuse.out");
    fs.writeFileSync(shadowOut, "");
    fs.writeFileSync(reuseOut, "");
    const env = {
      ...process.env,
      GITHUB_REPOSITORY: repository,
      "INPUT_JOB-ID": "test",
      INPUT_COMMAND: "dotnet test",
      "INPUT_WORKING-DIRECTORY": dir,
      "INPUT_BASE-SHA": git(dir, ["rev-parse", "HEAD"]),
      "INPUT_CI-WORKFLOWS-SHA": "abc",
      "INPUT_RECORD-DIR": records,
      "INPUT_EXTRA-JSON": "{}",
    };
    const shadow = spawnSync(process.execPath, [path.resolve(__dirname, "..", "actions/shadow-reuse/src/index.js")], {
      cwd: dir,
      encoding: "utf8",
      env: { ...env, GITHUB_OUTPUT: shadowOut },
    });
    const reuse = spawnSync(process.execPath, [path.resolve(__dirname, "..", "actions/result-reuse/src/index.js")], {
      cwd: dir,
      encoding: "utf8",
      env: {
        ...env,
        GITHUB_OUTPUT: reuseOut,
        INPUT_MODE: "lookup",
        "INPUT_REUSE-MODE": "enforce",
      },
    });
    assert.equal(shadow.status, 0, shadow.stderr || shadow.stdout);
    assert.equal(reuse.status, 0, reuse.stderr || reuse.stdout);
    const shadowKey = ((fs.readFileSync(shadowOut, "utf8").match(/^key=(.*)$/m) || [])[1] || "").trim();
    const reuseKey = ((fs.readFileSync(reuseOut, "utf8").match(/^key=(.*)$/m) || [])[1] || "").trim();
    assert.equal(shadowKey, key.key);
    assert.equal(reuseKey, key.key);
    assert.match(fs.readFileSync(shadowOut, "utf8"), /prediction=would-reuse/);
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(records, { recursive: true, force: true });
  });
});
