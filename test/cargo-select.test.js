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

  it("puts cargo -p flags before --", () => {
    assert.equal(
      applyCargoSelection("cargo test --workspace -- --nocapture", "-p alpha -p beta"),
      "cargo test -p alpha -p beta -- --nocapture",
    );
    const bin = fs.mkdtempSync(path.join(os.tmpdir(), "fake-cargo-"));
    fs.writeFileSync(
      path.join(bin, "cargo"),
      "#!/usr/bin/env bash\nprintf '%s\\n' \"$*\"\n",
    );
    fs.chmodSync(path.join(bin, "cargo"), 0o755);
    const ran = spawnSync("bash", [path.resolve(__dirname, "..", "tools/run-selected-tests.sh")], {
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        TEST_COMMAND: `${bin}/cargo test --workspace -- --nocapture`,
        TEST_SELECT_MODE: "subset",
        TEST_SELECT_ARGS: "-p alpha -p beta",
      },
    });
    assert.equal(ran.status, 0, ran.stderr || ran.stdout);
    assert.match(ran.stdout, /(?:^|\n)test -p alpha -p beta -- --nocapture(?:\n|$)/);
    fs.rmSync(bin, { recursive: true, force: true });
  });

  it("does not treat a quoted -- as the cargo argument separator", () => {
    assert.equal(
      applyCargoSelection('cargo test --workspace --features "foo -- bar" -- --nocapture', "-p alpha"),
      'cargo test --features "foo -- bar" -p alpha -- --nocapture',
    );
    const bin = fs.mkdtempSync(path.join(os.tmpdir(), "fake-cargo-quoted-"));
    fs.writeFileSync(
      path.join(bin, "cargo"),
      "#!/usr/bin/env bash\nprintf '%s\\n' \"$*\"\n",
    );
    fs.chmodSync(path.join(bin, "cargo"), 0o755);
    const ran = spawnSync("bash", [path.resolve(__dirname, "..", "tools/run-selected-tests.sh")], {
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        TEST_COMMAND: `${bin}/cargo test --workspace --features "foo -- bar" -- --nocapture`,
        TEST_SELECT_MODE: "subset",
        TEST_SELECT_ARGS: "-p alpha",
      },
    });
    assert.equal(ran.status, 0, ran.stderr || ran.stdout);
    assert.match(ran.stdout, /(?:^|\n)test --features foo -- bar -p alpha -- --nocapture(?:\n|$)/);
    fs.rmSync(bin, { recursive: true, force: true });
  });

  it("preserves double-quoted caller args so $FILTER still expands", () => {
    assert.equal(
      applyCargoSelection('cargo test --workspace -- --exact "$FILTER"', "-p alpha"),
      'cargo test -p alpha -- --exact "$FILTER"',
    );
    assert.equal(
      applyCargoSelection("cargo test --workspace -- --exact '$FILTER'", "-p alpha"),
      "cargo test -p alpha -- --exact '$FILTER'",
    );
    const bin = fs.mkdtempSync(path.join(os.tmpdir(), "fake-cargo-filter-"));
    fs.writeFileSync(
      path.join(bin, "cargo"),
      "#!/usr/bin/env bash\nprintf '%s\\n' \"$*\"\n",
    );
    fs.chmodSync(path.join(bin, "cargo"), 0o755);
    const expanded = spawnSync("bash", [path.resolve(__dirname, "..", "tools/run-selected-tests.sh")], {
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        FILTER: "adds",
        TEST_COMMAND: `${bin}/cargo test --workspace -- --exact "$FILTER"`,
        TEST_SELECT_MODE: "subset",
        TEST_SELECT_ARGS: "-p alpha",
      },
    });
    assert.equal(expanded.status, 0, expanded.stderr || expanded.stdout);
    assert.match(expanded.stdout, /(?:^|\n)test -p alpha -- --exact adds(?:\n|$)/);
    const literal = spawnSync("bash", [path.resolve(__dirname, "..", "tools/run-selected-tests.sh")], {
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        FILTER: "adds",
        TEST_COMMAND: `${bin}/cargo test --workspace -- --exact '$FILTER'`,
        TEST_SELECT_MODE: "subset",
        TEST_SELECT_ARGS: "-p alpha",
      },
    });
    assert.equal(literal.status, 0, literal.stderr || literal.stdout);
    assert.match(literal.stdout, /(?:^|\n)test -p alpha -- --exact \$FILTER(?:\n|$)/);
    fs.rmSync(bin, { recursive: true, force: true });
  });

  it("runs the full suite when an unmapped root-workspace file changes", () => {
    const fixture = path.resolve(__dirname, "..", "fixtures", "cargo-root-workspace");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cargo-root-"));
    copyDir(fixture, dir);
    git(dir, ["init", "-q", "-b", "main"]);
    git(dir, ["config", "user.email", "ci@example.com"]);
    git(dir, ["config", "user.name", "ci"]);
    git(dir, ["add", "-A"]);
    git(dir, ["commit", "-q", "-m", "base"]);
    const config = loadConfig(dir, ".ci/test-select.json");
    writeMap(path.join(dir, config.map_path), buildMap(dir, config, { sourceRun: "1", commit: "base" }));
    const base = spawnSync("git", ["rev-parse", "HEAD"], { cwd: dir, encoding: "utf8" }).stdout.trim();
    fs.writeFileSync(path.join(dir, "data/schema.sql"), "select 2;\n");
    fs.writeFileSync(
      path.join(dir, "crates/gamma/src/lib.rs"),
      "pub fn ping() -> &'static str {\n    \"broken\"\n}\n\n#[cfg(test)]\nmod tests {\n    use super::ping;\n    #[test]\n    fn pings() { assert_eq!(ping(), \"gamma\"); }\n}\n",
    );
    git(dir, ["add", "-A"]);
    git(dir, ["commit", "-q", "-m", "change schema and gamma"]);
    const decision = selectTests({
      workdir: dir,
      config,
      map: readMap(path.join(dir, config.map_path)),
      eventName: "pull_request",
      ref: "refs/pull/1/merge",
      integrationBranch: "main",
      baseSha: base,
    });
    assert.equal(decision.mode, "full");
    const subset = spawnSync("cargo", ["test", "-p", "rootpkg"], { cwd: dir, encoding: "utf8" });
    assert.equal(subset.status, 0, subset.stderr || subset.stdout);
    const full = spawnSync("cargo", ["test", "--workspace"], { cwd: dir, encoding: "utf8" });
    assert.notEqual(full.status, 0);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("ignores the configured cargo map path when selecting tests", () => {
    const fixture = path.resolve(__dirname, "..", "fixtures", "cargo-root-workspace");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cargo-map-path-"));
    copyDir(fixture, dir);
    git(dir, ["init", "-q", "-b", "main"]);
    git(dir, ["config", "user.email", "ci@example.com"]);
    git(dir, ["config", "user.name", "ci"]);
    git(dir, ["add", "-A"]);
    git(dir, ["commit", "-q", "-m", "base"]);
    const config = loadConfig(dir, ".ci/test-select.json");
    writeMap(path.join(dir, config.map_path), buildMap(dir, config, { sourceRun: "1", commit: "base" }));
    git(dir, ["add", "-A"]);
    git(dir, ["commit", "-q", "-m", "write map"]);
    const base = spawnSync("git", ["rev-parse", "HEAD"], { cwd: dir, encoding: "utf8" }).stdout.trim();
    const map = readMap(path.join(dir, config.map_path));
    fs.appendFileSync(path.join(dir, "crates/gamma/src/lib.rs"), "\n// changed\n");
    fs.appendFileSync(path.join(dir, config.map_path), "\n");
    git(dir, ["add", "-A"]);
    git(dir, ["commit", "-q", "-m", "change gamma and map"]);
    const decision = selectTests({
      workdir: dir,
      config,
      map,
      eventName: "pull_request",
      ref: "refs/pull/1/merge",
      integrationBranch: "main",
      baseSha: base,
    });
    assert.equal(decision.mode, "subset");
    assert.deepEqual(decision.selected, ["gamma"]);
    fs.rmSync(dir, { recursive: true, force: true });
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
