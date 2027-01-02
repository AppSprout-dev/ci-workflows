"use strict";

const fs = require("node:fs");
const path = require("node:path");
const core = require("../../../lib/action");
const { errorMessage, isInputError } = require("../../../lib/errors");
const { parseBoolean, parseEnum, parseTestSelect } = require("../../../lib/validate");
const { loadConfig, buildMap, readMap, writeMap, selectTests } = require("../../../lib/test-select");
const { scoreWouldHaveMissed } = require("../../../lib/report-mode");

/**
 * @param {string} outputPath
 * @returns {Record<string, unknown>}
 */
function readReport(outputPath) {
  if (!fs.existsSync(outputPath)) {
    return {};
  }
  const raw = JSON.parse(fs.readFileSync(outputPath, "utf8"));
  return raw && typeof raw === "object" ? raw : {};
}

async function scoreReport() {
  const workdir = core.getInput("working-directory") || ".";
  const outputPath = path.resolve(workdir, core.getInput("output-path") || "test-select.json");
  const junitPath = core.getInput("junit-path") || process.env.CI_JUNIT_PATH || "";
  const existing = readReport(outputPath);
  const scored = scoreWouldHaveMissed(
    {
      mode: String(existing.mode || "full"),
      selected: existing.selected,
      language: String(existing.language || "pytest"),
    },
    junitPath,
  );
  const report = {
    ...existing,
    select_mode: "report",
    ran: "full",
    would_have_missed: scored.would_have_missed,
    missed_tests: scored.missed_tests,
    junit_status: scored.junit_status,
  };
  fs.writeFileSync(outputPath, `${JSON.stringify(report, null, 2)}\n`);
  core.setOutput("would-have-missed", scored.would_have_missed == null ? "" : String(scored.would_have_missed));
  const missedLabel =
    scored.would_have_missed == null
      ? `unknown (${scored.junit_status})`
      : scored.would_have_missed
        ? `yes: ${scored.missed_tests.join(", ")}`
        : "no";
  core.info(`test-select: report; ran full suite; would-have-missed ${missedLabel}`);
  await core.summary
    .addHeading("test-select report", 2)
    .addList([
      "select_mode: report",
      "ran: full suite",
      `would-be mode: ${existing.mode || "full"}`,
      `reason: ${existing.reason || ""}`,
      `would-have-missed: ${missedLabel}`,
      "report mode never skips tests",
    ])
    .write();
}

async function run() {
  const phase = parseEnum(core.getInput("phase"), "phase", ["select", "score"], "select");
  const selectMode = parseTestSelect(core.getInput("select-mode") || "report");
  if (selectMode === "off") {
    const reason = "test-select is off";
    const offPath = path.resolve(core.getInput("working-directory") || ".", core.getInput("output-path") || "test-select.json");
    const off = { mode: "full", reason, selected: [], fail_closed: false, select_mode: "off", ran: "full" };
    fs.writeFileSync(offPath, `${JSON.stringify(off, null, 2)}\n`);
    core.setOutput("mode", "full");
    core.setOutput("reason", reason);
    core.setOutput("args", "");
    core.setOutput("selected", "[]");
    core.setOutput("run-mode", "full");
    core.info(`test-select: full; ${reason}`);
    return;
  }
  if (phase === "score") {
    await scoreReport();
    return;
  }

  const workdir = core.getInput("working-directory") || ".";
  const config = loadConfig(workdir, core.getInput("config") || ".ci/test-select.json");
  const mapPath = path.resolve(workdir, core.getInput("map-path") || config.map_path);
  const refresh = parseBoolean(core.getInput("refresh-map") || "false", "refresh-map", { defaultValue: false });
  const outputPath = path.resolve(workdir, core.getInput("output-path") || "test-select.json");
  const eventName = core.getInput("event-name") || process.env.GITHUB_EVENT_NAME || "";
  const ref = core.getInput("ref") || process.env.GITHUB_REF || "";
  const integrationBranch = core.getInput("integration-branch") || "main";
  const decision = selectTests({
    workdir,
    config,
    map: readMap(mapPath),
    eventName,
    ref,
    integrationBranch,
    baseSha: core.getInput("base-sha") || "",
  });

  if (refresh && decision.mode === "full") {
    const map = buildMap(workdir, config, {
      sourceRun: process.env.GITHUB_RUN_ID || "",
      commit: process.env.GITHUB_SHA || "",
    });
    writeMap(mapPath, map);
    core.info(`test-select: refreshed map at ${mapPath}`);
  }

  const runMode = selectMode === "report" ? "full" : decision.mode;
  const report = {
    mode: decision.mode,
    reason: decision.reason,
    selected: decision.selected,
    fail_closed: decision.fail_closed,
    event: eventName,
    map_path: mapPath,
    language: config.language,
    select_mode: selectMode,
    ran: runMode,
  };
  fs.writeFileSync(outputPath, `${JSON.stringify(report, null, 2)}\n`);
  core.setOutput("mode", decision.mode);
  core.setOutput("reason", decision.reason);
  core.setOutput("args", decision.args);
  core.setOutput("selected", JSON.stringify(decision.selected));
  core.setOutput("map-path", mapPath);
  core.setOutput("run-mode", runMode);
  const modeLabel = selectMode === "report" ? `report (would-be ${decision.mode})` : decision.mode;
  core.info(`test-select: ${modeLabel}; ${decision.reason}`);
  await core.summary
    .addHeading("test-select", 2)
    .addList([
      `select_mode: ${report.select_mode}`,
      `mode: ${decision.mode}`,
      `ran: ${runMode === "full" ? "full suite" : "subset"}`,
      `reason: ${decision.reason}`,
      decision.selected.length ? `selected: ${decision.selected.join(", ")}` : "selected: full suite",
      selectMode === "report" ? "report mode never skips tests" : "",
    ].filter(Boolean))
    .write();
}

if (require.main === module) {
  run().catch((err) => {
    core.setOutput("mode", "full");
    core.setOutput("reason", `selector error: ${errorMessage(err)}`);
    core.setOutput("args", "");
    core.setOutput("run-mode", "full");
    if (isInputError(err)) {
      core.setFailed(errorMessage(err));
    }
    core.info(`test-select: full; selector error: ${errorMessage(err)}`);
  });
}

module.exports = { run };
