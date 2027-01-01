"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { cleanStaleReports, countWork } = require("../actions/work-count/src/index");

const FIXTURES = path.join(__dirname, "fixtures", "counts");

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "work-count-"));
}

describe("work-count action", () => {
  it("writes counted status from JUnit", () => {
    const dir = tempDir();
    const outputPath = path.join(dir, "work-count-test.json");
    const { count } = countWork({
      job: "test",
      junitPath: path.join(FIXTURES, "junit-pass.xml"),
      outputPath,
    });
    assert.equal(count.status, "counted");
    assert.equal(count.executed, 4);
    const written = JSON.parse(fs.readFileSync(outputPath, "utf8"));
    assert.equal(written.job, "test");
    assert.equal(written.format_version, 1);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("writes no-report when nothing readable was produced", () => {
    const dir = tempDir();
    const { count } = countWork({
      job: "test",
      junitPath: path.join(dir, "missing.xml"),
      outputPath: path.join(dir, "work-count-test.json"),
    });
    assert.equal(count.status, "no-report");
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("writes error when the report is unreadable", () => {
    const dir = tempDir();
    const { count } = countWork({
      job: "test",
      junitPath: path.join(FIXTURES, "junit-malformed.xml"),
      outputPath: path.join(dir, "work-count-test.json"),
    });
    assert.equal(count.status, "error");
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("removes a stale JUnit file before counting", () => {
    const dir = tempDir();
    const junitPath = path.join(dir, "junit.xml");
    fs.copyFileSync(path.join(FIXTURES, "junit-pass.xml"), junitPath);
    const removed = cleanStaleReports({
      job: "test",
      junitPath,
      outputPath: path.join(dir, "work-count-test.json"),
    });
    assert.equal(removed.includes(junitPath), true);
    assert.equal(fs.existsSync(junitPath), false);
    const { count } = countWork({
      job: "test",
      junitPath,
      outputPath: path.join(dir, "work-count-test.json"),
    });
    assert.equal(count.status, "no-report");
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("counts cargo libtest output when JUnit is missing", () => {
    const dir = tempDir();
    const { count } = countWork({
      job: "test",
      junitPath: path.join(dir, "missing.xml"),
      runnerOutputPath: path.join(FIXTURES, "cargo-zero.txt"),
      runnerKind: "cargo",
      outputPath: path.join(dir, "work-count-test.json"),
    });
    assert.equal(count.status, "counted");
    assert.equal(count.executed, 0);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("runs the bundled action on this platform", () => {
    const dir = tempDir();
    const outputPath = path.join(dir, "work-count-test.json");
    const result = spawnSync(process.execPath, [path.join(__dirname, "..", "actions", "work-count", "src", "index.js")], {
      encoding: "utf8",
      env: {
        ...process.env,
        "INPUT_JOB": "test",
        "INPUT_MODE": "count",
        "INPUT_JUNIT-PATH": path.join(FIXTURES, "junit-zero.xml"),
        "INPUT_OUTPUT-PATH": outputPath,
      },
    });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const written = JSON.parse(fs.readFileSync(outputPath, "utf8"));
    assert.equal(written.executed, 0);
    assert.equal(written.status, "counted");
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
