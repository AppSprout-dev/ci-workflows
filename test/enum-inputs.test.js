"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { parseEnum, parseResultReuse, parseTestSelect, parseZeroWorkGuard, parseStaticCheck } = require("../lib/validate");
const { parseRunnerOutput } = require("../lib/runner-output");
const { runStaticCheck } = require("../actions/static-check/src/run");
const { assertForwardMove, currentV0Release } = require("../tools/move-v0");

const ROOT = path.resolve(__dirname, "..");

/**
 * @param {string} script
 * @param {NodeJS.ProcessEnv} env
 */
function runAction(script, env) {
  return spawnSync(process.execPath, [path.join(ROOT, script)], {
    encoding: "utf8",
    env: { ...process.env, ...env },
  });
}

describe("enum inputs fail closed", () => {
  it("rejects unknown reuse, select, and zero-work modes", () => {
    assert.throws(() => parseResultReuse("shadow"), /result-reuse must be off, enforce, or report/);
    assert.throws(() => parseTestSelect("on"), /test-select must be off, enforce, or report/);
    assert.throws(() => parseZeroWorkGuard("yes"), /zero-work-guard must be off, enforce, or report/);
    assert.throws(() => parseStaticCheck("shadow"), /static-check must be off, enforce, or report/);
    assert.throws(() => parseEnum("lokup", "mode", ["lookup", "record", "verify"], "lookup"), /mode must be lookup, record, verify/);
  });

  it("does not treat an unknown result-reuse mode as a real lookup", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "enum-reuse-"));
    const output = path.join(dir, "out");
    fs.writeFileSync(output, "");
    const ran = runAction("actions/result-reuse/src/index.js", {
      GITHUB_OUTPUT: output,
      "INPUT_JOB-ID": "test",
      INPUT_MODE: "lokup",
      "INPUT_REUSE-MODE": "enforce",
      "INPUT_WORKING-DIRECTORY": dir,
    });
    assert.notEqual(ran.status, 0);
    assert.match(`${ran.stdout}\n${ran.stderr}`, /mode must be lookup, record, verify/);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("fails an unknown result-reuse reuse-mode instead of looking up", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "enum-reuse-mode-"));
    const ran = runAction("actions/result-reuse/src/index.js", {
      "INPUT_JOB-ID": "test",
      INPUT_MODE: "lookup",
      "INPUT_REUSE-MODE": "shadow",
      "INPUT_WORKING-DIRECTORY": dir,
    });
    assert.notEqual(ran.status, 0);
    assert.match(`${ran.stdout}\n${ran.stderr}`, /result-reuse must be off, enforce, or report/);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("fails unknown test-select mode and phase values", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "enum-select-"));
    const mode = runAction("actions/test-select/src/index.js", {
      "INPUT_WORKING-DIRECTORY": dir,
      "INPUT_SELECT-MODE": "on",
    });
    assert.notEqual(mode.status, 0);
    assert.match(`${mode.stdout}\n${mode.stderr}`, /test-select must be off, enforce, or report/);
    const phase = runAction("actions/test-select/src/index.js", {
      "INPUT_WORKING-DIRECTORY": dir,
      "INPUT_SELECT-MODE": "enforce",
      INPUT_PHASE: "scoree",
    });
    assert.notEqual(phase.status, 0);
    assert.match(`${phase.stdout}\n${phase.stderr}`, /phase must be select, score/);
    const scoreMode = runAction("actions/test-select/src/index.js", {
      "INPUT_WORKING-DIRECTORY": dir,
      "INPUT_SELECT-MODE": "on",
      INPUT_PHASE: "score",
    });
    assert.notEqual(scoreMode.status, 0);
    assert.match(`${scoreMode.stdout}\n${scoreMode.stderr}`, /test-select must be off, enforce, or report/);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("fails unknown static-check mode, scope, and stage values", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "enum-static-"));
    fs.mkdirSync(path.join(dir, ".ci"));
    fs.writeFileSync(path.join(dir, ".ci/static-check.json"), `${JSON.stringify({ version: 1, languages: {} })}\n`);
    await assert.rejects(
      () => runStaticCheck({ workdir: dir, configPath: ".ci/static-check.json", mode: "shadow", scope: "all", stage: "fast", baseSha: "", local: true }),
      /mode must be enforce\|report/,
    );
    await assert.rejects(
      () => runStaticCheck({ workdir: dir, configPath: ".ci/static-check.json", mode: "enforce", scope: "diff", stage: "fast", baseSha: "", local: true }),
      /scope must be all\|changed/,
    );
    await assert.rejects(
      () => runStaticCheck({ workdir: dir, configPath: ".ci/static-check.json", mode: "enforce", scope: "all", stage: "slow", baseSha: "", local: true }),
      /stage must be auto\|fast\|build\|all/,
    );
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("fails unknown zero-work-guard values in ci-gate and ci-summary", () => {
    const gate = runAction("actions/ci-gate/src/index.js", {
      "INPUT_NEEDS-JSON": "{}",
      "INPUT_ZERO-WORK-GUARD": "yes",
    });
    assert.notEqual(gate.status, 0);
    assert.match(`${gate.stdout}\n${gate.stderr}`, /zero-work-guard must be off, enforce, or report/);
    const summary = runAction("actions/ci-summary/src/index.js", {
      "INPUT_NEEDS-JSON": "{}",
      "INPUT_ZERO-WORK-GUARD": "yes",
    });
    assert.notEqual(summary.status, 0);
    assert.match(`${summary.stdout}\n${summary.stderr}`, /zero-work-guard must be off, enforce, or report/);
  });

  it("fails unknown validate-inputs enum values", () => {
    const ran = runAction("actions/validate-inputs/src/index.js", {
      "INPUT_CHECK-RESULT-REUSE": "true",
      "INPUT_RESULT-REUSE": "shadow",
      "INPUT_CHECK-TEST-SELECT": "true",
      "INPUT_TEST-SELECT": "on",
      "INPUT_CHECK-ZERO-WORK-GUARD": "true",
      "INPUT_ZERO-WORK-GUARD": "yes",
      "INPUT_CHECK-STATIC-CHECK": "true",
      "INPUT_STATIC-CHECK": "shadow",
    });
    assert.notEqual(ran.status, 0);
    assert.match(`${ran.stdout}\n${ran.stderr}`, /must be off, enforce, or report/);
    const parallel = runAction("actions/validate-inputs/src/index.js", {
      INPUT_PARALLEL: "ture",
    });
    assert.notEqual(parallel.status, 0);
    assert.match(`${parallel.stdout}\n${parallel.stderr}`, /parallel must be true or false/);
  });

  it("fails unknown work-count kind and runner-kind values", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "enum-count-"));
    const kind = runAction("actions/work-count/src/index.js", {
      INPUT_JOB: "test",
      INPUT_KIND: "file",
      "INPUT_OUTPUT-PATH": path.join(dir, "work-count-test.json"),
    });
    assert.notEqual(kind.status, 0);
    assert.match(`${kind.stdout}\n${kind.stderr}`, /kind must be tests, files/);
    const runner = runAction("actions/work-count/src/index.js", {
      INPUT_JOB: "test",
      "INPUT_RUNNER-KIND": "rust",
      "INPUT_OUTPUT-PATH": path.join(dir, "work-count-test.json"),
    });
    assert.notEqual(runner.status, 0);
    assert.match(`${runner.stdout}\n${runner.stderr}`, /runner-kind must be cargo, pytest/);
    assert.throws(() => parseRunnerOutput("nope", "rust"), /runner-kind must be cargo, pytest, or empty/);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe("v0 moves forward only", () => {
  it("allows a higher or equal release and refuses a lower one", () => {
    assert.deepEqual(assertForwardMove("v0.4.2", "v0.4.3"), { from: "v0.4.2", to: "v0.4.3" });
    assert.deepEqual(assertForwardMove("v0.4.3", "v0.4.3"), { from: "v0.4.3", to: "v0.4.3" });
    assert.throws(() => assertForwardMove("v0.4.3", "v0.4.2"), /refusing to move v0 from v0.4.3 to lower release v0.4.2/);
    const refused = spawnSync(process.execPath, [path.join(ROOT, "tools/move-v0.js"), "v0.4.1"], {
      encoding: "utf8",
      env: { ...process.env, CURRENT_V0_RELEASE: "v0.4.2" },
    });
    assert.notEqual(refused.status, 0);
    assert.match(refused.stderr, /lower release v0.4.1/);
  });

  it("resolves v0 to the release tag on that commit", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "v0-checkout-"));
    const shallow = path.join(dir, "shallow");
    const cloned = spawnSync(
      "git",
      ["clone", "--depth", "1", "--no-tags", `file://${ROOT}`, shallow],
      { encoding: "utf8" },
    );
    assert.equal(cloned.status, 0, cloned.stderr || cloned.stdout);
    assert.equal(
      spawnSync("git", ["rev-parse", "--is-shallow-repository"], { cwd: shallow, encoding: "utf8" }).stdout.trim(),
      "true",
    );
    assert.equal(spawnSync("git", ["tag"], { cwd: shallow, encoding: "utf8" }).stdout.trim(), "");
    assert.notEqual(
      spawnSync("git", ["rev-parse", "--verify", "v0^{commit}"], { cwd: shallow, encoding: "utf8" }).status,
      0,
    );
    const current = currentV0Release(shallow);
    assert.match(current, /^v\d+\.\d+\.\d+$/);
    assert.equal(
      spawnSync("git", ["rev-parse", "--verify", "v0^{commit}"], { cwd: shallow, encoding: "utf8" }).status,
      0,
    );
    const refused = spawnSync(process.execPath, [path.join(ROOT, "tools/move-v0.js"), "v0.0.0"], {
      encoding: "utf8",
      cwd: shallow,
      env: { ...process.env, CURRENT_V0_RELEASE: "" },
    });
    assert.notEqual(refused.status, 0);
    assert.match(refused.stderr, /lower release v0.0.0/);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
