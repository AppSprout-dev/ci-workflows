"use strict";

const fs = require("node:fs");
const path = require("node:path");
const core = require("../../../lib/action");
const { writeJson } = require("../../../lib/io");
const { errorMessage } = require("../../../lib/errors");
const { readWorkCount } = require("../../../lib/counts");
const { parseEnum } = require("../../../lib/validate");

/**
 * @param {unknown} value
 * @returns {string}
 */
function textOf(value) {
  return value == null ? "" : String(value).trim();
}

/**
 * @param {string} filePath
 */
function removeIfPresent(filePath) {
  if (!filePath) {
    return;
  }
  if (fs.existsSync(filePath)) {
    fs.rmSync(filePath, { force: true });
  }
}

/**
 * @param {{
 *   job: string,
 *   junitPath?: string,
 *   trxPath?: string,
 *   runnerOutputPath?: string,
 *   callerPath?: string,
 *   outputPath?: string
 * }} input
 * @returns {string[]}
 */
function stalePaths(input) {
  const job = textOf(input.job) || "job";
  const outputPath = textOf(input.outputPath) || `work-count-${job}.json`;
  return [
    textOf(input.junitPath),
    textOf(input.trxPath),
    textOf(input.runnerOutputPath),
    textOf(input.callerPath),
    outputPath,
  ].filter(Boolean);
}

/**
 * @param {{
 *   job: string,
 *   junitPath?: string,
 *   trxPath?: string,
 *   runnerOutputPath?: string,
 *   callerPath?: string,
 *   outputPath?: string
 * }} input
 * @returns {string[]}
 */
function cleanStaleReports(input) {
  const removed = [];
  for (const filePath of stalePaths(input)) {
    if (fs.existsSync(filePath)) {
      removeIfPresent(filePath);
      removed.push(filePath);
    }
  }
  return removed;
}

/**
 * @param {{
 *   job: string,
 *   kind?: string,
 *   junitPath?: string,
 *   trxPath?: string,
 *   runnerOutputPath?: string,
 *   runnerKind?: string,
 *   callerPath?: string,
 *   outputPath?: string,
 *   leg?: string
 * }} input
 */
function countWork(input) {
  const job = textOf(input.job);
  if (!job) {
    throw new Error("job is required");
  }
  const kindLabel = parseEnum(input.kind, "kind", ["tests", "files"], "tests");
  const kind = kindLabel === "files" ? "files" : "tests";
  const count = readWorkCount({
    job,
    kind,
    junitPath: textOf(input.junitPath),
    trxPath: textOf(input.trxPath),
    runnerOutputPath: textOf(input.runnerOutputPath),
    runnerKind: textOf(input.runnerKind),
    callerPath: textOf(input.callerPath),
  });
  const leg = textOf(input.leg);
  if (leg) {
    if (!/^[A-Za-z0-9_.-]+$/.test(leg)) {
      throw new Error(`leg must contain only letters, digits, '.', '_' or '-'; got ${JSON.stringify(leg)}`);
    }
    count.leg = leg;
  }
  const outputPath =
    textOf(input.outputPath) || path.join(process.cwd(), `work-count-${leg ? `${job}-${leg}` : job}.json`);
  writeJson(outputPath, count);
  return { count, outputPath };
}

/**
 * @param {NodeJS.ProcessEnv} [env]
 */
function inputsFromEnv(env) {
  const source = env || process.env;
  const job = core.getInput("job") || source.INPUT_JOB || "";
  return {
    job,
    mode: core.getInput("mode") || "count",
    kind: core.getInput("kind") || "tests",
    junitPath: core.getInput("junit-path") || source.CI_JUNIT_PATH || "",
    trxPath: core.getInput("trx-path") || source.CI_TRX_PATH || "",
    runnerOutputPath: core.getInput("runner-output-path") || source.CI_RUNNER_OUTPUT_PATH || "",
    runnerKind: core.getInput("runner-kind") || "",
    callerPath: core.getInput("caller-path") || source.CI_WORK_COUNT_PATH || "",
    outputPath: core.getInput("output-path") || "",
    leg: core.getInput("leg"),
  };
}

async function run() {
  const input = inputsFromEnv();
  const mode = parseEnum(input.mode, "mode", ["count", "clean"], "count");
  parseEnum(input.kind, "kind", ["tests", "files"], "tests");
  parseEnum(input.runnerKind, "runner-kind", ["cargo", "pytest"], "");
  if (mode === "clean") {
    const removed = cleanStaleReports(input);
    core.info(`work-count: cleaned ${removed.length} stale report file(s)`);
    return;
  }
  const { count, outputPath } = countWork(input);
  core.setOutput("status", count.status);
  core.setOutput("executed", count.executed == null ? "" : String(count.executed));
  core.setOutput("failed", count.failed == null ? "0" : String(count.failed));
  core.setOutput("count-path", outputPath);
  core.info(
    `work-count: job=${count.job} status=${count.status} source=${count.source} executed=${
      count.executed == null ? "null" : count.executed
    }`,
  );
}

if (require.main === module) {
  run().catch((err) => core.setFailed(errorMessage(err)));
}

module.exports = { cleanStaleReports, countWork, stalePaths };
