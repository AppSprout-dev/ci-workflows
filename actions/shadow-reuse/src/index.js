"use strict";

const fs = require("node:fs");
const path = require("node:path");
const core = require("../../../lib/action");
const { errorMessage } = require("../../../lib/errors");
const {
  eligibility,
  shadowDecision,
  configChanged,
} = require("../../../lib/reuse");
const { computeReuseKey, jobKeyOptions, engineIdentity, DEFAULT_WORKFLOW } = require("../../../lib/result-reuse");
const { trustFor, findRecord, isForeignRun } = require("../../../lib/reuse-store");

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
  const workdir = core.getInput("working-directory") || ".";
  const jobId = core.getInput("job-id", { required: true });
  const command = core.getInput("command") || "";
  const configPath = core.getInput("config") || ".ci/reuse.json";
  const recordDir = core.getInput("record-dir") || path.join(process.env.CI_RUNNER_CACHE_ROOT || process.env.RUNNER_TEMP || ".", "result-reuse");
  const workflowPath = core.getInput("workflow-path") || DEFAULT_WORKFLOW;
  const baseSha = core.getInput("base-sha") || "";
  const kind = core.getInput("kind") || jobId;
  const extraRaw = core.getInput("extra-json") || "";
  try {
    /** @type {Record<string, unknown>} */
    let extra = {};
    if (extraRaw) {
      extra = JSON.parse(extraRaw);
    }
    const config = readReuseConfig(path.resolve(workdir, configPath));
    const job = (config.jobs && config.jobs[jobId]) || { inputs: [] };
    const eligible = eligibility(jobId, {
      kind,
      nondeterministic: Boolean(job.nondeterministic),
      inputs: job.inputs || [],
      fork: String(process.env.GITHUB_EVENT_NAME || "") === "pull_request" && Boolean(job.fork) || isForeignRun(process.env),
    });
    let decision = { prediction: "would-run", reason: eligible.reason, skip: false };
    if (eligible.eligible) {
      const options = jobKeyOptions(job);
      const key = computeReuseKey({
        jobId,
        command,
        args: options.args,
        inputs: options.inputs,
        exclude: options.exclude,
        workdir,
        reuseConfigPath: configPath,
        workflowPath,
        ciWorkflowsSha: core.getInput("ci-workflows-sha") || engineIdentity(__dirname),
        envNames: options.envNames,
        extra,
      });
      const { record } = findRecord(
        {
          root: recordDir,
          repository: String(process.env.GITHUB_REPOSITORY || ""),
          trust: trustFor(process.env, core.getInput("integration-branch")),
          hmacKey: core.getInput("hmac-key"),
          maxAgeHours: options.maxAgeHours,
        },
        key.key,
      );
      const changed = configChanged(workdir, baseSha, [configPath, workflowPath, ...Object.keys(key.payload.inputs)]);
      decision = shadowDecision({
        eligible: true,
        reason: eligible.reason,
        record,
        configChanged: changed,
      });
      core.setOutput("key", key.key);
    }
    core.setOutput("prediction", decision.prediction);
    core.setOutput("skip", "false");
    core.info(`shadow-reuse: ${decision.prediction}; ${decision.reason}; job still runs in full`);
    await core.summary
      .addHeading("shadow-reuse", 2)
      .addList([
        `job: ${jobId}`,
        `prediction: ${decision.prediction}`,
        decision.reason,
        "shadow mode never skips or changes the job result",
      ])
      .write();
  } catch (err) {
    core.setOutput("prediction", "would-run");
    core.setOutput("skip", "false");
    core.info(`shadow-reuse: would-run; ${errorMessage(err)}; job still runs in full`);
  }
}

if (require.main === module) {
  run().catch((err) => {
    core.info(`shadow-reuse: would-run; ${errorMessage(err)}; job still runs in full`);
  });
}

module.exports = { run };
