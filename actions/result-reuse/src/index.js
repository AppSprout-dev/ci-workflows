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

/**
 * @param {string} workdir
 * @param {Record<string, unknown>} report
 */
function writeReport(workdir, report) {
  const outputPath = path.resolve(workdir, "result-reuse.json");
  fs.writeFileSync(outputPath, `${JSON.stringify(report, null, 2)}\n`);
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
    workdir,
  );

  /**
   * @param {{ skip: boolean, outcome: string, reason: string, reused_from_run?: string, key?: string }} decision
   */
  const finish = (decision) => {
    core.setOutput("skip", decision.skip ? "true" : "false");
    core.setOutput("outcome", decision.outcome);
    core.setOutput("reason", decision.reason);
    if (decision.reused_from_run) {
      core.setOutput("reused-from-run", decision.reused_from_run);
    }
    if (decision.key) {
      core.setOutput("key", decision.key);
    }
    writeReport(workdir, {
      job: jobId,
      mode,
      outcome: decision.outcome,
      reason: decision.reason,
      skip: decision.skip,
      key: decision.key || "",
      reused_from_run: decision.reused_from_run || "",
      repository: process.env.GITHUB_REPOSITORY || "",
    });
  };

  if (!eligible.eligible) {
    finish({ skip: false, outcome: "ran", reason: eligible.reason });
    core.info(`result-reuse: ran; ${eligible.reason}`);
    return;
  }

  const repository = process.env.GITHUB_REPOSITORY || "";
  if (!repository) {
    finish({ skip: false, outcome: "ran", reason: "repository identity is missing" });
    core.info("result-reuse: ran; repository identity is missing");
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
    repository,
  });

  if (mode === "record") {
    if (fork) {
      finish({ skip: false, outcome: "ran", reason: "fork pull requests do not write reuse records", key: key.key });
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
        repository,
      },
      {
        junitPath: core.getInput("junit-path") || process.env.CI_JUNIT_PATH || "",
        workCountPath: core.getInput("work-count-path") || "",
      },
    );
    finish({ skip: false, outcome: "ran", reason: "recorded passing result", key: key.key });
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
      finish({ skip: false, outcome: "ran", reason: restored.reason, key: key.key });
      core.info(`result-reuse: ran; ${restored.reason}`);
      return;
    }
  }
  finish({
    skip: decision.skip,
    outcome: decision.outcome,
    reason: decision.reason,
    reused_from_run: decision.reused_from_run,
    key: key.key,
  });
  core.info(`result-reuse: ${decision.outcome}; ${decision.reason}`);
  await core.summary
    .addHeading("result-reuse", 2)
    .addList([`job: ${jobId}`, `outcome: ${decision.outcome}`, decision.reason])
    .write();
}

if (require.main === module) {
  run().catch((err) => {
    const workdir = core.getInput("working-directory") || ".";
    core.setOutput("skip", "false");
    core.setOutput("outcome", "ran");
    core.setOutput("reason", errorMessage(err));
    try {
      writeReport(workdir, {
        job: core.getInput("job-id") || "",
        mode: core.getInput("mode") || "lookup",
        outcome: "ran",
        reason: errorMessage(err),
        skip: false,
        key: "",
        reused_from_run: "",
        repository: process.env.GITHUB_REPOSITORY || "",
      });
    } catch {
      // The job still runs. A missing report cannot skip work.
    }
    core.info(`result-reuse: ran; ${errorMessage(err)}`);
  });
}

module.exports = { run };
