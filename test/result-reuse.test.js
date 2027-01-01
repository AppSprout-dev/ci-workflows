"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { computeReuseKey, reuseDecision, saveSuccess, inspectRecord, restoreSuccess } = require("../lib/result-reuse");

/**
 * @param {string} dir
 * @param {string[]} args
 */
function git(dir, args) {
  const result = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
  if (result.status !== 0) {
    throw new Error(result.stderr || result.stdout);
  }
}

function repo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "reuse-real-"));
  git(dir, ["init", "-q", "-b", "main"]);
  git(dir, ["config", "user.email", "ci@example.com"]);
  git(dir, ["config", "user.name", "ci"]);
  fs.writeFileSync(path.join(dir, "app.py"), "x = 1\n");
  fs.mkdirSync(path.join(dir, ".ci"));
  fs.writeFileSync(path.join(dir, ".ci/reuse.json"), JSON.stringify({ jobs: { test: { inputs: ["app.py"] } } }));
  fs.mkdirSync(path.join(dir, ".github/workflows"), { recursive: true });
  fs.writeFileSync(path.join(dir, ".github/workflows/fast-gate.yml"), "name: fast-gate\n");
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "-m", "base"]);
  return dir;
}

describe("result reuse", () => {
  it("skips only when the key matches a passing record", () => {
    const dir = repo();
    const records = fs.mkdtempSync(path.join(os.tmpdir(), "reuse-store-"));
    const key = computeReuseKey({
      jobId: "test",
      command: "pytest",
      inputs: ["app.py"],
      workdir: dir,
      reuseConfigPath: ".ci/reuse.json",
      workflowPath: ".github/workflows/fast-gate.yml",
      ciWorkflowsSha: "abc",
      repository: "example/app",
    });
    const junit = path.join(dir, "junit.xml");
    fs.writeFileSync(junit, "<testsuite tests=\"1\"><testcase name=\"ok\"/></testsuite>\n");
    saveSuccess(
      records,
      {
        key: key.key,
        result: "success",
        run_id: "77",
        run_attempt: 1,
        commit: "abc",
        event: "push",
        ref: "refs/heads/main",
        created: "2026-12-31T00:00:00Z",
        repository: "example/app",
      },
      { junitPath: junit },
    );
    const previousRepo = process.env.GITHUB_REPOSITORY;
    process.env.GITHUB_REPOSITORY = "example/app";
    const inspected = inspectRecord(records, key.key);
    const decision = reuseDecision({
      eligible: true,
      reason: "eligible",
      record: inspected.record,
      fork: false,
      tampered: inspected.tampered,
    });
    assert.equal(decision.skip, true);
    assert.equal(decision.reused_from_run, "77");
    const restored = path.join(dir, "restored.xml");
    assert.equal(restoreSuccess(records, key.key, { junitPath: restored }).ok, true);
    if (previousRepo === undefined) {
      delete process.env.GITHUB_REPOSITORY;
    } else {
      process.env.GITHUB_REPOSITORY = previousRepo;
    }
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(records, { recursive: true, force: true });
  });

  it("runs when the reuse record is tampered", () => {
    const dir = repo();
    const records = fs.mkdtempSync(path.join(os.tmpdir(), "reuse-tamper-"));
    const key = computeReuseKey({
      jobId: "test",
      command: "pytest",
      inputs: ["app.py"],
      workdir: dir,
      reuseConfigPath: ".ci/reuse.json",
      workflowPath: ".github/workflows/fast-gate.yml",
      ciWorkflowsSha: "abc",
      repository: "example/app",
    });
    saveSuccess(
      records,
      {
        key: key.key,
        result: "success",
        run_id: "77",
        run_attempt: 1,
        commit: "abc",
        event: "push",
        ref: "refs/heads/main",
        created: "2026-12-31T00:00:00Z",
        repository: "example/app",
      },
      {},
    );
    const previousRepo = process.env.GITHUB_REPOSITORY;
    process.env.GITHUB_REPOSITORY = "example/app";
    const file = path.join(records, `${key.key}.json`);
    const tampered = JSON.parse(fs.readFileSync(file, "utf8"));
    tampered.run_id = "88";
    fs.writeFileSync(file, JSON.stringify(tampered));
    const inspected = inspectRecord(records, key.key);
    assert.equal(inspected.tampered, true);
    const decision = reuseDecision({
      eligible: true,
      reason: "eligible",
      record: inspected.record,
      fork: false,
      tampered: inspected.tampered,
    });
    assert.equal(decision.skip, false);
    if (previousRepo === undefined) {
      delete process.env.GITHUB_REPOSITORY;
    } else {
      process.env.GITHUB_REPOSITORY = previousRepo;
    }
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(records, { recursive: true, force: true });
  });

  it("rejects a stored record whose repository field does not match", () => {
    const dir = repo();
    const records = fs.mkdtempSync(path.join(os.tmpdir(), "reuse-repo-"));
    const key = computeReuseKey({
      jobId: "test",
      command: "pytest",
      inputs: ["app.py"],
      workdir: dir,
      reuseConfigPath: ".ci/reuse.json",
      workflowPath: ".github/workflows/fast-gate.yml",
      ciWorkflowsSha: "abc",
      repository: "example/app",
    });
    saveSuccess(
      records,
      {
        key: key.key,
        result: "success",
        run_id: "77",
        run_attempt: 1,
        commit: "abc",
        event: "push",
        ref: "refs/heads/main",
        created: "2026-12-31T00:00:00Z",
        repository: "example/other",
      },
      {},
    );
    const previousRepo = process.env.GITHUB_REPOSITORY;
    process.env.GITHUB_REPOSITORY = "example/app";
    const inspected = inspectRecord(records, key.key);
    assert.equal(inspected.record, null);
    const decision = reuseDecision({
      eligible: true,
      reason: "eligible",
      record: inspected.record,
      fork: false,
      tampered: inspected.tampered,
    });
    assert.equal(decision.skip, false);
    if (previousRepo === undefined) {
      delete process.env.GITHUB_REPOSITORY;
    } else {
      process.env.GITHUB_REPOSITORY = previousRepo;
    }
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(records, { recursive: true, force: true });
  });

  it("rejects a stored record whose repository field is missing", () => {
    const dir = repo();
    const records = fs.mkdtempSync(path.join(os.tmpdir(), "reuse-repo-missing-"));
    const key = computeReuseKey({
      jobId: "test",
      command: "pytest",
      inputs: ["app.py"],
      workdir: dir,
      reuseConfigPath: ".ci/reuse.json",
      workflowPath: ".github/workflows/fast-gate.yml",
      ciWorkflowsSha: "abc",
      repository: "example/app",
    });
    saveSuccess(
      records,
      {
        key: key.key,
        result: "success",
        run_id: "77",
        run_attempt: 1,
        commit: "abc",
        event: "push",
        ref: "refs/heads/main",
        created: "2026-12-31T00:00:00Z",
      },
      {},
    );
    const previousRepo = process.env.GITHUB_REPOSITORY;
    process.env.GITHUB_REPOSITORY = "example/app";
    const inspected = inspectRecord(records, key.key);
    assert.equal(inspected.record, null);
    const decision = reuseDecision({
      eligible: true,
      reason: "eligible",
      record: inspected.record,
      fork: false,
      tampered: inspected.tampered,
    });
    assert.equal(decision.skip, false);
    if (previousRepo === undefined) {
      delete process.env.GITHUB_REPOSITORY;
    } else {
      process.env.GITHUB_REPOSITORY = previousRepo;
    }
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(records, { recursive: true, force: true });
  });

  it("never reuses a fork pull request result", () => {
    const decision = reuseDecision({
      eligible: true,
      reason: "eligible",
      record: { run_id: "1" },
      fork: true,
      tampered: false,
    });
    assert.equal(decision.skip, false);
  });

  it("changes the key when the repository identity changes", () => {
    const dir = repo();
    const first = computeReuseKey({
      jobId: "test",
      command: "pytest",
      inputs: ["app.py"],
      workdir: dir,
      reuseConfigPath: ".ci/reuse.json",
      workflowPath: ".github/workflows/fast-gate.yml",
      ciWorkflowsSha: "abc",
      repository: "example/app",
    });
    const second = computeReuseKey({
      jobId: "test",
      command: "pytest",
      inputs: ["app.py"],
      workdir: dir,
      reuseConfigPath: ".ci/reuse.json",
      workflowPath: ".github/workflows/fast-gate.yml",
      ciWorkflowsSha: "abc",
      repository: "example/other",
    });
    assert.notEqual(first.key, second.key);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("auto-includes cargo rustflags, target, tool versions, and member manifests in the reuse key", () => {
    const fixture = path.resolve(__dirname, "..", "fixtures", "cargo-workspace");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "reuse-cargo-"));
    fs.cpSync(fixture, dir, { recursive: true });
    git(dir, ["init", "-q", "-b", "main"]);
    git(dir, ["config", "user.email", "ci@example.com"]);
    git(dir, ["config", "user.name", "ci"]);
    fs.mkdirSync(path.join(dir, ".github/workflows"), { recursive: true });
    fs.writeFileSync(path.join(dir, ".github/workflows/fast-gate.yml"), "name: fast-gate\n");
    git(dir, ["add", "-A"]);
    git(dir, ["commit", "-q", "-m", "base"]);
    const baseInput = {
      jobId: "test",
      command: "cargo test --workspace",
      inputs: ["Cargo.toml", "Cargo.lock"],
      workdir: dir,
      reuseConfigPath: ".ci/reuse.json",
      workflowPath: ".github/workflows/fast-gate.yml",
      ciWorkflowsSha: "abc",
      repository: "example/app",
    };
    const first = computeReuseKey({
      ...baseInput,
      env: { ...process.env, RUSTFLAGS: "", CARGO_ENCODED_RUSTFLAGS: "", CARGO_BUILD_TARGET: "" },
    });
    assert.equal(Boolean(first.payload.toolchains.cargo), true);
    assert.equal(Boolean(first.payload.toolchains.rustc), true);
    assert.equal(Object.prototype.hasOwnProperty.call(first.payload.inputs, "crates/alpha/Cargo.toml"), true);
    assert.equal(Object.prototype.hasOwnProperty.call(first.payload.env, "RUSTFLAGS"), true);
    assert.equal(Object.prototype.hasOwnProperty.call(first.payload.env, "CARGO_ENCODED_RUSTFLAGS"), true);
    assert.equal(Object.prototype.hasOwnProperty.call(first.payload.env, "CARGO_BUILD_TARGET"), true);
    const flagged = computeReuseKey({
      ...baseInput,
      env: { ...process.env, RUSTFLAGS: "-C debuginfo=0", CARGO_ENCODED_RUSTFLAGS: "", CARGO_BUILD_TARGET: "" },
    });
    assert.notEqual(first.key, flagged.key);
    fs.writeFileSync(path.join(dir, "crates/alpha/Cargo.toml"), `${fs.readFileSync(path.join(dir, "crates/alpha/Cargo.toml"), "utf8")}\n# changed\n`);
    git(dir, ["add", "-A"]);
    git(dir, ["commit", "-q", "-m", "member manifest"]);
    const member = computeReuseKey({
      ...baseInput,
      env: { ...process.env, RUSTFLAGS: "", CARGO_ENCODED_RUSTFLAGS: "", CARGO_BUILD_TARGET: "" },
    });
    assert.notEqual(first.key, member.key);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("refuses to compute a key without a repository identity", () => {
    const dir = repo();
    assert.throws(
      () =>
        computeReuseKey({
          jobId: "test",
          command: "pytest",
          inputs: ["app.py"],
          workdir: dir,
          reuseConfigPath: ".ci/reuse.json",
          workflowPath: ".github/workflows/fast-gate.yml",
          ciWorkflowsSha: "abc",
          env: {},
        }),
      /repository identity is missing/,
    );
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
