"use strict";

const fs = require("node:fs");
const path = require("node:path");
const core = require("../../../lib/action");
const { errorMessage } = require("../../../lib/errors");
const { runStaticCheck, writeErrorReport } = require("./run");

/**
 * @returns {{ pullNumber: string, headSha: string }}
 */
function pullContext() {
  const eventPath = process.env.GITHUB_EVENT_PATH;
  if (!eventPath) {
    return { pullNumber: "", headSha: process.env.GITHUB_SHA || "" };
  }
  try {
    const event = JSON.parse(fs.readFileSync(eventPath, "utf8"));
    const pull = event.pull_request || {};
    return {
      pullNumber: pull.number ? String(pull.number) : "",
      headSha: (pull.head && pull.head.sha) || process.env.GITHUB_SHA || "",
    };
  } catch {
    return { pullNumber: "", headSha: process.env.GITHUB_SHA || "" };
  }
}

/**
 * @param {string} workdir
 * @param {string} installCommand
 */
function assertDependencies(workdir, installCommand) {
  if (String(installCommand || "").trim()) {
    return;
  }
  const root = path.resolve(workdir);
  const needsJs = fs.existsSync(path.join(root, "tsconfig.json"));
  const needsPy =
    fs.existsSync(path.join(root, "pyproject.toml")) || fs.existsSync(path.join(root, "requirements.txt"));
  if (needsJs && !fs.existsSync(path.join(root, "node_modules"))) {
    throw new Error("javascript type checking needs installed dependencies; set static-check-install-command");
  }
  if (needsPy && !fs.existsSync(path.join(root, ".venv")) && !fs.existsSync(path.join(root, "uv.lock"))) {
    throw new Error("python type checking needs installed dependencies; set static-check-install-command");
  }
}

async function run() {
  const workdir = core.getInput("working-directory") || ".";
  const reportPath = path.resolve(workdir, "static-check.json");
  const skipResult = core.getInput("skip-result");
  if (skipResult) {
    core.setOutput("result", skipResult);
    core.setOutput("findings", "0");
    core.setOutput("new-findings", "0");
    core.setOutput("report-path", "");
    core.info(`static-check: ${skipResult}`);
    return;
  }
  try {
    if (core.getInput("require-dependencies") === "true") {
      assertDependencies(workdir, core.getInput("install-command"));
    }
    const pull = pullContext();
    const outcome = await runStaticCheck({
      workdir,
      configPath: core.getInput("config") || ".ci/static-check.json",
      mode: core.getInput("mode") || "enforce",
      scope: core.getInput("scope") || "",
      stage: core.getInput("stage") || "auto",
      baseSha: core.getInput("base-sha") || "",
      local: false,
      token: core.getInput("github-token") || process.env.GITHUB_TOKEN || "",
      repo: process.env.GITHUB_REPOSITORY || "",
      pullNumber: pull.pullNumber,
      headSha: pull.headSha,
      owner: process.env.GITHUB_REPOSITORY_OWNER || "",
      apiUrl: process.env.GITHUB_API_URL || "",
      reportPath,
    });
    core.setOutput("result", outcome.result);
    core.setOutput("findings", String(outcome.findings));
    core.setOutput("new-findings", String(outcome.newFindings));
    core.setOutput("report-path", outcome.reportPath);
    for (const finding of outcome.report.findings) {
      if (!finding.baseline) {
        core.info(
          `::error file=${finding.file},line=${finding.line},col=${finding.column},title=${finding.tool} ${finding.rule}::${finding.message}`,
        );
      }
    }
    await core.summary
      .addHeading("static-check", 2)
      .addList([
        `result: ${outcome.result}`,
        `findings: ${outcome.findings}`,
        `new findings: ${outcome.newFindings}`,
        `baseline findings: ${outcome.baselineFindings}`,
        outcome.growth.message,
      ])
      .write();
    if (outcome.enforceFail) {
      core.setFailed(`static-check: ${outcome.result}`);
    }
  } catch (err) {
    writeErrorReport(err, reportPath);
    core.setOutput("result", "error");
    core.setOutput("findings", "0");
    core.setOutput("new-findings", "0");
    core.setOutput("report-path", reportPath);
    core.setFailed(errorMessage(err));
  }
}

if (require.main === module) {
  run();
}

module.exports = { run };
