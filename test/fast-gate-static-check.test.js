"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { evaluate } = require("../actions/ci-gate/src/index");
const { parseStaticCheck } = require("../lib/validate");

const workflow = fs.readFileSync(path.join(__dirname, "..", ".github/workflows/fast-gate.yml"), "utf8");

describe("fast-gate static-check", () => {
  it("defaults static-check to off", () => {
    assert.match(workflow, /static-check:[\s\S]*default: off/);
    assert.equal(parseStaticCheck(""), "off");
    assert.throws(() => parseStaticCheck("on"), /static-check must be off, enforce, or report/);
  });

  it("fails ci-gate when static-check fails and heavy jobs skip", () => {
    const result = evaluate(
      {
        changes: { result: "failure", outputs: { run_heavy: "true", docs_only: "false", static_check: "fail" } },
        docs: { result: "skipped" },
        lint: { result: "skipped" },
        test: { result: "skipped" },
        build: { result: "skipped" },
      },
      { lint: "lint", test: "test", build: "build" },
    );
    assert.equal(result.ok, false);
    assert.match(result.rows.find((row) => row.job === "changes").reason, /static-check fail/);
  });

  it("passes ci-gate when static-check passes and heavy jobs succeed", () => {
    const result = evaluate(
      {
        changes: { result: "success", outputs: { run_heavy: "true", docs_only: "false", static_check: "pass" } },
        docs: { result: "success" },
        lint: { result: "success" },
        test: { result: "success" },
        build: { result: "success" },
      },
      { lint: "lint", test: "test", build: "build" },
    );
    assert.equal(result.ok, true);
  });

  it("allows a skipped test-after-build job when build-before-test is the string false", () => {
    const result = evaluate(
      {
        changes: { result: "success", outputs: { run_heavy: "true", docs_only: "false" } },
        docs: { result: "success" },
        lint: { result: "success" },
        test: { result: "success" },
        "test-after-build": { result: "skipped" },
        build: { result: "success" },
      },
      {
        commands: { lint: "lint", test: "test", build: "build", buildBeforeTest: "false" },
      },
    );
    assert.equal(result.ok, true);
    assert.equal(result.rows.find((row) => row.job === "test-after-build").verdict, "pass");
  });

  it("passes the matching zero-work job and fails closed on a missing enforce count", () => {
    assert.match(workflow, /zero-work-jobs: \$\{\{ inputs\.build-before-test && 'test-after-build' \|\| 'test' \}\}/);
    assert.match(workflow, /job: test-after-build/);
    assert.match(workflow, /work-count-test-after-build\.json/);
    assert.match(workflow, /ARTIFACT_PREFIX \}\}work-count-test-after-build/);
    assert.match(workflow, /if-no-files-found: \$\{\{ inputs\.zero-work-guard == 'enforce' && 'error' \|\| 'warn' \}\}/);
  });

  it("skips the original test job only when build-before-test selected the counterpart", () => {
    const result = evaluate(
      {
        changes: { result: "success", outputs: { run_heavy: "true", docs_only: "false" } },
        docs: { result: "success" },
        lint: { result: "success" },
        test: { result: "skipped" },
        "test-after-build": { result: "success" },
        build: { result: "success" },
      },
      {
        commands: { lint: "lint", test: "test", build: "build", buildBeforeTest: true },
      },
    );
    assert.equal(result.ok, true);
  });
});
