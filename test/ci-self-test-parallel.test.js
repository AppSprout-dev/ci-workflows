"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ci = fs.readFileSync(path.join(__dirname, "..", ".github/workflows/ci.yml"), "utf8");
const fastGate = fs.readFileSync(path.join(__dirname, "..", ".github/workflows/fast-gate.yml"), "utf8");

/**
 * @param {string} yaml
 * @param {string} job
 * @returns {string}
 */
function jobBlock(yaml, job) {
  const start = yaml.indexOf(`\n  ${job}:\n`);
  assert.notEqual(start, -1, `${job} is missing`);
  const rest = yaml.slice(start + 1);
  const next = rest.search(/\n  [A-Za-z0-9_-]+:\n/);
  return next === -1 ? rest : rest.slice(0, next);
}

describe("ci self-test parallelism", () => {
  it("does not serialize independent fast-gate self-tests", () => {
    const independent = [
      "fast-gate-self-test",
      "static-check-pass-self-test",
      "build-before-test-self-test",
      "history-self-test",
      "zero-work-report-self-test",
      "zero-work-off-self-test",
    ];
    for (const job of independent) {
      const block = jobBlock(ci, job);
      assert.match(block, /uses: \.\/\.github\/workflows\/fast-gate\.yml/);
      assert.doesNotMatch(block, /\n    needs:/);
      assert.match(block, /instance-id:/);
    }
    assert.doesNotMatch(jobBlock(ci, "zero-work-allow-self-test"), /\n    needs:/);
  });

  it("keeps assertion jobs dependent on the self-test they check", () => {
    assert.match(jobBlock(ci, "mixed-self-test-ran-heavy"), /needs: fast-gate-self-test/);
    assert.match(jobBlock(ci, "static-check-pass-ran-heavy"), /needs: static-check-pass-self-test/);
    assert.match(jobBlock(ci, "build-before-test-ran"), /needs: build-before-test-self-test/);
    assert.match(jobBlock(ci, "history-self-test-ran"), /needs: \[history-self-test, existing-baseline-self-test\]/);
    const results = jobBlock(ci, "zero-work-self-test-results");
    for (const job of [
      "zero-work-enforce-self-test",
      "zero-work-report-self-test",
      "zero-work-off-self-test",
      "zero-work-allow-self-test",
    ]) {
      assert.match(results, new RegExp(`- ${job}`));
    }
  });

  it("still requires every self-test in ci-gate", () => {
    const gate = jobBlock(ci, "ci-gate");
    for (const job of [
      "fast-gate-self-test",
      "mixed-self-test-ran-heavy",
      "static-check-pass-self-test",
      "static-check-pass-ran-heavy",
      "build-before-test-self-test",
      "build-before-test-ran",
      "history-self-test",
      "history-self-test-ran",
      "zero-work-enforce-self-test",
      "zero-work-report-self-test",
      "zero-work-off-self-test",
      "zero-work-allow-self-test",
      "zero-work-self-test-results",
      "planted-failures-self-test",
      "v04-fail-closed-self-test",
      "v041-fail-closed-self-test",
      "v042-report-mode-self-test",
    ]) {
      assert.match(gate, new RegExp(`- ${job}`));
    }
    assert.match(gate, /name: ci-gate/);
  });

  it("gives each reusable call its own concurrency and artifact namespace", () => {
    assert.match(fastGate, /instance-id:/);
    assert.match(fastGate, /inputs\.instance-id/);
    assert.match(fastGate, /ARTIFACT_PREFIX/);
    assert.match(fastGate, /CACHE_SCOPE/);
    assert.match(fastGate, /fast-gate-test-\$\{\{ env\.CACHE_SCOPE \}\}/);
    const ids = [...ci.matchAll(/instance-id: ([A-Za-z0-9_-]+)/g)].map((match) => match[1]);
    assert.equal(ids.length, 6);
    assert.equal(new Set(ids).size, ids.length);
  });
});
