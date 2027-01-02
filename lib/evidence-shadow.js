"use strict";

// Expresses a fast-gate run as obligations and evidence, so the verifier can
// be compared with the existing gate.

const ev = require("./evidence");

/**
 * @param {{
 *   needs: Record<string, { result?: string, outputs?: Record<string, unknown> }>,
 *   commands: { lint?: string, test?: string, build?: string, buildBeforeTest?: boolean },
 *   requireWork: boolean,
 *   workCounts: Record<string, { executed: number | null, failed: number | null, skipped: number | null }>,
 *   commit: string,
 *   run: string,
 *   attempt: number,
 *   now: number
 * }} input
 */
function shadowProof(input) {
  const { needs, commands } = input;
  const changes = (needs.changes && needs.changes.outputs) || {};
  const docsOnly = changes.run_heavy === "false" && changes.docs_only === "true";
  const testJob = commands.buildBeforeTest ? "test-after-build" : "test";
  const check = (/** @type {string} */ id, /** @type {string} */ command, /** @type {object} */ more = {}) => ({ id, kind: "check", runner: { adapter: "command", argv: [command] }, ...more });
  /** @type {object[]} */
  const obligations = [check("changes", "changes"), check("docs", "docs")];
  if (!docsOnly) {
    if (commands.lint) obligations.push(check("lint", commands.lint));
    if (commands.build) obligations.push(check("build", commands.build));
    if (commands.test) {
      obligations.push(check(testJob, commands.test, {
        kind: input.requireWork ? "test" : "check",
        needs: commands.buildBeforeTest && commands.build ? ["build"] : [],
      }));
    }
  }
  const plan = ev.buildPlan({ policy: ev.effectivePolicy(null, { policy: "ci/policy@1", obligations }), blobs: { commit: input.commit }, engine: "fast-gate" });
  const records = [];
  for (const task of plan.tasks) {
    const job = needs[task.obligation];
    if (!job || !job.result || job.result === "skipped") continue;
    const count = input.workCounts[task.obligation];
    const reported = Number((job.outputs || {}).report_failures || 0);
    const pass = job.result === "success";
    records.push({
      evidence: "ci/evidence@1",
      task_key: task.task_key,
      obligation: task.obligation,
      shard: task.shard,
      inputs_digest: task.inputs_digest,
      env_digest: task.env_digest,
      engine_digest: task.engine_digest,
      outcome: pass ? "pass" : "fail",
      exit_code: pass ? 0 : 1,
      counts: { executed: (count && count.executed) || 0, failed: Math.max((count && count.failed) || 0, reported), skipped: (count && count.skipped) || 0 },
      producer: { kind: "executor", run: input.run, attempt: input.attempt },
      created_at: new Date(input.now).toISOString(),
      signature: null,
    });
  }
  return ev.verify(plan, records, { run: input.run, now: input.now });
}

module.exports = { shadowProof };
