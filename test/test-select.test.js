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

  it("runs the full suite when a conftest-imported helper changes", () => {
    const { dir, config, base } = preparedRepo();
    fs.mkdirSync(path.join(dir, "pkg_a"), { recursive: true });
    fs.writeFileSync(path.join(dir, "pkg_a/helper.py"), "VALUE = 1\n");
    fs.writeFileSync(
      path.join(dir, "tests/conftest.py"),
      "import pytest\nfrom pkg_a.helper import VALUE\n\n@pytest.fixture\ndef shared():\n    return VALUE\n",
    );
    fs.writeFileSync(
      path.join(dir, "tests/test_a.py"),
      "from pkg_a.helper import VALUE\n\ndef test_adds() -> None:\n    assert VALUE == 1\n",
    );
    fs.writeFileSync(
      path.join(dir, "tests/test_b.py"),
      "def test_subs(shared) -> None:\n    assert shared == 1\n",
    );
    git(dir, ["add", "-A"]);
    git(dir, ["commit", "-q", "-m", "conftest helper"]);
    const nextConfig = loadConfig(dir, ".ci/test-select.json");
    writeMap(path.join(dir, ".ci/test-select-map.json"), buildMap(dir, nextConfig, {}));
    const nextBase = spawnSync("git", ["rev-parse", "HEAD"], { cwd: dir, encoding: "utf8" }).stdout.trim();
    fs.writeFileSync(path.join(dir, "pkg_a/helper.py"), "VALUE = 2\n");
    git(dir, ["add", "-A"]);
    git(dir, ["commit", "-q", "-m", "change helper"]);
    const decision = selectTests({
      workdir: dir,
      config: nextConfig,
      map: readMap(path.join(dir, ".ci/test-select-map.json")),
      eventName: "pull_request",
      ref: "refs/pull/1/merge",
      integrationBranch: "main",
      baseSha: nextBase,
    });
    assert.equal(decision.mode, "full");
    assert.match(decision.reason, /conftest/);
    fs.rmSync(dir, { recursive: true, force: true });
    void config;
    void base;
  });

  it("runs the full suite when a docs path is mixed with a mapped change", () => {
    const { dir, config, base } = preparedRepo();
    fs.mkdirSync(path.join(dir, "docs"), { recursive: true });
    fs.writeFileSync(path.join(dir, "docs/fixture.json"), "{}\n");
    git(dir, ["add", "-A"]);
    git(dir, ["commit", "-q", "-m", "docs fixture"]);
    writeMap(path.join(dir, ".ci/test-select-map.json"), buildMap(dir, config, {}));
    const nextBase = spawnSync("git", ["rev-parse", "HEAD"], { cwd: dir, encoding: "utf8" }).stdout.trim();
    fs.writeFileSync(path.join(dir, "pkg_a/__init__.py"), "def add(left, right):\n    return left + right\n");
    fs.writeFileSync(path.join(dir, "docs/fixture.json"), "{\"changed\": true}\n");
    git(dir, ["add", "-A"]);
    git(dir, ["commit", "-q", "-m", "mixed docs"]);
    const decision = selectTests({
      workdir: dir,
      config,
      map: readMap(path.join(dir, ".ci/test-select-map.json")),
      eventName: "pull_request",
      ref: "refs/pull/1/merge",
      integrationBranch: "main",
      baseSha: nextBase,
    });
    assert.equal(decision.mode, "full");
    assert.match(decision.reason, /unmapped|docs\/fixture\.json/);
    fs.rmSync(dir, { recursive: true, force: true });
    void base;
  });

  it("runs the full suite when a markdown fixture is mixed with a mapped change", () => {
    const { dir, config } = preparedRepo();
    fs.mkdirSync(path.join(dir, "fixtures"), { recursive: true });
    fs.writeFileSync(path.join(dir, "fixtures/case.md"), "case\n");
    git(dir, ["add", "-A"]);
    git(dir, ["commit", "-q", "-m", "markdown fixture"]);
    writeMap(path.join(dir, ".ci/test-select-map.json"), buildMap(dir, config, {}));
    const nextBase = spawnSync("git", ["rev-parse", "HEAD"], { cwd: dir, encoding: "utf8" }).stdout.trim();
    fs.writeFileSync(path.join(dir, "pkg_b/__init__.py"), "def sub(left, right):\n    return left - right\n");
    fs.writeFileSync(path.join(dir, "fixtures/case.md"), "changed\n");
    git(dir, ["add", "-A"]);
    git(dir, ["commit", "-q", "-m", "mixed markdown"]);
    const decision = selectTests({
      workdir: dir,
      config,
      map: readMap(path.join(dir, ".ci/test-select-map.json")),
      eventName: "pull_request",
      ref: "refs/pull/1/merge",
      integrationBranch: "main",
      baseSha: nextBase,
    });
    assert.equal(decision.mode, "full");
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("runs the full suite when .gitignore is mixed with a mapped change", () => {
    const { dir, config } = preparedRepo();
    fs.writeFileSync(path.join(dir, ".gitignore"), "*.pyc\n");
    git(dir, ["add", "-A"]);
    git(dir, ["commit", "-q", "-m", "gitignore"]);
    writeMap(path.join(dir, ".ci/test-select-map.json"), buildMap(dir, config, {}));
    const nextBase = spawnSync("git", ["rev-parse", "HEAD"], { cwd: dir, encoding: "utf8" }).stdout.trim();
    fs.writeFileSync(path.join(dir, "pkg_a/__init__.py"), "def add(left, right):\n    return left + right\n");
    fs.writeFileSync(path.join(dir, ".gitignore"), "*.pyc\n.cache/\n");
    git(dir, ["add", "-A"]);
    git(dir, ["commit", "-q", "-m", "mixed gitignore"]);
    const decision = selectTests({
      workdir: dir,
      config,
      map: readMap(path.join(dir, ".ci/test-select-map.json")),
      eventName: "pull_request",
      ref: "refs/pull/1/merge",
      integrationBranch: "main",
      baseSha: nextBase,
    });
    assert.equal(decision.mode, "full");
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("runs the full suite when a module imported transitively by conftest changes", () => {
    const { dir } = preparedRepo();
    fs.writeFileSync(path.join(dir, "pkg_a/helper.py"), "VALUE = 1\n");
    fs.writeFileSync(path.join(dir, "pkg_a/mid.py"), "from pkg_a.helper import VALUE\n");
    fs.writeFileSync(
      path.join(dir, "tests/conftest.py"),
      "import pytest\nfrom pkg_a.mid import VALUE\n\n@pytest.fixture\ndef shared():\n    return VALUE\n",
    );
    git(dir, ["add", "-A"]);
    git(dir, ["commit", "-q", "-m", "transitive helper"]);
    const nextConfig = loadConfig(dir, ".ci/test-select.json");
    writeMap(path.join(dir, ".ci/test-select-map.json"), buildMap(dir, nextConfig, {}));
    const nextBase = spawnSync("git", ["rev-parse", "HEAD"], { cwd: dir, encoding: "utf8" }).stdout.trim();
    fs.writeFileSync(path.join(dir, "pkg_a/helper.py"), "VALUE = 2\n");
    git(dir, ["add", "-A"]);
    git(dir, ["commit", "-q", "-m", "change helper"]);
    const decision = selectTests({
      workdir: dir,
      config: nextConfig,
      map: readMap(path.join(dir, ".ci/test-select-map.json")),
      eventName: "pull_request",
      ref: "refs/pull/1/merge",
      integrationBranch: "main",
      baseSha: nextBase,
    });
    assert.equal(decision.mode, "full");
    assert.match(decision.reason, /conftest/);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("runs the full suite when a mapped file is deleted", () => {
    const { dir, config, base } = preparedRepo();
    fs.unlinkSync(path.join(dir, "pkg_b/__init__.py"));
    git(dir, ["add", "-A"]);
    git(dir, ["commit", "-q", "-m", "delete mapped"]);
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
