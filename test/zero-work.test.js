"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { evaluate } = require("../actions/ci-gate/src/index");
const { parseAllowFile } = require("../lib/zero-work");
const { parseZeroWorkGuard } = require("../lib/validate");
const { makeCount } = require("../lib/counts");

const commands = {
  lint: "lint",
  test: "test",
  build: "build",
};

const greenNeeds = {
  changes: { result: "success", outputs: { run_heavy: "true", docs_only: "false" } },
  docs: { result: "success" },
  lint: { result: "success" },
  test: { result: "success" },
  build: { result: "success" },
};

function counted(executed) {
  return makeCount("test", {
    source: "junit",
    executed,
    skipped: 0,
    failed: 0,
    status: "counted",
  });
}

describe("zero-work guard", () => {
  it("defaults to off and matches v0.2.0 when a job ran zero tests", () => {
    const result = evaluate(greenNeeds, {
      ...commands,
      workCounts: { test: counted(0) },
    });
    assert.equal(result.ok, true);
    assert.equal(result.zeroWork, undefined);
  });

  it("fails closed on an unknown guard mode", () => {
    assert.throws(() => parseZeroWorkGuard("on"), /zero-work-guard must be off, enforce, or report/);
    assert.throws(
      () => evaluate(greenNeeds, { ...commands, zeroWorkGuard: "on" }),
      /zero-work-guard must be off, enforce, or report/,
    );
  });

  it("enforce fails when a succeeded job executed zero tests", () => {
    const result = evaluate(greenNeeds, {
      ...commands,
      zeroWorkGuard: "enforce",
      zeroWorkJobs: ["test"],
      workCounts: { test: counted(0) },
    });
    assert.equal(result.ok, false);
    assert.match(result.rows.find((row) => row.reason.includes("zero-work")).reason, /executed 0/);
  });

  it("enforce fails when a succeeded job has no report", () => {
    const result = evaluate(greenNeeds, {
      ...commands,
      zeroWorkGuard: "enforce",
      zeroWorkJobs: ["test"],
      workCounts: {
        test: makeCount("test", { source: "none", status: "no-report" }),
      },
    });
    assert.equal(result.ok, false);
    assert.match(result.rows.find((row) => row.verdict === "FAIL" && row.reason.includes("zero-work")).reason, /no count/);
  });

  it("enforce fails when a succeeded job uploaded no count file", () => {
    const result = evaluate(greenNeeds, {
      ...commands,
      zeroWorkGuard: "enforce",
      zeroWorkJobs: ["test"],
      workCounts: {},
    });
    assert.equal(result.ok, false);
    assert.match(
      result.rows.find((row) => row.verdict === "FAIL" && row.reason.includes("zero-work")).reason,
      /no count file/,
    );
  });

  it("enforce fails when a filtered run selects nothing", () => {
    const result = evaluate(greenNeeds, {
      ...commands,
      zeroWorkGuard: "enforce",
      zeroWorkJobs: "test",
      workCounts: { test: counted(0) },
    });
    assert.equal(result.ok, false);
  });

  it("lets an allowlisted job pass and records the reason", () => {
    const result = evaluate(greenNeeds, {
      ...commands,
      zeroWorkGuard: "enforce",
      zeroWorkJobs: ["test"],
      workCounts: { test: counted(0) },
      allowJobs: [{ job: "test", reason: "custom binary has no countable tests", expires: null }],
    });
    assert.equal(result.ok, true);
    assert.equal(result.zeroWork.records.test.verdict, "opted-out");
    assert.match(result.rows.find((row) => row.reason.includes("opted-out")).reason, /custom binary/);
  });

  it("fails when an opt-out entry has expired", () => {
    const result = evaluate(greenNeeds, {
      ...commands,
      zeroWorkGuard: "enforce",
      zeroWorkJobs: ["test"],
      workCounts: { test: counted(0) },
      allowJobs: [{ job: "test", reason: "temporary", expires: "2020-01-01" }],
      today: "2026-12-31",
    });
    assert.equal(result.ok, false);
    assert.match(result.rows.find((row) => row.verdict === "FAIL").reason, /expired/);
  });

  it("report mode warns and leaves the result unchanged", () => {
    const result = evaluate(greenNeeds, {
      ...commands,
      zeroWorkGuard: "report",
      zeroWorkJobs: ["test"],
      workCounts: { test: counted(0) },
    });
    assert.equal(result.ok, true);
    assert.equal(result.zeroWork.records.test.verdict, "would-fail");
    assert.equal(result.rows.find((row) => row.reason.includes("report mode")).verdict, "warn");
  });

  it("records docs-only as not applicable", () => {
    const result = evaluate(
      {
        changes: { result: "success", outputs: { run_heavy: "false", docs_only: "true" } },
        docs: { result: "success" },
        lint: { result: "skipped" },
        test: { result: "skipped" },
        build: { result: "skipped" },
      },
      {
        ...commands,
        zeroWorkGuard: "enforce",
        zeroWorkJobs: ["test"],
        workCounts: {},
      },
    );
    assert.equal(result.ok, true);
    assert.equal(result.zeroWork.records.test.verdict, "not-applicable");
  });

  it("rejects an allow file with an unknown key or a missing reason", () => {
    assert.throws(() => parseAllowFile('{"jobs":[],"extra":true}'), /unknown key/);
    assert.throws(() => parseAllowFile('{"jobs":[{"job":"test"}]}'), /needs a reason/);
  });

  it("enforce fails when expected jobs are empty or unspecified", () => {
    const missing = evaluate(greenNeeds, {
      ...commands,
      zeroWorkGuard: "enforce",
      workCounts: {},
    });
    assert.equal(missing.ok, false);
    assert.match(missing.rows.find((row) => row.verdict === "FAIL").reason, /empty or unspecified/);

    const empty = evaluate(greenNeeds, {
      ...commands,
      zeroWorkGuard: "enforce",
      zeroWorkJobs: [],
      workCounts: { test: counted(4) },
    });
    assert.equal(empty.ok, false);
  });

  it("does not treat a skipped guarded job as already failed", () => {
    const result = evaluate(
      {
        ...greenNeeds,
        test: { result: "skipped" },
        "test-after-build": { result: "success" },
      },
      {
        commands: { lint: "lint", test: "test", build: "build", buildBeforeTest: true },
        zeroWorkGuard: "enforce",
        zeroWorkJobs: ["test"],
        workCounts: { test: counted(0) },
      },
    );
    assert.equal(result.ok, false);
    assert.equal(
      result.rows.some((row) => row.reason.includes("job already failed")),
      false,
    );
    assert.match(result.rows.find((row) => row.verdict === "FAIL" && row.reason.includes("zero-work")).reason, /skipped/);
  });

  it("enforce fails build-before-test when test-after-build executed zero tests", () => {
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
        zeroWorkGuard: "enforce",
        zeroWorkJobs: ["test-after-build"],
        workCounts: {
          "test-after-build": makeCount("test-after-build", {
            source: "junit",
            executed: 0,
            skipped: 0,
            failed: 0,
            status: "counted",
          }),
        },
      },
    );
    assert.equal(result.ok, false);
    assert.match(
      result.rows.find((row) => row.verdict === "FAIL" && row.reason.includes("zero-work")).reason,
      /test-after-build executed 0/,
    );
  });
});
