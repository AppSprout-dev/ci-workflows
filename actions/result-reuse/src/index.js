"use strict";

const fs = require("node:fs");
const path = require("node:path");
const core = require("../../../lib/action");
const { errorMessage, InputError, isInputError } = require("../../../lib/errors");
const { parseEnum, parseResultReuse } = require("../../../lib/validate");
const { reportReuseLookup, scoreReuseMatch } = require("../../../lib/report-mode");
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
    throw new InputError("reuse config must be an object");
  }
  return raw;
}

/**
 * @param {string} workdir
 * @returns {Record<string, unknown>}
 */
function readExistingReport(workdir) {
  const outputPath = path.resolve(workdir, "result-reuse.json");
  if (!fs.existsSync(outputPath)) {
    return {};
  }
  try {
    const raw = JSON.parse(fs.readFileSync(outputPath, "utf8"));
    return raw && typeof raw === "object" ? raw : {};
  } catch {
    return {};
  }
}

/**
 * @param {string} workdir
 * @param {Record<string, unknown>} report
 */
function writeReport(workdir, report) {
  const outputPath = path.resolve(workdir, "result-reuse.json");
  fs.writeFileSync(outputPath, `${JSON.stringify(report, null, 2)}\n`);
}

/**
 * @param {string} workdir
 * @param {string} jobId
 */
async function verifyReport(workdir, jobId) {
  const existing = readExistingReport(workdir);
  const scored = scoreReuseMatch({
    would_reuse: Boolean(existing.would_reuse),
    real_result: core.getInput("job-result") || process.env.CI_JOB_RESULT || "",
  });
  const report = {
    ...existing,
    job: jobId || existing.job || "",
    reuse_mode: "report",
    skip: false,
    outcome: "ran",
    real_result: scored.real_result,
    reuse_would_have_been_correct: scored.reuse_would_have_been_correct,
  };
  writeReport(workdir, report);
  core.setOutput("skip", "false");
  core.setOutput("outcome", "ran");
  core.setOutput(
    "reuse-correct",
    scored.reuse_would_have_been_correct == null ? "" : String(scored.reuse_would_have_been_correct),
  );
  const matchLabel =
    scored.reuse_would_have_been_correct == null
      ? "not applicable"
      : scored.reuse_would_have_been_correct
        ? "yes"
        : "no";
  core.info(`result-reuse: report; real result ${scored.real_result}; reuse would have been correct: ${matchLabel}`);
  await core.summary
    .addHeading("result-reuse report", 2)
    .addList([
      `job: ${report.job}`,
      "reuse_mode: report",
      `would-reuse: ${existing.would_reuse ? "yes" : "no"}`,
      existing.reused_from_run ? `source run: ${existing.reused_from_run}` : "source run: none",
      `real result: ${scored.real_result}`,
      `reuse would have been correct: ${matchLabel}`,
      "report mode never skips a job",
    ])
    .write();
}

async function run() {
  const mode = parseEnum(core.getInput("mode"), "mode", ["lookup", "record", "verify"], "lookup");
  const workdir = core.getInput("working-directory") || ".";
  const jobId = core.getInput("job-id", { required: true });
  const reuseMode = parseResultReuse(core.getInput("reuse-mode") || "report");
  if (reuseMode === "off") {
    const reason = "result-reuse is off";
    core.setOutput("skip", "false");
    core.setOutput("outcome", "ran");
    core.setOutput("reason", reason);
    writeReport(workdir, {
      job: jobId,
      mode,
      reuse_mode: "off",
      outcome: "ran",
      reason,
      skip: false,
      key: "",
      reused_from_run: "",
      would_reuse: false,
      prediction: "",
      recorded: false,
      repository: process.env.GITHUB_REPOSITORY || "",
    });
    core.info(`result-reuse: ran; ${reason}`);
    return;
  }
  if (mode === "verify") {
    await verifyReport(workdir, jobId);
    return;
  }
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
   * @param {{ skip: boolean, outcome: string, reason: string, reused_from_run?: string, key?: string, would_reuse?: boolean, prediction?: string, reuse_mode?: string }} decision
   */
  const finish = (decision) => {
    const reportMode = reuseMode === "report" && mode === "lookup";
    const skip = reportMode ? false : decision.skip;
    core.setOutput("skip", skip ? "true" : "false");
    core.setOutput("outcome", reportMode ? "ran" : decision.outcome);
    core.setOutput("reason", decision.reason);
    if (decision.reused_from_run) {
      core.setOutput("reused-from-run", decision.reused_from_run);
    }
    if (decision.key) {
      core.setOutput("key", decision.key);
    }
    const existing = mode === "record" ? readExistingReport(workdir) : {};
    writeReport(workdir, {
      ...existing,
      job: jobId,
      mode,
      reuse_mode: reuseMode,
      outcome: reportMode ? "ran" : mode === "record" && existing.outcome ? existing.outcome : decision.outcome,
      reason: mode === "record" && existing.reason ? existing.reason : decision.reason,
      skip: mode === "record" ? false : skip,
      key: decision.key || existing.key || "",
      reused_from_run: decision.reused_from_run || existing.reused_from_run || "",
      would_reuse: reportMode
        ? Boolean(decision.would_reuse)
        : existing.would_reuse != null
          ? Boolean(existing.would_reuse)
          : decision.skip,
      prediction:
        reportMode
          ? decision.prediction || (decision.would_reuse ? "would-reuse" : "would-run")
          : existing.prediction || "",
      recorded: mode === "record" ? true : Boolean(existing.recorded),
      repository: process.env.GITHUB_REPOSITORY || "",
    });
  };

  if (!eligible.eligible) {
    const ran = { skip: false, outcome: "ran", reason: eligible.reason };
    finish(reuseMode === "report" && mode === "lookup" ? { ...ran, ...reportReuseLookup(ran) } : ran);
    core.info(`result-reuse: ran; ${eligible.reason}`);
    return;
  }

  const repository = process.env.GITHUB_REPOSITORY || "";
  if (!repository) {
    const ran = { skip: false, outcome: "ran", reason: "repository identity is missing" };
    finish(reuseMode === "report" && mode === "lookup" ? { ...ran, ...reportReuseLookup(ran) } : ran);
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
  if (reuseMode === "report") {
    const reported = reportReuseLookup(decision);
    finish({ ...reported, key: key.key });
    core.info(`result-reuse: ${reported.prediction}; ${reported.reason}`);
    await core.summary
      .addHeading("result-reuse", 2)
      .addList([
        `job: ${jobId}`,
        "reuse_mode: report",
        `prediction: ${reported.prediction}`,
        reported.reused_from_run ? `source run: ${reported.reused_from_run}` : "source run: none",
        reported.reason,
        "report mode never skips a job",
      ])
      .write();
    return;
  }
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
    if (isInputError(err)) {
      core.setFailed(errorMessage(err));
    }
    core.info(`result-reuse: ran; ${errorMessage(err)}`);
  });
}

module.exports = { run };
