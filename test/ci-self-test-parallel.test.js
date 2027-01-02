"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const scenarios = require("./fixtures/coverage/fast-gate-scenarios.json");
const manifest = require("../.github/ci-coverage.json");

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


const original = [
  "fast-gate-self-test",
  "static-check-pass-self-test",
  "build-before-test-self-test",
  "history-self-test",
  "zero-work-report-self-test",
  "zero-work-off-self-test",
];

describe("ci self-test parallelism", () => {
  it("does not serialize independent fast-gate self-tests", () => {
    for (const job of original) {
      assert.ok(scenarios[job]["instance-id"], `${job} is replayed`);
      const block = jobBlock(ci, manifest.coverage[job].live);
      assert.match(block, /uses: \.\/\.github\/workflows\/fast-gate\.yml/);
      assert.match(block, /\n    needs: verified\n/);
      assert.match(block, /instance-id:/);
    }
    assert.match(jobBlock(ci, "self-tests"), /\n    needs: verified\n/);
  });

  it("keeps assertion jobs dependent on the self-test they check", () => {
    const results = jobBlock(ci, "self-test-results");
    for (const job of ["self-tests", ...original.map((o) => manifest.coverage[o].live)]) {
      assert.ok(results.includes(job), job);
    }
  });

  it("still requires every self-test in ci-gate", () => {
    const gate = jobBlock(ci, "ci-gate");
    for (const job of [
      ...original,
      "mixed-self-test-ran-heavy",
      "static-check-pass-ran-heavy",
      "build-before-test-ran",
      "history-self-test-ran",
      "zero-work-enforce-self-test",
      "zero-work-allow-self-test",
      "zero-work-self-test-results",
      "planted-failures-self-test",
      "v04-fail-closed-self-test",
      "v041-fail-closed-self-test",
      "v042-report-mode-self-test",
    ]) {
      const entry = manifest.coverage[job];
      const hosts = entry.live ? [entry.live] : Object.values(entry.steps).map((s) => s.job);
      assert.ok(hosts.length > 0);
      for (const host of hosts) assert.match(gate, new RegExp(`- ${host}\n`));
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
    assert.equal(ids.length, 2);
    assert.equal(new Set(ids).size, ids.length);
    const replayed = Object.values(scenarios).map((s) => s["instance-id"]);
    assert.equal(new Set(replayed).size, 6);
  });
});
