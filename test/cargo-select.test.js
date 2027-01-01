"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { loadConfig, buildMap, writeMap, selectTests, readMap } = require("../lib/test-select");
const { applyCargoSelection } = require("../lib/cargo-select");
const { cargoReuseInputsComplete } = require("../lib/result-reuse");

const FIXTURE = path.resolve(__dirname, "..", "fixtures", "cargo-workspace");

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

/**
 * @param {string} from
 * @param {string} to
 */
function copyDir(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    if (entry.name === "target") {
      continue;
    }
    const src = path.join(from, entry.name);
    const dest = path.join(to, entry.name);
    if (entry.isDirectory()) {
      copyDir(src, dest);
    } else {
      fs.copyFileSync(src, dest);
    }
  }
}

function preparedRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cargo-select-"));
  copyDir(FIXTURE, dir);
  git(dir, ["init", "-q", "-b", "main"]);
  git(dir, ["config", "user.email", "ci@example.com"]);
  git(dir, ["config", "user.name", "ci"]);
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "-m", "base"]);
  const config = loadConfig(dir, ".ci/test-select.json");
  const map = buildMap(dir, config, { sourceRun: "1", commit: "base" });
  writeMap(path.join(dir, ".ci/test-select-map.json"), map);
  return { dir, config, map, base: spawnSync("git", ["rev-parse", "HEAD"], { cwd: dir, encoding: "utf8" }).stdout.trim() };
}

describe("cargo test selection", () => {
  it("selects the changed crate and its reverse dependents", () => {
    const { dir, config, base } = preparedRepo();
    fs.writeFileSync(
      path.join(dir, "crates/alpha/src/lib.rs"),
      "pub fn add(left: i32, right: i32) -> i32 {\n    left + right\n}\n\n#[cfg(test)]\nmod tests {\n    use super::add;\n    #[test]\n    fn adds() { assert_eq!(add(1, 2), 3); }\n}\n",
    );
    git(dir, ["add", "-A"]);
    git(dir, ["commit", "-q", "-m", "change alpha"]);
    const decision = selectTests({
      workdir: dir,
      config,
      map: readMap(path.join(dir, ".ci/test-select-map.json")),
      eventName: "pull_request",
      ref: "refs/pull/1/merge",
      integrationBranch: "main",
      baseSha: base,
    });
    assert.equal(decision.mode, "subset");
    assert.deepEqual(decision.selected, ["alpha", "beta"]);
    assert.equal(decision.args, "-p alpha -p beta");
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("selects only an independent crate", () => {
    const { dir, config, base } = preparedRepo();
    fs.appendFileSync(path.join(dir, "crates/gamma/src/lib.rs"), "\n// changed\n");
    git(dir, ["add", "-A"]);
    git(dir, ["commit", "-q", "-m", "change gamma"]);
    const decision = selectTests({
      workdir: dir,
      config,
      map: readMap(path.join(dir, ".ci/test-select-map.json")),
      eventName: "pull_request",
      ref: "refs/pull/1/merge",
      integrationBranch: "main",
      baseSha: base,
    });
    assert.equal(decision.mode, "subset");
    assert.deepEqual(decision.selected, ["gamma"]);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("runs the full suite when Cargo.lock changes", () => {
    const { dir, config, base } = preparedRepo();
    fs.appendFileSync(path.join(dir, "Cargo.lock"), "\n# changed\n");
    git(dir, ["add", "-A"]);
    git(dir, ["commit", "-q", "-m", "lock"]);
    const decision = selectTests({
      workdir: dir,
      config,
      map: readMap(path.join(dir, ".ci/test-select-map.json")),
      eventName: "pull_request",
      ref: "refs/pull/1/merge",
      integrationBranch: "main",
      baseSha: base,
    });
    assert.equal(decision.mode, "full");
    assert.match(decision.reason, /Cargo.lock|full suite/);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("runs the full suite when workspace config changes", () => {
    const { dir, config, base } = preparedRepo();
    fs.appendFileSync(path.join(dir, "Cargo.toml"), "\n# changed\n");
    git(dir, ["add", "-A"]);
    git(dir, ["commit", "-q", "-m", "workspace"]);
    const decision = selectTests({
      workdir: dir,
      config,
      map: readMap(path.join(dir, ".ci/test-select-map.json")),
      eventName: "pull_request",
      ref: "refs/pull/1/merge",
      integrationBranch: "main",
      baseSha: base,
    });
    assert.equal(decision.mode, "full");
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("runs the full suite when a documentation path is mixed with a crate change", () => {
    const { dir, config, base } = preparedRepo();
    fs.appendFileSync(path.join(dir, "crates/gamma/src/lib.rs"), "\n// changed\n");
    fs.appendFileSync(path.join(dir, "README.md"), "\nmixed docs\n");
    git(dir, ["add", "-A"]);
    git(dir, ["commit", "-q", "-m", "mixed docs"]);
    const decision = selectTests({
      workdir: dir,
      config,
      map: readMap(path.join(dir, ".ci/test-select-map.json")),
      eventName: "pull_request",
      ref: "refs/pull/1/merge",
      integrationBranch: "main",
      baseSha: base,
    });
    assert.equal(decision.mode, "full");
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("runs the full suite when a mapped crate file is deleted", () => {
    const { dir, config, base } = preparedRepo();
    fs.unlinkSync(path.join(dir, "crates/gamma/src/lib.rs"));
    git(dir, ["add", "-A"]);
    git(dir, ["commit", "-q", "-m", "delete gamma"]);
    const decision = selectTests({
      workdir: dir,
      config,
      map: readMap(path.join(dir, ".ci/test-select-map.json")),
      eventName: "pull_request",
      ref: "refs/pull/1/merge",
      integrationBranch: "main",
      baseSha: base,
    });
    assert.equal(decision.mode, "full");
    assert.match(decision.reason, /removed|missing/);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("runs the full suite when the map is missing", () => {
    const { dir, config, base } = preparedRepo();
    fs.appendFileSync(path.join(dir, "crates/gamma/src/lib.rs"), "\n// changed\n");
    git(dir, ["add", "-A"]);
    git(dir, ["commit", "-q", "-m", "change gamma"]);
    const decision = selectTests({
      workdir: dir,
      config,
      map: null,
      eventName: "pull_request",
      ref: "refs/pull/1/merge",
      integrationBranch: "main",
      baseSha: base,
    });
    assert.equal(decision.mode, "full");
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("rewrites cargo --workspace into selected packages", () => {
    assert.equal(applyCargoSelection("cargo test --workspace --all-targets", "-p alpha -p beta"), "cargo test --all-targets -p alpha -p beta");
  });

  it("refuses cargo reuse when Cargo.lock is not a declared input", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cargo-reuse-"));
    copyDir(FIXTURE, dir);
    const missing = cargoReuseInputsComplete(dir, ["Cargo.toml"]);
    assert.equal(missing.ok, false);
    const complete = cargoReuseInputsComplete(dir, ["Cargo.toml", "Cargo.lock"]);
    assert.equal(complete.ok, true);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
