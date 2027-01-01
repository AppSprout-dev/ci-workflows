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

/**
 * @param {string} from
 * @param {string} to
 */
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

function preparedRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "select-"));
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

describe("test selection", () => {
  it("selects only the tests that import a changed package", () => {
    const { dir, config, base } = preparedRepo();
    fs.writeFileSync(path.join(dir, "pkg_a/__init__.py"), "def add(left, right):\n    return left + right\n");
    git(dir, ["add", "-A"]);
    git(dir, ["commit", "-q", "-m", "change a"]);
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
    assert.deepEqual(decision.selected, ["tests/test_a.py"]);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("runs the full suite when conftest.py changes", () => {
    const { dir, config, base } = preparedRepo();
    fs.writeFileSync(path.join(dir, "tests/conftest.py"), "# changed\n");
    git(dir, ["add", "-A"]);
    git(dir, ["commit", "-q", "-m", "conftest"]);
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
    assert.match(decision.reason, /conftest|full suite/);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("runs the full suite when pyproject.toml changes", () => {
    const { dir, config, base } = preparedRepo();
    fs.appendFileSync(path.join(dir, "pyproject.toml"), "\n# changed\n");
    git(dir, ["add", "-A"]);
    git(dir, ["commit", "-q", "-m", "config"]);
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

  it("runs the full suite when the map is stale", () => {
    const { dir, config, map, base } = preparedRepo();
    map.tests["tests/test_b.py"].sha256 = "0".repeat(64);
    const body = { ...map };
    delete body.map_sha256;
    const { sha256Canonical } = require("../lib/reuse");
    map.map_sha256 = sha256Canonical(body);
    writeMap(path.join(dir, ".ci/test-select-map.json"), map);
    fs.writeFileSync(path.join(dir, "pkg_a/__init__.py"), "def add(left, right):\n    return left + right\n");
    git(dir, ["add", "pkg_a/__init__.py"]);
    git(dir, ["commit", "-q", "-m", "change a"]);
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
    assert.match(decision.reason, /stale|hash/);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("runs the full suite when the map is missing", () => {
    const { dir, config, base } = preparedRepo();
    fs.writeFileSync(path.join(dir, "pkg_a/__init__.py"), "def add(left, right):\n    return left + right\n");
    git(dir, ["add", "-A"]);
    git(dir, ["commit", "-q", "-m", "change a"]);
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

  it("runs the full suite on push to the integration branch", () => {
    const { dir, config, base } = preparedRepo();
    const decision = selectTests({
      workdir: dir,
      config,
      map: readMap(path.join(dir, ".ci/test-select-map.json")),
      eventName: "push",
      ref: "refs/heads/main",
      integrationBranch: "main",
      baseSha: base,
    });
    assert.equal(decision.mode, "full");
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
