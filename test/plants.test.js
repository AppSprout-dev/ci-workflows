"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { parseCatalog, makeScratchCopy, applyChange, runPlantedFailures, listPlantIds, runGate, gateInvocation, MATRIX_JOB_CAP } = require("../lib/plants");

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

  it("restores history and tags before cloning a shallow tagless checkout", () => {
    const root = tempDir();
    const upstream = path.join(root, "upstream");
    initRepo(upstream);
    const earlier = spawnSync("git", ["rev-parse", "HEAD"], { cwd: upstream, encoding: "utf8" }).stdout.trim();
    fs.writeFileSync(path.join(upstream, "later.txt"), "later\n");
    spawnSync("git", ["add", "later.txt"], { cwd: upstream });
    spawnSync("git", ["commit", "-m", "later"], { cwd: upstream });
    spawnSync("git", ["tag", "history-marker"], { cwd: upstream });
    const shallow = path.join(root, "shallow");
    const cloned = spawnSync(
      "git",
      ["clone", "--depth", "1", "--no-tags", `file://${upstream}`, shallow],
      { encoding: "utf8" },
    );
    assert.equal(cloned.status, 0, cloned.stderr || cloned.stdout);
    assert.equal(
      spawnSync("git", ["rev-parse", "--is-shallow-repository"], { cwd: shallow, encoding: "utf8" }).stdout.trim(),
      "true",
    );
    assert.equal(spawnSync("git", ["tag"], { cwd: shallow, encoding: "utf8" }).stdout.trim(), "");
    assert.notEqual(
      spawnSync("git", ["cat-file", "-t", earlier], { cwd: shallow, encoding: "utf8" }).status,
      0,
    );
    const copy = path.join(root, "copy");
    makeScratchCopy(shallow, copy);
    assert.equal(
      spawnSync("git", ["rev-parse", "--is-shallow-repository"], { cwd: copy, encoding: "utf8" }).stdout.trim(),
      "false",
    );
    assert.equal(
      spawnSync("git", ["cat-file", "-t", earlier], { cwd: copy, encoding: "utf8" }).stdout.trim(),
      "commit",
    );
    assert.equal(
      spawnSync("git", ["rev-parse", "--verify", "history-marker^{commit}"], { cwd: copy, encoding: "utf8" }).status,
      0,
    );
    assert.equal(spawnSync("git", ["remote"], { cwd: copy, encoding: "utf8" }).stdout.trim(), "");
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

  it("runs a pwsh gate with -NoProfile -Command", () => {
    assert.deepEqual(gateInvocation("pwsh", "Write-Output hi"), {
      bin: "pwsh",
      args: ["-NoProfile", "-Command", "Write-Output hi"],
    });
    const dir = tempDir();
    const result = runGate(dir, {
      command: "if (-not $?) { exit 1 }; Write-Output pwsh-gate-ok",
      shell: "pwsh",
      timeout_minutes: 1,
    });
    assert.equal(result.status, 0, result.output);
    assert.match(result.output, /pwsh-gate-ok/);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("catches a pwsh plant after a green pwsh control", () => {
    const root = tempDir();
    const repo = path.join(root, "repo");
    initRepo(repo);
    fs.writeFileSync(
      path.join(repo, "gate.ps1"),
      "if (Test-Path -LiteralPath 'fail') { Write-Output 'pwsh-planted-fail'; exit 1 }\nexit 0\n",
    );
    spawnSync("git", ["add", "gate.ps1"], { cwd: repo });
    spawnSync("git", ["commit", "-m", "pwsh-gate"], { cwd: repo });
    const catalog = path.join(repo, "catalog.json");
    fs.writeFileSync(
      catalog,
      JSON.stringify({
        format_version: 1,
        gate: { command: "pwsh -NoProfile -File gate.ps1", shell: "pwsh", timeout_minutes: 1 },
        plants: [
          {
            id: "create-fail",
            what: "create the fail marker",
            change: { type: "write", file: "fail", contents: "1\n" },
            expect: { gate: "red", signal: { message_contains: "pwsh-planted-fail" } },
            targets: "gate",
            source: "test",
          },
        ],
      }),
    );
    spawnSync("git", ["add", "catalog.json"], { cwd: repo });
    spawnSync("git", ["commit", "-m", "catalog"], { cwd: repo });
    const report = runPlantedFailures({ repo, catalogPath: catalog, workRoot: path.join(root, "work") });
    assert.equal(report.control, "green", report.output || "");
    assert.equal(report.plants[0].result, "caught");
    assert.equal(report.result, "pass");
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("lists catalog plants and can run one plant after a green control", () => {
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
            targets: "harness",
            source: "test",
          },
        ],
      }),
    );
    spawnSync("git", ["add", "catalog.json"], { cwd: repo });
    spawnSync("git", ["commit", "-m", "catalog"], { cwd: repo });
    assert.deepEqual(listPlantIds(catalog), ["create-fail"]);
    assert.throws(
      () =>
        parseCatalog({
          format_version: 1,
          gate: { command: "true" },
          plants: [
            {
              id: "../escape",
              what: "bad id",
              change: { type: "write", file: "fail", contents: "1\n" },
              expect: { gate: "red", signal: { message_contains: "fail" } },
            },
          ],
        }),
      /id must be 1-64 characters from \[A-Za-z0-9._-\]/,
    );
    assert.throws(
      () =>
        parseCatalog({
          format_version: 1,
          gate: { command: "true" },
          plants: [
            {
              id: "a".repeat(65),
              what: "long id",
              change: { type: "write", file: "fail", contents: "1\n" },
              expect: { gate: "red", signal: { message_contains: "fail" } },
            },
          ],
        }),
      /id must be 1-64 characters from \[A-Za-z0-9._-\]/,
    );
    const tooMany = path.join(root, "too-many.json");
    fs.writeFileSync(
      tooMany,
      JSON.stringify({
        format_version: 1,
        gate: { command: "true" },
        plants: Array.from({ length: MATRIX_JOB_CAP + 1 }, (_, index) => ({
          id: `plant-${index}`,
          what: "cap",
          change: { type: "write", file: "fail", contents: "1\n" },
          expect: { gate: "red", signal: { message_contains: "fail" } },
        })),
      }),
    );
    assert.throws(() => listPlantIds(tooMany), /matrix cap is 256/);
    const control = runPlantedFailures({
      repo,
      catalogPath: catalog,
      workRoot: path.join(root, "control"),
      controlOnly: true,
    });
    assert.equal(control.control, "green", control.output || "");
    assert.equal(control.result, "pass");
    assert.equal(control.plants.length, 0);
    const one = runPlantedFailures({
      repo,
      catalogPath: catalog,
      workRoot: path.join(root, "one"),
      onlyPlant: "create-fail",
      skipControl: true,
    });
    assert.equal(one.plants.length, 1);
    assert.equal(one.plants[0].id, "create-fail");
    assert.equal(one.plants[0].result, "caught");
    assert.equal(one.result, "pass");
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("times out a hung plant instead of waiting forever", () => {
    const dir = tempDir();
    const started = Date.now();
    const result = runGate(dir, { command: "sleep 30", shell: "bash", timeout_minutes: 0.01 });
    assert.equal(result.status, 1);
    assert.match(result.output, /timed out/);
    assert.ok(Date.now() - started < 15000);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("rejects a zero plant timeout", () => {
    assert.throws(
      () =>
        parseCatalog({
          format_version: 1,
          gate: { command: "true", timeout_minutes: 0 },
          plants: [
            {
              id: "x",
              what: "x",
              change: { type: "write", file: "a", contents: "b" },
              expect: { gate: "red", signal: { message_contains: "fail" } },
              targets: "gate",
              source: "test",
            },
          ],
        }),
      /timeout_minutes must be a positive number/,
    );
  });
});
