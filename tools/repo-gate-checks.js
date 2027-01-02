"use strict";

// Fast fixture checks that run before the full suite, so plants aimed at them
// fail without rerunning every test.

const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { evaluate } = require("../actions/ci-gate/src/index");
const { makeCount } = require("../lib/counts");

const { parseNumber } = require("../actions/perf-gate/src/index");

const { parseCanonical, parseTestSelect } = require("../lib/validate");

const ROOT = path.resolve(__dirname, "..");

const greenNeeds = {
  changes: { result: "success", outputs: { run_heavy: "true", docs_only: "false" } },
  docs: { result: "success" },
  test: { result: "success" },
};

/** @type {{ rule: string, run: (doc: any) => string }[]} */
const checks = [
  {
    rule: "wrapper-exit-status",
    run: (doc) => {
      const ran = spawnSync("bash", [path.join(ROOT, "tools/capture-test-output.sh")], {
        cwd: ROOT,
        encoding: "utf8",
        env: { ...process.env, TEST_COMMAND: doc.wrapped_command, CI_RUNNER_OUTPUT_PATH: "" },
      });
      return ran.status === 0 ? "" : `wrapped command exited ${ran.status}`;
    },
  },
  {
    rule: "report-failures",
    run: (doc) => {
      const gate = evaluate(greenNeeds, {
        test: "test",
        workCounts: {
          test: makeCount("test", { source: "junit", executed: 5, skipped: 0, failed: doc.reported_failures, status: "counted" }),
        },
      });
      return gate.ok ? "" : "a successful job reported failed tests";
    },
  },
  {
    rule: "perf-sample",
    run: (doc) => {
      parseNumber(JSON.stringify({ median_ms: doc.perf_sample }));
      return "";
    },
  },
  {
    rule: "unknown-job",
    run: (doc) => {
      const gate = evaluate({ ...greenNeeds, custom: { result: doc.custom_job_result } }, { test: "test" });
      return gate.ok ? "" : "a failed custom job reached the default gate";
    },
  },
  {
    rule: "canonical-mode",
    run: (doc) => {
      parseCanonical(doc.mode_input, "test-select", parseTestSelect);
      return "";
    },
  },
];

/**
 * @returns {{ rule: string, message: string } | null}
 */
function runFixtureChecks() {
  const doc = JSON.parse(fs.readFileSync(path.join(ROOT, "fixtures/repo-gate/v050.json"), "utf8"));
  for (const check of checks) {
    let problem;
    try {
      problem = check.run(doc);
    } catch (err) {
      problem = err instanceof Error ? err.message : String(err);
    }
    if (problem) {
      return { rule: check.rule, message: `${check.rule}: ${problem}` };
    }
  }
  return null;
}

module.exports = { runFixtureChecks };
