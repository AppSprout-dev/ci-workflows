"use strict";

const fs = require("node:fs");
const core = require("../../../lib/action");
const { parseTrueFalse } = require("../../../lib/validate");
const { errorMessage } = require("../../../lib/errors");

/**
 * @param {string | undefined} eventPath
 * @returns {string[]}
 */
function readLabels(eventPath) {
  if (!eventPath || !fs.existsSync(eventPath)) {
    return [];
  }
  const payload = JSON.parse(fs.readFileSync(eventPath, "utf8"));
  const labels = (((payload || {}).pull_request || {}).labels) || [];
  return labels.map(/** @param {{ name?: string } | null} item */ (item) => (item && item.name) || "").filter(Boolean);
}

/**
 * @param {{ eventName: string, codeChanged: boolean, docsChanged: boolean, otherChanged: boolean, labels: string[] }} input
 */
function decide({ eventName, codeChanged, docsChanged, otherChanged, labels }) {
  if (eventName === "push" || eventName === "workflow_dispatch" || eventName === "schedule") {
    return { runHeavy: true, docsOnly: false, reason: eventName };
  }
  // merge_group uses the same docs-only path decision as pull_request.
  // paths-filter supplies the merge-group base and head when those inputs are empty.
  if ((labels || []).includes("force-full-ci")) {
    return { runHeavy: true, docsOnly: false, reason: "force-full-ci" };
  }
  if (codeChanged) {
    return { runHeavy: true, docsOnly: false, reason: "force-full-ci path matched" };
  }
  if (otherChanged) {
    return { runHeavy: true, docsOnly: false, reason: "a non-docs path changed" };
  }
  if (docsChanged && !otherChanged && !codeChanged) {
    return { runHeavy: false, docsOnly: true, reason: "every changed file matches docs-paths" };
  }
  return {
    runHeavy: true,
    docsOnly: false,
    reason: "empty or unknown change list; fail closed to full CI",
  };
}

async function run() {
  const eventName = core.getInput("event-name") || process.env.GITHUB_EVENT_NAME || "";
  const codeChanged = parseTrueFalse(core.getInput("code-changed") || "false", "code-changed");
  const docsChanged = parseTrueFalse(core.getInput("docs-changed") || "false", "docs-changed");
  const otherChanged = parseTrueFalse(core.getInput("other-changed") || "false", "other-changed");
  const labels = readLabels(process.env.GITHUB_EVENT_PATH);
  const result = decide({ eventName, codeChanged, docsChanged, otherChanged, labels });

  core.setOutput("run_heavy", result.runHeavy ? "true" : "false");
  core.setOutput("docs_only", result.docsOnly ? "true" : "false");
  core.setOutput("reason", result.reason);
  core.info(
    `run_heavy=${result.runHeavy} docs_only=${result.docsOnly} (${result.reason})`,
  );
  await core.summary
    .addHeading("Path filter", 2)
    .addList([
      `run_heavy: ${result.runHeavy}`,
      `docs_only: ${result.docsOnly}`,
      `reason: ${result.reason}`,
    ])
    .write();
}

if (require.main === module) {
  run().catch((err) => core.setFailed(errorMessage(err)));
}

module.exports = { decide, readLabels };
