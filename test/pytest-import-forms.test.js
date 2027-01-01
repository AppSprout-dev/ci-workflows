"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { loadConfig, buildMap, writeMap, selectTests, readMap } = require("../lib/test-select");

const BASE = path.resolve(__dirname, "..", "fixtures", "pytest-project");
const FORMS = path.resolve(__dirname, "..", "fixtures", "pytest-import-forms");
const SCANNER = path.resolve(__dirname, "..", "lib", "pytest_imports.py");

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

/**
 * @param {string} fixture
 */
function prepared(fixture) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "import-forms-"));
  copyDir(fixture, dir);
  git(dir, ["init", "-q", "-b", "main"]);
  git(dir, ["config", "user.email", "ci@example.com"]);
  git(dir, ["config", "user.name", "ci"]);
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "-m", "base"]);
  const config = loadConfig(dir, ".ci/test-select.json");
  writeMap(path.join(dir, ".ci/test-select-map.json"), buildMap(dir, config, {}));
  return {
    dir,
    config,
    base: spawnSync("git", ["rev-parse", "HEAD"], { cwd: dir, encoding: "utf8" }).stdout.trim(),
  };
}

/**
 * @param {{ dir: string, config: ReturnType<typeof loadConfig>, base: string }} repo
 */
function decide(repo) {
  return selectTests({
    workdir: repo.dir,
    config: repo.config,
    map: readMap(path.join(repo.dir, ".ci/test-select-map.json")),
    eventName: "pull_request",
    ref: "refs/pull/1/merge",
    integrationBranch: "main",
    baseSha: repo.base,
  });
}

/**
 * @param {string} workdir
 * @param {string} rel
 */
function scan(workdir, rel) {
  const abs = path.resolve(workdir, rel);
  const result = spawnSync("python3", [SCANNER, abs], { cwd: workdir, encoding: "utf8" });
  if (result.status !== 0) {
    throw new Error(result.stderr || result.stdout);
  }
  const parsed = JSON.parse(result.stdout || "{}");
  return parsed[abs] || parsed[rel];
}

describe("pytest import forms", () => {
  it("maps import a.b as c from the fixture and selects the affected test", () => {
    const fixture = path.join(FORMS, "mapped-import-as");
    const row = scan(fixture, "tests/test_a.py");
    assert.equal(row.ok, true);
    assert.ok(row.imports.includes("pkg_a.sub"));
    const repo = prepared(fixture);
    fs.writeFileSync(path.join(repo.dir, "pkg_a/sub.py"), "VALUE = 2\n");
    git(repo.dir, ["add", "-A"]);
    git(repo.dir, ["commit", "-q", "-m", "change sub"]);
    const decision = decide(repo);
    assert.equal(decision.mode, "subset");
    assert.deepEqual(decision.selected, ["tests/test_a.py"]);
    fs.rmSync(repo.dir, { recursive: true, force: true });
  });

  it("maps from . import x from the fixture and selects the affected test", () => {
    const fixture = path.join(FORMS, "mapped-from-dot");
    const row = scan(fixture, "pkg_a/inner/mod.py");
    assert.equal(row.ok, true);
    assert.ok(row.imports.includes("pkg_a.inner.helper"));
    const repo = prepared(fixture);
    fs.writeFileSync(path.join(repo.dir, "pkg_a/inner/helper.py"), "VALUE = 2\n");
    git(repo.dir, ["add", "-A"]);
    git(repo.dir, ["commit", "-q", "-m", "change helper"]);
    const decision = decide(repo);
    assert.equal(decision.mode, "subset");
    assert.ok(decision.selected.includes("tests/test_a.py"));
    assert.equal(decision.selected.includes("tests/test_b.py"), false);
    fs.rmSync(repo.dir, { recursive: true, force: true });
  });

  it("maps from .. import x from the fixture and selects the affected test", () => {
    const fixture = path.join(FORMS, "mapped-from-dotdot");
    const row = scan(fixture, "pkg_a/inner/mod.py");
    assert.equal(row.ok, true);
    assert.ok(row.imports.includes("pkg_a.helper"));
    const repo = prepared(fixture);
    fs.writeFileSync(path.join(repo.dir, "pkg_a/helper.py"), "VALUE = 2\n");
    git(repo.dir, ["add", "-A"]);
    git(repo.dir, ["commit", "-q", "-m", "change helper"]);
    const decision = decide(repo);
    assert.equal(decision.mode, "subset");
    assert.ok(decision.selected.includes("tests/test_a.py"));
    assert.equal(decision.selected.includes("tests/test_b.py"), false);
    fs.rmSync(repo.dir, { recursive: true, force: true });
  });

  it("runs the full suite when a test uses from pkg import star", () => {
    const fixture = path.join(FORMS, "star-import");
    const row = scan(fixture, "tests/test_a.py");
    assert.equal(row.ok, false);
    const repo = prepared(BASE);
    fs.copyFileSync(path.join(fixture, "tests/test_a.py"), path.join(repo.dir, "tests/test_a.py"));
    fs.writeFileSync(path.join(repo.dir, "pkg_b/__init__.py"), "def mul(left, right):\n    return left * right + 0\n");
    git(repo.dir, ["add", "-A"]);
    git(repo.dir, ["commit", "-q", "-m", "star import"]);
    const decision = decide(repo);
    assert.equal(decision.mode, "full");
    fs.rmSync(repo.dir, { recursive: true, force: true });
  });

  it("runs the full suite when a test uses importlib.import_module", () => {
    const fixture = path.join(FORMS, "importlib");
    const row = scan(fixture, "tests/test_a.py");
    assert.equal(row.ok, false);
    const repo = prepared(BASE);
    fs.copyFileSync(path.join(fixture, "tests/test_a.py"), path.join(repo.dir, "tests/test_a.py"));
    git(repo.dir, ["add", "-A"]);
    git(repo.dir, ["commit", "-q", "-m", "dynamic import"]);
    const decision = decide(repo);
    assert.equal(decision.mode, "full");
    fs.rmSync(repo.dir, { recursive: true, force: true });
  });

  it("runs the full suite when a test uses __import__", () => {
    const fixture = path.join(FORMS, "dunder-import");
    const row = scan(fixture, "tests/test_a.py");
    assert.equal(row.ok, false);
    const repo = prepared(BASE);
    fs.copyFileSync(path.join(fixture, "tests/test_a.py"), path.join(repo.dir, "tests/test_a.py"));
    git(repo.dir, ["add", "-A"]);
    git(repo.dir, ["commit", "-q", "-m", "dunder import"]);
    const decision = decide(repo);
    assert.equal(decision.mode, "full");
    fs.rmSync(repo.dir, { recursive: true, force: true });
  });

  it("runs the full suite when conftest sets pytest_plugins", () => {
    const fixture = path.join(FORMS, "pytest-plugins");
    const row = scan(fixture, "tests/conftest.py");
    assert.equal(row.ok, false);
    const repo = prepared(fixture);
    fs.appendFileSync(path.join(repo.dir, "pkg_a/__init__.py"), "\n# changed\n");
    git(repo.dir, ["add", "-A"]);
    git(repo.dir, ["commit", "-q", "-m", "change a"]);
    const decision = decide(repo);
    assert.equal(decision.mode, "full");
    fs.rmSync(repo.dir, { recursive: true, force: true });
  });

  it("runs the full suite when a pytest plugin entry point is declared", () => {
    const fixture = path.join(FORMS, "plugin-entry-point");
    const repo = prepared(fixture);
    fs.appendFileSync(path.join(repo.dir, "pkg_a/__init__.py"), "\n# changed\n");
    git(repo.dir, ["add", "-A"]);
    git(repo.dir, ["commit", "-q", "-m", "change a"]);
    const decision = decide(repo);
    assert.equal(decision.mode, "full");
    fs.rmSync(repo.dir, { recursive: true, force: true });
  });

  it("catches a fixture-only failure when conftest star-imports a package whose __all__ lists a submodule", () => {
    const fixture = path.join(FORMS, "conftest-star-all");
    const row = scan(fixture, "tests/conftest.py");
    assert.equal(row.ok, false);
    const repo = prepared(fixture);
    fs.writeFileSync(path.join(repo.dir, "pkg_a/helper.py"), "VALUE = 2\n");
    git(repo.dir, ["add", "-A"]);
    git(repo.dir, ["commit", "-q", "-m", "break helper"]);
    const decision = decide(repo);
    assert.equal(decision.mode, "full");
    const pytest = spawnSync("python3", ["-m", "pytest", "-q"], {
      cwd: repo.dir,
      encoding: "utf8",
      env: { ...process.env, PYTHONPATH: repo.dir },
    });
    assert.notEqual(pytest.status, 0);
    fs.rmSync(repo.dir, { recursive: true, force: true });
  });
});
