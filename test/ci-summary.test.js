"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { buildSummary, validateSummary } = require("../actions/ci-summary/src/index");
const { parseJunit } = require("../lib/junit");
const { makeCount } = require("../lib/counts");

describe("ci-summary", () => {
  it("parses JUnit failures with expected and actual", () => {
    const xml = `<?xml version="1.0"?>
      <testsuite>
        <testcase classname="tests.test_hello" name="test_adds">
          <failure message="AssertionError: 3 != 4" expected="4" actual="3">AssertionError: 3 != 4</failure>
        </testcase>
      </testsuite>`;
    const failures = parseJunit(xml);
    assert.equal(failures.length, 1);
    assert.equal(failures[0].test_id, "tests.test_hello::test_adds");
    assert.equal(failures[0].expected, "4");
    assert.equal(failures[0].actual, "3");
  });

  it("parses UTF-8 BOM JUnit written by Windows PowerShell 5.1", () => {
    const xml =
      "\uFEFF" +
      `<testsuite name="build"><testcase classname="build" name="App.csproj::Release-win-x64"><failure message="boom">boom</failure></testcase></testsuite>`;
    const failures = parseJunit(xml);
    assert.equal(failures.length, 1);
    assert.equal(failures[0].test_id, "build::App.csproj::Release-win-x64");
  });

  it("builds a compact failure summary", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "junit-"));
    const jobDir = path.join(dir, "junit-test");
    fs.mkdirSync(jobDir);
    fs.writeFileSync(
      path.join(jobDir, "junit.xml"),
      `<testsuite><testcase classname="t" name="fails"><failure message="boom">boom</failure></testcase></testsuite>`,
    );
    const summary = buildSummary({
      needs: {
        test: { result: "failure" },
        docs: { result: "success" },
      },
      junitDir: dir,
      logDir: path.join(dir, "missing"),
      env: {
        GITHUB_REPOSITORY: "example/app",
        GITHUB_SHA: "abc",
        GITHUB_RUN_ID: "1",
        GITHUB_RUN_ATTEMPT: "1",
        GITHUB_WORKFLOW: "fast-gate",
      },
    });
    assert.equal(summary.schema_version, "1.3.0");
    assert.equal(validateSummary(summary), true);
    assert.equal(
      validateSummary({
        schema_version: "1.0.0",
        jobs: [],
        failed_jobs: [],
      }),
      true,
    );
    assert.equal(
      validateSummary({
        schema_version: "1.1.0",
        jobs: [],
        failed_jobs: [],
      }),
      true,
    );
    assert.equal(
      validateSummary({
        schema_version: "1.2.0",
        jobs: [],
        failed_jobs: [],
      }),
      true,
    );
    assert.equal(summary.conclusion, "failure");
    assert.equal(summary.failed_jobs[0].test_id, "t::fails");
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("fills step from the jobs API and test_id from a downloaded wrapper artifact", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "junit-"));
    fs.writeFileSync(
      path.join(dir, "junit.xml"),
      "\uFEFF" +
        `<testsuite name="build" tests="1" failures="1"><testcase classname="build" name="Release-win-x64"><failure message="pwsh missing">pwsh missing</failure></testcase></testsuite>`,
    );
    const summary = buildSummary({
      needs: {
        build: { result: "failure" },
        ci_gate: { result: "failure" },
      },
      junitDir: dir,
      logDir: path.join(dir, "missing"),
      env: {
        GITHUB_REPOSITORY: "example/app",
        GITHUB_SHA: "abc",
        GITHUB_RUN_ID: "1",
        GITHUB_RUN_ATTEMPT: "1",
        GITHUB_WORKFLOW: "CI",
      },
      apiJobs: [
        {
          name: "build",
          conclusion: "failure",
          steps: [
            { name: "Set up job", conclusion: "success" },
            { name: "Isolate runner environment", conclusion: "failure" },
            { name: "Build (Release, win-x64 RID is mandatory)", conclusion: "skipped" },
          ],
        },
        {
          name: "ci_gate",
          conclusion: "failure",
          steps: [{ name: "Require every required leg to succeed", conclusion: "failure" }],
        },
      ],
    });
    const buildFail = summary.failed_jobs.find((item) => item.job === "build");
    assert.equal(buildFail.step, "Isolate runner environment");
    assert.equal(buildFail.test_id, "build::Release-win-x64");
    const gateFail = summary.failed_jobs.find((item) => item.job === "ci_gate");
    assert.equal(gateFail.step, "Require every required leg to succeed");
    assert.equal(gateFail.test_id, null);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("adds optional static_check fields only when the check ran", () => {
    const summary = buildSummary({
      needs: {
        changes: { result: "failure", outputs: { static_check: "fail" } },
      },
      junitDir: path.join(os.tmpdir(), "missing-junit"),
      logDir: path.join(os.tmpdir(), "missing-logs"),
      env: {
        GITHUB_REPOSITORY: "example/app",
        GITHUB_SHA: "abc",
        GITHUB_RUN_ID: "1",
        GITHUB_RUN_ATTEMPT: "1",
        GITHUB_WORKFLOW: "fast-gate",
      },
      staticCheck: {
        mode: "enforce",
        scope: "all",
        tools: [{ name: "ty", version: "1.5.0" }],
        new_findings: 1,
        baseline_findings: 0,
        findings: [
          {
            tool: "ty",
            rule: "invalid-assignment",
            severity: "error",
            file: "app.py",
            line: 3,
            column: 10,
            message: "bad type",
            baseline: false,
          },
        ],
      },
    });
    assert.equal(summary.schema_version, "1.3.0");
    assert.equal(summary.static_check.result, "fail");
    assert.equal(summary.failed_jobs[1].file, "app.py");
    assert.equal(summary.failed_jobs[1].test_id, null);
    const off = buildSummary({
      needs: { changes: { result: "success", outputs: { static_check: "off" } } },
      junitDir: path.join(os.tmpdir(), "missing-junit"),
      logDir: path.join(os.tmpdir(), "missing-logs"),
      env: {},
    });
    assert.equal(off.static_check, undefined);
  });

  it("records optional work fields and a zero-work failed_jobs rule", () => {
    const summary = buildSummary({
      needs: {
        changes: { result: "success", outputs: { run_heavy: "true", docs_only: "false" } },
        test: { result: "success" },
        "ci-gate": { result: "failure" },
      },
      junitDir: path.join(os.tmpdir(), "missing-junit"),
      logDir: path.join(os.tmpdir(), "missing-logs"),
      env: {
        GITHUB_REPOSITORY: "example/app",
        GITHUB_SHA: "abc",
        GITHUB_RUN_ID: "1",
        GITHUB_RUN_ATTEMPT: "1",
        GITHUB_WORKFLOW: "fast-gate",
      },
      workCounts: {
        test: makeCount("test", {
          source: "junit",
          executed: 0,
          skipped: 0,
          failed: 0,
          status: "counted",
        }),
      },
      zeroWorkGuard: "enforce",
      zeroWorkJobs: "test",
      testCommand: "pytest",
    });
    assert.equal(summary.schema_version, "1.3.0");
    assert.equal(summary.jobs.find((job) => job.job === "test").work.verdict, "zero-work");
    assert.equal(summary.zero_work_guard.mode, "enforce");
    assert.equal(summary.failed_jobs.some((item) => item.rule === "zero-work"), true);
    assert.equal(summary.conclusion, "failure");
  });

  it("records an allowlisted job as opted-out", () => {
    const summary = buildSummary({
      needs: {
        changes: { result: "success", outputs: { run_heavy: "true", docs_only: "false" } },
        test: { result: "success" },
        "ci-gate": { result: "success" },
      },
      junitDir: path.join(os.tmpdir(), "missing-junit"),
      logDir: path.join(os.tmpdir(), "missing-logs"),
      env: {},
      workCounts: {
        test: makeCount("test", { source: "junit", executed: 0, skipped: 0, failed: 0, status: "counted" }),
      },
      zeroWorkGuard: "enforce",
      zeroWorkJobs: "test",
      testCommand: "pytest",
      allowJobs: [{ job: "test", reason: "custom runner", expires: null }],
    });
    assert.equal(summary.jobs.find((job) => job.job === "test").work.verdict, "opted-out");
    assert.equal(summary.conclusion, "success");
  });

  it("fails the summary under enforce when zero-work-jobs is unspecified", () => {
    const summary = buildSummary({
      needs: {
        changes: { result: "success", outputs: { run_heavy: "true", docs_only: "false" } },
        test: { result: "success" },
        "ci-gate": { result: "success" },
      },
      junitDir: path.join(os.tmpdir(), "missing-junit"),
      logDir: path.join(os.tmpdir(), "missing-logs"),
      env: {},
      workCounts: {},
      zeroWorkGuard: "enforce",
      testCommand: "pytest",
    });
    assert.equal(summary.conclusion, "failure");
    assert.equal(summary.failed_jobs.some((item) => item.rule === "zero-work"), true);
  });
});
