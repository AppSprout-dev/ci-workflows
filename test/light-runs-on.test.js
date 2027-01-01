"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { parseRunsOn, resolveJobRunsOn } = require("../lib/validate");

const ROOT = path.resolve(__dirname, "..");
const fastGate = fs.readFileSync(path.join(ROOT, ".github/workflows/fast-gate.yml"), "utf8");
const nightly = fs.readFileSync(path.join(ROOT, ".github/workflows/nightly.yml"), "utf8");

/**
 * @param {string} workflow
 * @param {string} job
 * @returns {string}
 */
function jobRunsOn(workflow, job) {
  const match = workflow.match(new RegExp(`\\n  ${job}:\\n(?:    .*\\n)*?    runs-on: (.*)`));
  assert.ok(match, `missing runs-on for ${job}`);
  return match[1];
}

describe("light-runs-on", () => {
  it("defaults to empty and accepts the same JSON labels as runs-on", () => {
    assert.match(fastGate, /light-runs-on:[\s\S]*default: ""/);
    assert.match(nightly, /light-runs-on:[\s\S]*default: ""/);
    assert.equal(parseRunsOn("", "light-runs-on"), null);
    assert.deepEqual(parseRunsOn('["self-hosted","linux","arm64"]', "light-runs-on"), [
      "self-hosted",
      "linux",
      "arm64",
    ]);
    assert.throws(() => parseRunsOn("ubuntu-latest", "light-runs-on"), /JSON array/);
  });

  it("falls back to runs-on when light-runs-on is empty", () => {
    assert.equal(
      resolveJobRunsOn({
        light: true,
        lightRunsOn: "",
        runsOn: '["ubuntu-latest"]',
        isPrivate: false,
      }),
      '["ubuntu-latest"]',
    );
    assert.equal(
      resolveJobRunsOn({
        light: true,
        lightRunsOn: "",
        runsOn: "",
        isPrivate: true,
      }),
      '["self-hosted"]',
    );
    assert.equal(
      resolveJobRunsOn({
        light: true,
        lightRunsOn: '["self-hosted","linux","arm64"]',
        runsOn: '["self-hosted","linux","x64"]',
        isPrivate: true,
      }),
      '["self-hosted","linux","arm64"]',
    );
    assert.equal(
      resolveJobRunsOn({
        light: false,
        lightRunsOn: '["self-hosted","linux","arm64"]',
        runsOn: '["self-hosted","linux","x64"]',
        isPrivate: true,
      }),
      '["self-hosted","linux","x64"]',
    );
  });

  it("puts only light jobs on light-runs-on", () => {
    assert.match(jobRunsOn(fastGate, "docs"), /inputs\.light-runs-on/);
    assert.match(jobRunsOn(fastGate, "ci-gate"), /inputs\.light-runs-on/);
    assert.match(jobRunsOn(fastGate, "ci-summary"), /inputs\.light-runs-on/);
    assert.match(jobRunsOn(fastGate, "changes"), /inputs\.static-check == 'off' && inputs\.light-runs-on/);
    assert.match(jobRunsOn(fastGate, "lint"), /inputs\.toolchains == '' && inputs\.light-runs-on/);
    assert.equal(jobRunsOn(fastGate, "test").includes("light-runs-on"), false);
    assert.equal(jobRunsOn(fastGate, "build").includes("light-runs-on"), false);
    assert.equal(jobRunsOn(fastGate, "test-after-build").includes("light-runs-on"), false);
    assert.match(jobRunsOn(nightly, "ci-summary"), /inputs\.light-runs-on/);
    assert.equal(jobRunsOn(nightly, "nightly").includes("light-runs-on"), false);
  });
});
