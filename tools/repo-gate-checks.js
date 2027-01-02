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

const os = require("node:os");
const { trustFor, saveRecord, findRecord } = require("../lib/reuse-store");

const { aggregate } = require("../lib/escape-ledger");

const coverage = require("./coverage-gate");

const evidence = require("../lib/evidence");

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
  {
    rule: "reuse-trust",
    run: (doc) => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), "repo-gate-reuse-"));
      try {
        const ref = doc.reuse_writer_event === "push" ? "refs/heads/main" : "refs/pull/1/merge";
        const writer = trustFor({ GITHUB_EVENT_NAME: doc.reuse_writer_event, GITHUB_REF: ref });
        saveRecord({ root, repository: "o/r", trust: writer }, { key: "k", run_id: "1", run_attempt: 1, commit: "c" }, {});
        const reader = trustFor({ GITHUB_EVENT_NAME: "push", GITHUB_REF: "refs/heads/main" });
        return findRecord({ root, repository: "o/r", trust: reader }, "k").record ? "" : "record is not trusted on the default branch";
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
      }
    },
  },
  {
    rule: "escape-rate",
    run: (doc) => {
      const entries = Array.from({ length: 100 }, (_, i) => ({ id: String(i), at: "", outcome: i < doc.escape_count ? /** @type {const} */ ("escaped") : /** @type {const} */ ("caught") }));
      return aggregate(entries, 0.05).within_limit ? "" : "escape bound is above 5%";
    },
  },
  {
    rule: "cargo-slot",
    run: (doc) => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), "repo-gate-cache-"));
      try {
        const ran = spawnSync("bash", [path.join(ROOT, "actions/runner-env/setup.sh")], {
          cwd: root,
          encoding: "utf8",
          env: { PATH: process.env.PATH, HOME: root, RUNNER_NAME: "gate", INPUT_FORCE_ISOLATION: "true", INPUT_CACHE_ROOT: root, INPUT_CARGO_SLOT: doc.cargo_slot },
        });
        return ran.status === 0 ? "" : `runner-env rejected cargo-slot: ${ran.stderr.trim()}`;
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
      }
    },
  },
  {
    rule: "coverage-manifest",
    run: (doc) => {
      const ctx = coverage.load();
      if (doc.dropped_check) {
        ctx.ci.jobs["self-tests"].steps.pop();
      }
      return coverage.checkManifest(ctx).join("; ");
    },
  },
  {
    rule: "evidence-verifier",
    run: (doc) => {
      const policy = evidence.effectivePolicy(null, { policy: "ci/policy@1", obligations: [{ id: "unit", kind: "test", runner: { adapter: "command", argv: ["t"] } }] });
      const plan = evidence.buildPlan({ policy, blobs: { a: "1" }, engine: "e" });
      const now = Date.now();
      const t = plan.tasks[0];
      const proof = evidence.verify(plan, [{
        evidence: "ci/evidence@1", task_key: t.task_key, obligation: t.obligation, shard: t.shard,
        inputs_digest: t.inputs_digest, env_digest: t.env_digest, engine_digest: t.engine_digest,
        outcome: "pass", exit_code: 0, counts: { executed: 1, failed: 0, skipped: 0 },
        producer: { kind: doc.evidence_producer, run: "r", attempt: 1 }, created_at: new Date(now).toISOString(),
      }], { run: "r", now });
      return proof.verdict === "pass" ? "" : proof.missing[0].reason;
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
