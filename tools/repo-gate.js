#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { evaluate } = require("../actions/ci-gate/src/index");
const { checkConfirm } = require("../actions/paid-guard/src/index");
const { decide } = require("../actions/path-decide/src/index");
const { parseBoolean, parseTrueFalse } = require("../lib/validate");
const { countWork } = require("../actions/work-count/src/index");
const { writeJson } = require("../lib/io");
const { parseJunit } = require("../lib/junit");
const { runFixtureChecks } = require("./repo-gate-checks");

const ROOT = path.resolve(__dirname, "..");

function cleanStaticFixture() {
  const staticDir = path.join(ROOT, "fixtures/repo-gate/static-pass");
  fs.rmSync(path.join(staticDir, "static-check.json"), { force: true });
  fs.rmSync(path.join(staticDir, ".ruff_cache"), { recursive: true, force: true });
}

/**
 * @param {string} message
 * @param {Record<string, unknown>} [extra]
 */
function fail(message, extra) {
  cleanStaticFixture();
  const summary = {
    schema_version: "1.2.0",
    repo: process.env.GITHUB_REPOSITORY || "local/ci-workflows",
    sha: process.env.GITHUB_SHA || "",
    run_id: process.env.GITHUB_RUN_ID || "",
    run_attempt: 1,
    workflow: "repo-gate",
    conclusion: "failure",
    jobs: [{ job: "repo-gate", result: "failure" }],
    failed_jobs: [
      {
        job: extra && extra.job ? extra.job : "repo-gate",
        step: extra && extra.step ? extra.step : null,
        test_id: extra && extra.test_id ? extra.test_id : null,
        message,
        expected: extra && extra.expected ? extra.expected : null,
        actual: extra && extra.actual ? extra.actual : null,
        log_excerpt: [],
        rule: extra && extra.rule ? extra.rule : null,
      },
    ],
  };
  writeJson(path.join(ROOT, "ci-summary.json"), summary);
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

function listTests() {
  const dir = path.join(ROOT, "test");
  if (!fs.existsSync(dir)) {
    return [];
  }
  return fs
    .readdirSync(dir)
    .filter((name) => name.endsWith(".test.js"))
    .map((name) => path.join("test", name));
}

/**
 * Runs the canary test alone first. A red canary already fails the gate.
 * A green canary is followed by the full suite.
 */
function runTests() {
  const files = listTests();
  const canary = path.join("test", "canary.test.js");
  if (files.includes(canary)) {
    const first = runTestFiles([canary]);
    if (first.status !== 0) {
      return first;
    }
  }
  return runTestFiles(files);
}

/** @param {string[]} files */
function runTestFiles(files) {
  const junitPath = path.join(ROOT, "junit.xml");
  if (!files.length) {
    fs.writeFileSync(
      junitPath,
      '<?xml version="1.0" encoding="UTF-8"?>\n<testsuite name="repo-gate" tests="0" failures="0" errors="0" skipped="0"></testsuite>\n',
    );
    return { status: 0, output: "no test files" };
  }
  const result = spawnSync(
    process.execPath,
    ["--test", "--test-reporter=junit", `--test-reporter-destination=${junitPath}`, ...files],
    { cwd: ROOT, encoding: "utf8" },
  );
  return { status: result.status == null ? 1 : result.status, output: `${result.stdout || ""}${result.stderr || ""}` };
}

function main() {
  // With no tests at all, the zero-work guard below reports the failure.
  const early = listTests().length ? runFixtureChecks() : null;
  if (early) {
    fail(early.message, { job: "repo-gate", rule: early.rule });
  }
  // Cheap fixture checks first, so a plant aimed at one fails fast.
  const failClosed = fs.readFileSync(path.join(ROOT, "fixtures/repo-gate/fail-closed.txt"), "utf8").trim();
  try {
    parseBoolean(failClosed, "fail-closed", { defaultValue: false });
  } catch (err) {
    fail(err instanceof Error ? err.message : String(err), {
      job: "validate-inputs",
      rule: "input-validation",
      message_contains: "fail-closed",
    });
  }

  const flags = JSON.parse(fs.readFileSync(path.join(ROOT, "fixtures/repo-gate/path-flags.json"), "utf8"));
  try {
    decide({
      eventName: flags.eventName,
      codeChanged: parseTrueFalse(flags.codeChanged, "code-changed"),
      docsChanged: parseTrueFalse(flags.docsChanged, "docs-changed"),
      otherChanged: parseTrueFalse(flags.otherChanged, "other-changed"),
      labels: [],
    });
  } catch (err) {
    fail(err instanceof Error ? err.message : String(err), {
      job: "path-decide",
      rule: "path-decide",
    });
  }

  const needsDoc = JSON.parse(fs.readFileSync(path.join(ROOT, "fixtures/repo-gate/needs.json"), "utf8"));
  const needsGate = evaluate(needsDoc.needs, {
    requiredJobs: needsDoc.requiredJobs,
    failClosed: needsDoc.failClosed,
    requireAllNeeds: needsDoc.requireAllNeeds,
  });
  if (!needsGate.ok) {
    fail("require-all-needs failed", { job: "ci-gate", rule: "require-all-needs" });
  }

  const paid = JSON.parse(fs.readFileSync(path.join(ROOT, "fixtures/repo-gate/paid.json"), "utf8"));
  if (paid.dispatch) {
    if (!checkConfirm(paid.confirm)) {
      fail(`paid-gpu: DENIED (confirm_paid_run=${paid.confirm})`, {
        job: "paid-guard",
        rule: "paid-guard",
      });
    }
  }

  const staticDir = path.join(ROOT, "fixtures/repo-gate/static-pass");
  const reportPath = path.join(staticDir, "static-check.json");
  const staticRun = spawnSync(
    process.execPath,
    [
      path.join(ROOT, "actions/static-check/dist/cli.js"),
      "--working-directory",
      staticDir,
      "--scope",
      "all",
      "--mode",
      "enforce",
      "--base",
      "HEAD",
    ],
    { cwd: ROOT, encoding: "utf8" },
  );
  if (staticRun.status !== 0) {
    let rule = "static-check";
    if (fs.existsSync(reportPath)) {
      try {
        const report = JSON.parse(fs.readFileSync(reportPath, "utf8"));
        if (Array.isArray(report.findings) && report.findings[0] && report.findings[0].rule) {
          rule = String(report.findings[0].rule);
        }
        if (report.message) {
          fail(String(report.message), { job: "static-check", rule, static_check_rule: rule });
        }
      } catch {
        // Fall through to the generic static-check failure.
      }
    }
    fail(`${staticRun.stdout || ""}${staticRun.stderr || ""}` || "static-check failed", {
      job: "static-check",
      rule,
    });
  }
  cleanStaticFixture();

  const tests = runTests();
  const countPath = path.join(ROOT, "work-count-test.json");
  const { count } = countWork({
    job: "test",
    junitPath: path.join(ROOT, "junit.xml"),
    outputPath: countPath,
  });
  const gate = evaluate(
    {
      changes: { result: "success", outputs: { run_heavy: "true", docs_only: "false" } },
      docs: { result: "success" },
      lint: { result: "success" },
      test: { result: tests.status === 0 ? "success" : "failure" },
      build: { result: "success" },
    },
    {
      lint: "lint",
      test: "test",
      build: "build",
      zeroWorkGuard: "enforce",
      zeroWorkJobs: ["test"],
      workCounts: { test: count },
    },
  );
  if (!gate.ok) {
    const zero = gate.rows.find((row) => row.verdict === "FAIL" && String(row.reason).includes("zero-work"));
    if (zero) {
      fail(zero.reason, { job: "ci-gate", rule: "zero-work", actual: String(count.executed) });
    }
    const failures = fs.existsSync(path.join(ROOT, "junit.xml"))
      ? parseJunit(fs.readFileSync(path.join(ROOT, "junit.xml"), "utf8"))
      : [];
    const first = failures[0];
    fail(first ? first.message : "test job failed", {
      job: "test",
      test_id: first ? first.test_id : null,
      rule: "test",
    });
  }
  if (tests.status !== 0) {
    fail("test job failed", { job: "test", rule: "test" });
  }

  writeJson(path.join(ROOT, "ci-summary.json"), {
    schema_version: "1.2.0",
    repo: process.env.GITHUB_REPOSITORY || "local/ci-workflows",
    sha: process.env.GITHUB_SHA || "",
    run_id: process.env.GITHUB_RUN_ID || "",
    run_attempt: 1,
    workflow: "repo-gate",
    conclusion: "success",
    jobs: [{ job: "repo-gate", result: "success" }],
    failed_jobs: [],
  });
  process.stdout.write("repo-gate: PASS\n");
}

main();
