"use strict";

const fs = require("node:fs");
const path = require("node:path");
const core = require("../../../lib/action");
const { errorMessage } = require("../../../lib/errors");
const { parseBoolean } = require("../../../lib/validate");
const { loadConfig, buildMap, readMap, writeMap, selectTests } = require("../../../lib/test-select");

async function run() {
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

  const report = {
    mode: decision.mode,
    reason: decision.reason,
    selected: decision.selected,
    fail_closed: decision.fail_closed,
    event: eventName,
    map_path: mapPath,
  };
  fs.writeFileSync(outputPath, `${JSON.stringify(report, null, 2)}\n`);
  core.setOutput("mode", decision.mode);
  core.setOutput("reason", decision.reason);
  core.setOutput("args", decision.args);
  core.setOutput("selected", JSON.stringify(decision.selected));
  core.setOutput("map-path", mapPath);
  core.info(`test-select: ${decision.mode}; ${decision.reason}`);
  await core.summary
    .addHeading("test-select", 2)
    .addList([
      `mode: ${decision.mode}`,
      `reason: ${decision.reason}`,
      decision.selected.length ? `selected: ${decision.selected.join(", ")}` : "selected: full suite",
    ])
    .write();
}

if (require.main === module) {
  run().catch((err) => {
    core.setOutput("mode", "full");
    core.setOutput("reason", `selector error: ${errorMessage(err)}`);
    core.setOutput("args", "");
    core.info(`test-select: full; selector error: ${errorMessage(err)}`);
  });
}

module.exports = { run };
