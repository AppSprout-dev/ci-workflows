"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { parseCatalog, makeScratchCopy, applyChange, runPlantedFailures } = require("../lib/plants");

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "plants-"));
}

/**
 * @param {string} dir
 */
function initRepo(dir) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "gate.js"), "process.exit(require('fs').existsSync('fail') ? 1 : 0);\n");
  fs.writeFileSync(path.join(dir, "keep.txt"), "keep\n");
  spawnSync("git", ["init"], { cwd: dir });
  spawnSync("git", ["config", "user.email", "dev@example.com"], { cwd: dir });
  spawnSync("git", ["config", "user.name", "dev"], { cwd: dir });
  spawnSync("git", ["add", "."], { cwd: dir });
  spawnSync("git", ["commit", "-m", "init"], { cwd: dir });
}

describe("plant catalog", () => {
  it("rejects unknown keys and a wrong expect_matches", () => {
    assert.throws(
      () =>
        parseCatalog({
          format_version: 1,
          gate: { command: "true", extra: true },
          plants: [],
        }),
      /unknown key/,
    );
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, "sample.txt"), "aaa\n");
    assert.throws(
      () =>
        applyChange(
          dir,
          { type: "replace", file: "sample.txt", find: "aaa", replace: "bbb", expect_matches: 2 },
          dir,
        ),
      /expected 2 match/,
    );
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("treats a plant that changes nothing as an error", () => {
    const root = tempDir();
    const repo = path.join(root, "repo");
    initRepo(repo);
    const catalog = path.join(repo, "catalog.json");
    fs.writeFileSync(
      catalog,
      JSON.stringify({
        format_version: 1,
        gate: { command: "node gate.js", shell: "bash", summary_path: "ci-summary.json" },
        plants: [
          {
            id: "noop-write",
            what: "write the same contents",
            change: { type: "write", file: "keep.txt", contents: "keep\n" },
            expect: { gate: "red", signal: { message_contains: "fail" } },
            targets: "harness",
            source: "test",
          },
        ],
      }),
    );
    spawnSync("git", ["add", "catalog.json"], { cwd: repo });
    spawnSync("git", ["commit", "-m", "catalog"], { cwd: repo });
    const report = runPlantedFailures({ repo, catalogPath: catalog, workRoot: path.join(root, "work") });
    assert.equal(report.plants[0].result, "error");
    assert.equal(report.result, "error");
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("makes a scratch copy with no remote", () => {
    const root = tempDir();
    const repo = path.join(root, "repo");
    initRepo(repo);
    spawnSync("git", ["remote", "add", "origin", "https://example.com/owner/name.git"], { cwd: repo });
    const copy = path.join(root, "copy");
    makeScratchCopy(repo, copy);
    const remotes = spawnSync("git", ["remote"], { cwd: copy, encoding: "utf8" });
    assert.equal(remotes.stdout.trim(), "");
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("catches a plant that makes the gate go red for the expected reason", () => {
    const root = tempDir();
    const repo = path.join(root, "repo");
    initRepo(repo);
    const catalog = path.join(repo, "catalog.json");
    fs.writeFileSync(
      catalog,
      JSON.stringify({
        format_version: 1,
        gate: { command: "node gate.js || { echo planted-fail; exit 1; }", shell: "bash" },
        plants: [
          {
            id: "create-fail",
            what: "create the fail marker",
            change: { type: "write", file: "fail", contents: "1\n" },
            expect: { gate: "red", signal: { message_contains: "planted-fail" } },
            targets: "gate",
            source: "test",
          },
        ],
      }),
    );
    spawnSync("git", ["add", "catalog.json"], { cwd: repo });
    spawnSync("git", ["commit", "-m", "catalog"], { cwd: repo });
    const report = runPlantedFailures({ repo, catalogPath: catalog, workRoot: path.join(root, "work") });
    assert.equal(report.control, "green");
    assert.equal(report.plants[0].result, "caught");
    assert.equal(report.result, "pass");
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("reports fail when a broken gate ignores the plant", () => {
    const root = tempDir();
    const repo = path.join(root, "repo");
    initRepo(repo);
    fs.writeFileSync(path.join(repo, "gate.js"), "process.exit(0);\n");
    spawnSync("git", ["add", "gate.js"], { cwd: repo });
    spawnSync("git", ["commit", "-m", "ignore"], { cwd: repo });
    const catalog = path.join(repo, "catalog.json");
    fs.writeFileSync(
      catalog,
      JSON.stringify({
        format_version: 1,
        gate: { command: "node gate.js", shell: "bash" },
        plants: [
          {
            id: "create-fail",
            what: "create the fail marker",
            change: { type: "write", file: "fail", contents: "1\n" },
            expect: { gate: "red", signal: { message_contains: "fail" } },
            targets: "gate",
            source: "test",
          },
        ],
      }),
    );
    spawnSync("git", ["add", "catalog.json"], { cwd: repo });
    spawnSync("git", ["commit", "-m", "catalog"], { cwd: repo });
    const report = runPlantedFailures({ repo, catalogPath: catalog, workRoot: path.join(root, "work") });
    assert.equal(report.plants[0].result, "missed");
    assert.equal(report.result, "fail");
    fs.rmSync(root, { recursive: true, force: true });
  });
});
