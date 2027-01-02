"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { evaluate } = require("../actions/ci-gate/src/index");
const { countWork } = require("../actions/work-count/src/index");
const { makeCount, readWorkCount, loadWorkCounts } = require("../lib/counts");
const { parseJunitCounts } = require("../lib/junit");
const { parsePytestCounts } = require("../lib/runner-output");
const { runGate } = require("../lib/plants");
const { runFixtureChecks } = require("../tools/repo-gate-checks");

const ROOT = path.resolve(__dirname, "..");
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "v050-"));
const needs = {
  changes: { result: "success", outputs: { run_heavy: "true", docs_only: "false" } },
  docs: { result: "success" },
  test: { result: "success" },
};
const count = (executed, failed) =>
  makeCount("test", { source: "junit", executed, skipped: 0, failed, status: "counted" });

describe("wrapped commands keep failing exit codes", () => {
  for (const script of ["capture-test-output.sh", "run-selected-tests.sh"]) {
    for (const capture of [false, true]) {
      it(`${script} (capture=${capture})`, () => {
        const dir = tmp();
        const run = (command) =>
          spawnSync("bash", [path.join(ROOT, "tools", script)], {
            encoding: "utf8",
            env: { ...process.env, TEST_COMMAND: command, CI_RUNNER_OUTPUT_PATH: capture ? path.join(dir, "o.txt") : "" },
          }).status;
        assert.notEqual(run("false | cat"), 0);
        assert.notEqual(run("false; echo ok"), 0);
        assert.equal(run("exit 7"), 7);
        assert.equal(run("echo ok | cat"), 0);
        assert.equal(run("false || true"), 0);
      });
    }
  }

  it("capture-test-output.ps1 stops at the first failing native command", () => {
    const dir = tmp();
    const out = path.join(dir, "o.txt");
    const run = (command, capture) =>
      spawnSync("pwsh", ["-NoProfile", "-File", path.join(ROOT, "tools/capture-test-output.ps1")], {
        encoding: "utf8",
        env: { ...process.env, TEST_COMMAND: command, CI_RUNNER_OUTPUT_PATH: capture ? out : "" },
      }).status;
    const fail = 'node -e "console.log(1); process.exit(3)"';
    const pass = 'node -e "console.log(2)"';
    assert.equal(run(`${fail}; ${pass}`, true), 3);
    assert.match(fs.readFileSync(out, "utf8"), /1/);
    assert.equal(run(`${fail}\n${pass}`, false), 3);
    assert.equal(run(`${fail}; if ($LASTEXITCODE -ne 3) { exit 9 }; ${pass}`, true), 0);
  });

  it("planted-failure gates use strict shell flags", () => {
    assert.notEqual(runGate(ROOT, { command: "false | cat", shell: "bash" }).status, 0);
    assert.notEqual(runGate(ROOT, { command: "false; true", shell: "bash" }).status, 0);
  });
});

describe("gate rejects reports with failures", () => {
  for (const mode of ["off", "report", "enforce"]) {
    it(`fails in ${mode} mode, even when allowlisted`, () => {
      const result = evaluate(needs, {
        test: "t",
        zeroWorkGuard: mode,
        zeroWorkJobs: ["test"],
        workCounts: { test: count(5, 3) },
        allowJobs: [{ job: "test", reason: "r", expires: null }],
      });
      assert.equal(result.ok, false);
      assert.ok(result.rows.some((row) => row.reason.includes("report-failures")));
    });
  }

  it("reads the report_failures job output", () => {
    const withOutput = (value) => ({ ...needs, test: { result: "success", outputs: { report_failures: value } } });
    assert.equal(evaluate(withOutput("0"), { test: "t" }).ok, true);
    assert.equal(evaluate(withOutput("2"), { test: "t" }).ok, false);
    assert.equal(evaluate(withOutput("many"), { test: "t" }).ok, false);
  });

  it("finds failures hidden below a clean JUnit header", () => {
    const xml = '<testsuites tests="1"><testsuite tests="1"><testcase name="a"><failure/></testcase></testsuite></testsuites>';
    assert.equal(parseJunitCounts(xml).failed, 1);
    const noisy = '<testsuite tests="1"><testcase name="a"><system-out><![CDATA[<error/>]]></system-out></testcase></testsuite>';
    assert.equal(parseJunitCounts(noisy).failed, 0);
  });

  it("repo-gate fixture checks pass on the clean tree", () => {
    assert.equal(runFixtureChecks(), null);
  });
});

describe("work counting", () => {
  it("parses quiet, long, repeated, and error pytest summaries", () => {
    assert.equal(parsePytestCounts(".....\n5 passed in 0.12s\n").executed, 5);
    assert.equal(parsePytestCounts("=== 1 failed, 9 passed in 75.01s (0:01:15) ===").failed, 1);
    assert.equal(parsePytestCounts("=== 2 errors in 0.10s ===").failed, 2);
    const twice = parsePytestCounts("=== 3 passed in 0.1s ===\n=== 1 failed, 1 passed in 0.1s ===");
    assert.equal(twice.executed, 5);
    assert.equal(twice.failed, 1);
  });

  it("uses the caller file when captured output has no summary", () => {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, "o.txt"), "custom runner done\n");
    fs.writeFileSync(path.join(dir, "c.json"), '{"executed": 4, "failed": 1}');
    const got = readWorkCount({ job: "test", runnerOutputPath: path.join(dir, "o.txt"), callerPath: path.join(dir, "c.json") });
    assert.equal(got.source, "caller-file");
    assert.equal(got.failed, 1);
  });

  it("combines matrix legs and keeps an empty leg failing", () => {
    const dir = tmp();
    const leg = (id, doc) => {
      const caller = path.join(dir, `${id}.caller`);
      fs.writeFileSync(caller, JSON.stringify(doc));
      countWork({ job: "test", leg: id, callerPath: caller, outputPath: path.join(dir, `work-count-test-${id}.json`) });
    };
    leg("a", { executed: 2 });
    leg("b", { executed: 3, failed: 1 });
    assert.equal(loadWorkCounts(dir).test.executed, 5);
    assert.equal(loadWorkCounts(dir).test.failed, 1);
    leg("c", { executed: 0 });
    assert.equal(loadWorkCounts(dir).test.executed, 0);
    assert.equal(loadWorkCounts(dir).test.failed, 1);
  });
});
