"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { loadConfig, buildMap, writeMap, selectTests, readMap } = require("../lib/test-select");

const FIXTURE = path.resolve(__dirname, "..", "fixtures", "pytest-project");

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
    const src = path.join(from, entry.name);
    const dest = path.join(to, entry.name);
    if (entry.isDirectory()) {
      copyDir(src, dest);
    } else {
      fs.copyFileSync(src, dest);
    }
  }
}

describe("v0.4 fail-closed fixtures", () => {
  it("catches a real failing test in an affected file", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fail-closed-"));
    copyDir(FIXTURE, dir);
    git(dir, ["init", "-q", "-b", "main"]);
    git(dir, ["config", "user.email", "ci@example.com"]);
    git(dir, ["config", "user.name", "ci"]);
    git(dir, ["add", "-A"]);
    git(dir, ["commit", "-q", "-m", "base"]);
    const config = loadConfig(dir, ".ci/test-select.json");
    writeMap(path.join(dir, ".ci/test-select-map.json"), buildMap(dir, config, {}));
    const base = spawnSync("git", ["rev-parse", "HEAD"], { cwd: dir, encoding: "utf8" }).stdout.trim();
    fs.writeFileSync(path.join(dir, "pkg_a/__init__.py"), "def add(left, right):\n    return left + right + 1\n");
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
    assert.deepEqual(decision.selected, ["tests/test_a.py"]);
    const pytest = spawnSync("python3", ["-m", "pytest", "-q", ...decision.selected], {
      cwd: dir,
      encoding: "utf8",
      env: { ...process.env, PYTHONPATH: dir },
    });
    assert.notEqual(pytest.status, 0);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
