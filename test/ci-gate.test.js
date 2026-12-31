"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { evaluate } = require("../actions/ci-gate/src/index");

const commands = {
  lint: "lint",
  test: "test",
  build: "build",
};

const compiledAppJobs = [
  "build",
  "check-a",
  "check-b",
  "check-c",
  "check-d",
  "check-e",
  "check-f",
];

function compiledAppNeeds(overrides) {
  const needs = {};
  for (const job of compiledAppJobs) {
    needs[job] = { result: "success" };
  }
  return Object.assign(needs, overrides || {});
}

describe("ci-gate", () => {
  it("passes when every needed job succeeded", () => {
    const result = evaluate(
      {
        changes: { result: "success", outputs: { run_heavy: "true", docs_only: "false" } },
        docs: { result: "success" },
        lint: { result: "success" },
        test: { result: "success" },
        build: { result: "success" },
      },
      commands,
    );
    assert.equal(result.ok, true);
  });

  it("fails when a needed job fails", () => {
    const result = evaluate(
      {
        changes: { result: "success", outputs: { run_heavy: "true", docs_only: "false" } },
        docs: { result: "success" },
        lint: { result: "success" },
        test: { result: "failure" },
        build: { result: "success" },
      },
      commands,
    );
    assert.equal(result.ok, false);
    assert.equal(result.rows.find((row) => row.job === "test").verdict, "FAIL");
  });

  it("allows heavy jobs to skip on a docs-only decision", () => {
    const result = evaluate(
      {
        changes: { result: "success", outputs: { run_heavy: "false", docs_only: "true" } },
        docs: { result: "success" },
        lint: { result: "skipped" },
        test: { result: "skipped" },
        build: { result: "skipped" },
      },
      commands,
    );
    assert.equal(result.ok, true);
  });

  it("fails when a heavy job skips without a docs-only decision", () => {
    const result = evaluate(
      {
        changes: { result: "success", outputs: { run_heavy: "true", docs_only: "false" } },
        docs: { result: "success" },
        lint: { result: "skipped" },
        test: { result: "success" },
        build: { result: "success" },
      },
      commands,
    );
    assert.equal(result.ok, false);
  });

  it("fail-closed mode passes only when every required job succeeded", () => {
    const result = evaluate(compiledAppNeeds(), {
      requiredJobs: compiledAppJobs.join(","),
      failClosed: "true",
    });
    assert.equal(result.ok, true);
    assert.equal(result.mode, "fail-closed");
  });

  it("fail-closed mode fails when a required job fails", () => {
    const result = evaluate(compiledAppNeeds({ build: { result: "failure" } }), {
      requiredJobs: compiledAppJobs,
      failClosed: true,
    });
    assert.equal(result.ok, false);
    assert.equal(result.rows.find((row) => row.job === "build").verdict, "FAIL");
  });

  it("fail-closed mode fails when a required job is skipped", () => {
    const result = evaluate(compiledAppNeeds({ "check-a": { result: "skipped" } }), {
      requiredJobs: JSON.stringify(compiledAppJobs),
      failClosed: "true",
    });
    assert.equal(result.ok, false);
    assert.match(result.rows.find((row) => row.job === "check-a").reason, /skipped/);
  });

  it("fail-closed mode fails when a required job is cancelled", () => {
    const result = evaluate(compiledAppNeeds({ "check-f": { result: "cancelled" } }), {
      requiredJobs: compiledAppJobs,
      failClosed: "true",
    });
    assert.equal(result.ok, false);
    assert.match(result.rows.find((row) => row.job === "check-f").reason, /cancelled/);
  });

  it("rejects a misspelled fail-closed value instead of falling back to fast-gate", () => {
    assert.throws(
      () =>
        evaluate(
          {
            changes: { result: "success", outputs: { run_heavy: "true", docs_only: "false" } },
            docs: { result: "success" },
            lint: { result: "success" },
            test: { result: "success" },
            build: { result: "success" },
          },
          { ...commands, failClosed: "ture" },
        ),
      /fail-closed must be true or false/,
    );
  });

  it("require-all-needs fails when needs contains an unlisted job", () => {
    const result = evaluate(compiledAppNeeds({ extra: { result: "success" } }), {
      requiredJobs: compiledAppJobs,
      failClosed: "true",
      requireAllNeeds: "true",
    });
    assert.equal(result.ok, false);
    assert.equal(result.rows.find((row) => row.job === "extra").verdict, "FAIL");
  });

  it("require-all-needs fails when a listed job is missing from needs", () => {
    const needs = compiledAppNeeds();
    delete needs["check-a"];
    const result = evaluate(needs, {
      requiredJobs: compiledAppJobs,
      failClosed: "true",
      requireAllNeeds: "true",
    });
    assert.equal(result.ok, false);
    assert.match(result.rows.find((row) => row.job === "check-a").reason, /missing from needs/);
  });

  it("keeps partial required-jobs behavior when require-all-needs is off", () => {
    const result = evaluate(compiledAppNeeds({ extra: { result: "failure" } }), {
      requiredJobs: compiledAppJobs,
      failClosed: "true",
    });
    assert.equal(result.ok, true);
  });

  it("fail-closed mode can read needs results generically", () => {
    const result = evaluate(
      {
        build: { result: "success" },
        test: { result: "cancelled" },
      },
      { failClosed: "true" },
    );
    assert.equal(result.ok, false);
    assert.equal(result.rows.find((row) => row.job === "test").verdict, "FAIL");
  });
});
