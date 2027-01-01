"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { loadConfig, buildMap, writeMap, selectTests, readMap } = require("../lib/test-select");
const { reuseDecision } = require("../lib/result-reuse");
const { parseMaxWorkers } = require("../lib/validate");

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

describe("v0.4.1 fail-closed fixtures", () => {
  it("catches a real failing test in an affected crate", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cargo-fail-"));
    copyDir(FIXTURE, dir);
    git(dir, ["init", "-q", "-b", "main"]);
    git(dir, ["config", "user.email", "ci@example.com"]);
    git(dir, ["config", "user.name", "ci"]);
    git(dir, ["add", "-A"]);
    git(dir, ["commit", "-q", "-m", "base"]);
    const config = loadConfig(dir, ".ci/test-select.json");
    writeMap(path.join(dir, ".ci/test-select-map.json"), buildMap(dir, config, {}));
    const base = spawnSync("git", ["rev-parse", "HEAD"], { cwd: dir, encoding: "utf8" }).stdout.trim();
    fs.writeFileSync(
      path.join(dir, "crates/alpha/src/lib.rs"),
      "pub fn add(left: i32, right: i32) -> i32 {\n    left + right + 1\n}\n\n#[cfg(test)]\nmod tests {\n    use super::add;\n    #[test]\n    fn adds() { assert_eq!(add(1, 2), 3); }\n}\n",
    );
    git(dir, ["add", "-A"]);
    git(dir, ["commit", "-q", "-m", "break add"]);
    const decision = selectTests({
      workdir: dir,
      config,
      map: readMap(path.join(dir, ".ci/test-select-map.json")),
      eventName: "pull_request",
      ref: "refs/pull/2/merge",
      integrationBranch: "main",
      baseSha: base,
    });
    assert.equal(decision.mode, "subset");
    assert.deepEqual(decision.selected, ["alpha", "beta"]);
    const cargo = spawnSync("cargo", ["test", "--workspace", "-p", "alpha", "-p", "beta"], {
      cwd: dir,
      encoding: "utf8",
    });
    assert.notEqual(cargo.status, 0);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("runs the job when a cargo reuse record is tampered", () => {
    const decision = reuseDecision({
      eligible: true,
      reason: "eligible",
      record: { run_id: "1" },
      fork: false,
      tampered: true,
    });
    assert.equal(decision.skip, false);
  });

  it("rejects an unknown max-workers value", () => {
    assert.equal(parseMaxWorkers(""), "");
    assert.equal(parseMaxWorkers("2"), "2");
    assert.throws(() => parseMaxWorkers("auto"), /max-workers/);
  });
});
