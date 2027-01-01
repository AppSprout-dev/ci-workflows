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

  it("catches a fixture-only failure when a conftest helper changes", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fail-closed-conftest-"));
    copyDir(FIXTURE, dir);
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
    git(dir, ["init", "-q", "-b", "main"]);
    git(dir, ["config", "user.email", "ci@example.com"]);
    git(dir, ["config", "user.name", "ci"]);
    git(dir, ["add", "-A"]);
    git(dir, ["commit", "-q", "-m", "base"]);
    const config = loadConfig(dir, ".ci/test-select.json");
    writeMap(path.join(dir, ".ci/test-select-map.json"), buildMap(dir, config, {}));
    const base = spawnSync("git", ["rev-parse", "HEAD"], { cwd: dir, encoding: "utf8" }).stdout.trim();
    fs.writeFileSync(path.join(dir, "pkg_a/helper.py"), "VALUE = 2\n");
    git(dir, ["add", "-A"]);
    git(dir, ["commit", "-q", "-m", "break helper"]);
    const decision = selectTests({
      workdir: dir,
      config,
      map: readMap(path.join(dir, ".ci/test-select-map.json")),
      eventName: "pull_request",
      ref: "refs/pull/2/merge",
      integrationBranch: "main",
      baseSha: base,
    });
    assert.equal(decision.mode, "full");
    const pytest = spawnSync("python3", ["-m", "pytest", "-q"], {
      cwd: dir,
      encoding: "utf8",
      env: { ...process.env, PYTHONPATH: dir },
    });
    assert.notEqual(pytest.status, 0);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("catches a fixture-only failure when conftest imports a helper from its package", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fail-closed-from-pkg-"));
    copyDir(FIXTURE, dir);
    fs.writeFileSync(path.join(dir, "pkg_a/helper.py"), "VALUE = 1\n");
    fs.writeFileSync(
      path.join(dir, "tests/conftest.py"),
      "import pytest\nfrom pkg_a import helper\n\n@pytest.fixture\ndef shared():\n    return helper.VALUE\n",
    );
    fs.writeFileSync(
      path.join(dir, "tests/test_a.py"),
      "from pkg_a.helper import VALUE\n\ndef test_adds() -> None:\n    assert VALUE == 1\n",
    );
    fs.writeFileSync(
      path.join(dir, "tests/test_b.py"),
      "def test_subs(shared) -> None:\n    assert shared == 1\n",
    );
    git(dir, ["init", "-q", "-b", "main"]);
    git(dir, ["config", "user.email", "ci@example.com"]);
    git(dir, ["config", "user.name", "ci"]);
    git(dir, ["add", "-A"]);
    git(dir, ["commit", "-q", "-m", "base"]);
    const config = loadConfig(dir, ".ci/test-select.json");
    writeMap(path.join(dir, ".ci/test-select-map.json"), buildMap(dir, config, {}));
    const base = spawnSync("git", ["rev-parse", "HEAD"], { cwd: dir, encoding: "utf8" }).stdout.trim();
    fs.writeFileSync(path.join(dir, "pkg_a/helper.py"), "VALUE = 2\n");
    git(dir, ["add", "-A"]);
    git(dir, ["commit", "-q", "-m", "break helper"]);
    const decision = selectTests({
      workdir: dir,
      config,
      map: readMap(path.join(dir, ".ci/test-select-map.json")),
      eventName: "pull_request",
      ref: "refs/pull/2/merge",
      integrationBranch: "main",
      baseSha: base,
    });
    if (decision.mode === "subset") {
      assert.ok(decision.selected.includes("tests/test_b.py"));
    } else {
      assert.equal(decision.mode, "full");
    }
    const selected = decision.mode === "subset" ? decision.selected : [];
    const pytest = spawnSync("python3", ["-m", "pytest", "-q", ...selected], {
      cwd: dir,
      encoding: "utf8",
      env: { ...process.env, PYTHONPATH: dir },
    });
    assert.notEqual(pytest.status, 0);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("catches a failure hidden behind a mixed docs change", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fail-closed-docs-"));
    copyDir(FIXTURE, dir);
    fs.mkdirSync(path.join(dir, "docs"), { recursive: true });
    fs.writeFileSync(path.join(dir, "docs/fixture.json"), "{\"expect\": 4}\n");
    fs.writeFileSync(
      path.join(dir, "tests/test_b.py"),
      "import json\nfrom pathlib import Path\nfrom pkg_b import sub\n\ndef test_subs() -> None:\n    payload = json.loads(Path('docs/fixture.json').read_text())\n    assert sub(5, 1) == payload['expect']\n",
    );
    git(dir, ["init", "-q", "-b", "main"]);
    git(dir, ["config", "user.email", "ci@example.com"]);
    git(dir, ["config", "user.name", "ci"]);
    git(dir, ["add", "-A"]);
    git(dir, ["commit", "-q", "-m", "base"]);
    const config = loadConfig(dir, ".ci/test-select.json");
    writeMap(path.join(dir, ".ci/test-select-map.json"), buildMap(dir, config, {}));
    const base = spawnSync("git", ["rev-parse", "HEAD"], { cwd: dir, encoding: "utf8" }).stdout.trim();
    fs.writeFileSync(path.join(dir, "pkg_a/__init__.py"), "def add(left, right):\n    return left + right\n");
    fs.writeFileSync(path.join(dir, "docs/fixture.json"), "{\"expect\": 99}\n");
    git(dir, ["add", "-A"]);
    git(dir, ["commit", "-q", "-m", "mixed docs"]);
    const decision = selectTests({
      workdir: dir,
      config,
      map: readMap(path.join(dir, ".ci/test-select-map.json")),
      eventName: "pull_request",
      ref: "refs/pull/2/merge",
      integrationBranch: "main",
      baseSha: base,
    });
    assert.equal(decision.mode, "full");
    const pytest = spawnSync("python3", ["-m", "pytest", "-q"], {
      cwd: dir,
      encoding: "utf8",
      env: { ...process.env, PYTHONPATH: dir },
    });
    assert.notEqual(pytest.status, 0);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
