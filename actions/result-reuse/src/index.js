"use strict";

const fs = require("node:fs");
const path = require("node:path");
const core = require("../../../lib/action");
const { errorMessage } = require("../../../lib/errors");
const {
  computeReuseKey,
  reuseDecision,
  inspectRecord,
  saveSuccess,
  restoreSuccess,
  reuseEligibility,
  isForkPullRequest,
} = require("../../../lib/result-reuse");

/**
 * @param {string} filePath
 */
function readReuseConfig(filePath) {
  if (!filePath || !fs.existsSync(filePath)) {
    return { jobs: {} };
  }
  const raw = JSON.parse(fs.readFileSync(filePath, "utf8"));
  if (!raw || typeof raw !== "object") {
    throw new Error("reuse config must be an object");
  }
  return raw;
}

async function run() {
  const mode = core.getInput("mode") || "lookup";
  const workdir = core.getInput("working-directory") || ".";
  const jobId = core.getInput("job-id", { required: true });
  const command = core.getInput("command") || "";
  const configPath = core.getInput("config") || ".ci/reuse.json";
  const recordDir =
    core.getInput("record-dir") ||
    path.join(process.env.CI_RUNNER_CACHE_ROOT || process.env.RUNNER_TEMP || ".", "result-reuse");
  const workflowPath = core.getInput("workflow-path") || ".github/workflows/fast-gate.yml";
  const extraRaw = core.getInput("extra-json") || "";
  /** @type {Record<string, unknown>} */
  let extra = {};
  if (extraRaw) {
    extra = JSON.parse(extraRaw);
  }
  const config = readReuseConfig(path.resolve(workdir, configPath));
  const job = (config.jobs && config.jobs[jobId]) || { inputs: [] };
  const fork = isForkPullRequest(process.env.GITHUB_EVENT_NAME || "", process.env);
  const eligible = reuseEligibility(
    jobId,
    {
      kind: core.getInput("kind") || jobId,
      nondeterministic: Boolean(job.nondeterministic),
      inputs: job.inputs || [],
    },
    fork,
  );

  if (!eligible.eligible) {
    core.setOutput("skip", "false");
    core.setOutput("outcome", "ran");
    core.setOutput("reason", eligible.reason);
    core.info(`result-reuse: ran; ${eligible.reason}`);
    return;
  }

  const key = computeReuseKey({
    jobId,
    command,
    args: Array.isArray(job.args) ? job.args : [],
    inputs: job.inputs,
    workdir,
    reuseConfigPath: configPath,
    workflowPath,
    ciWorkflowsSha: core.getInput("ci-workflows-sha") || process.env.GITHUB_SHA || "",
    envNames: Array.isArray(job.env) ? job.env : [],
    extra,
  });
  core.setOutput("key", key.key);

  if (mode === "record") {
    if (fork) {
      core.info("result-reuse: fork pull requests do not write reuse records");
      return;
    }
    saveSuccess(
      recordDir,
      {
        key: key.key,
        result: "success",
        run_id: process.env.GITHUB_RUN_ID || "local",
        run_attempt: Number(process.env.GITHUB_RUN_ATTEMPT || "1"),
        commit: process.env.GITHUB_SHA || "",
        event: process.env.GITHUB_EVENT_NAME || "",
        ref: process.env.GITHUB_REF || "",
        created: new Date().toISOString(),
      },
      {
        junitPath: core.getInput("junit-path") || process.env.CI_JUNIT_PATH || "",
        workCountPath: core.getInput("work-count-path") || "",
      },
    );
    core.setOutput("skip", "false");
    core.setOutput("outcome", "ran");
    core.setOutput("reason", "recorded passing result");
    core.info(`result-reuse: recorded ${key.key}`);
    return;
  }

  const inspected = inspectRecord(recordDir, key.key);
  const decision = reuseDecision({
    eligible: true,
    reason: eligible.reason,
    record: inspected.record,
    fork,
    tampered: inspected.tampered,
  });
  if (decision.skip) {
    const restored = restoreSuccess(recordDir, key.key, {
      junitPath: core.getInput("junit-path") || process.env.CI_JUNIT_PATH || "",
      workCountPath: core.getInput("work-count-path") || "",
    });
    if (!restored.ok) {
      core.setOutput("skip", "false");
      core.setOutput("outcome", "ran");
      core.setOutput("reason", restored.reason);
      core.info(`result-reuse: ran; ${restored.reason}`);
      return;
    }
  }
  core.setOutput("skip", decision.skip ? "true" : "false");
  core.setOutput("outcome", decision.outcome);
  core.setOutput("reason", decision.reason);
  if (decision.reused_from_run) {
    core.setOutput("reused-from-run", decision.reused_from_run);
  }
  core.info(`result-reuse: ${decision.outcome}; ${decision.reason}`);
  await core.summary
    .addHeading("result-reuse", 2)
    .addList([`job: ${jobId}`, `outcome: ${decision.outcome}`, decision.reason])
    .write();
}

if (require.main === module) {
  run().catch((err) => {
    core.setOutput("skip", "false");
    core.setOutput("outcome", "ran");
    core.setOutput("reason", errorMessage(err));
    core.info(`result-reuse: ran; ${errorMessage(err)}`);
  });
}

module.exports = { run };
