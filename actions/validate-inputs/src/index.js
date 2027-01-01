"use strict";

const core = require("../../../lib/action");
const {
  parseBoolean,
  parseShell,
  parseToolchains,
  parseRunsOn,
  parseNonNegativeInt,
  parsePositiveInt,
  parseStaticCheck,
  parseZeroWorkGuard,
  parseTestSelect,
  parseResultReuse,
  parseMaxWorkers,
} = require("../../../lib/validate");
const { errorMessage } = require("../../../lib/errors");

/**
 * @param {string} name
 * @returns {boolean}
 */
function flag(name) {
  return parseBoolean(core.getInput(name) || "false", name, { defaultValue: false });
}

async function run() {
  const checked = [];

  if (flag("check-shell") || core.getInput("shell")) {
    const shell = parseShell(core.getInput("shell"), "shell");
    checked.push(`shell=${shell}`);
  }
  if (flag("check-toolchains") || core.getInput("toolchains")) {
    const toolchains = parseToolchains(core.getInput("toolchains"), "toolchains");
    checked.push(`toolchains=${toolchains.join(",") || "(none)"}`);
  }
  if (flag("check-runs-on") || core.getInput("runs-on")) {
    const runsOn = parseRunsOn(core.getInput("runs-on"), "runs-on");
    checked.push(`runs-on=${runsOn ? JSON.stringify(runsOn) : "(default)"}`);
  }
  if (flag("check-light-runs-on") || core.getInput("light-runs-on")) {
    const lightRunsOn = parseRunsOn(core.getInput("light-runs-on"), "light-runs-on");
    checked.push(`light-runs-on=${lightRunsOn ? JSON.stringify(lightRunsOn) : "(default)"}`);
  }

  for (const name of [
    "fail-closed",
    "require-all-needs",
    "rust",
    "python-uv",
    "node",
    "dotnet",
    "force-isolation",
    "parallel",
  ]) {
    const raw = core.getInput(name);
    if (raw) {
      const value = parseBoolean(raw, name, { defaultValue: false });
      checked.push(`${name}=${value}`);
    }
  }

  if (core.getInput("warmup")) {
    checked.push(`warmup=${parseNonNegativeInt(core.getInput("warmup"), "warmup", 12)}`);
  }
  if (core.getInput("repeats")) {
    checked.push(`repeats=${parsePositiveInt(core.getInput("repeats"), "repeats", 200)}`);
  }
  if (core.getInput("static-check") || flag("check-static-check")) {
    checked.push(`static-check=${parseStaticCheck(core.getInput("static-check"))}`);
  }
  if (core.getInput("zero-work-guard") || flag("check-zero-work-guard")) {
    checked.push(`zero-work-guard=${parseZeroWorkGuard(core.getInput("zero-work-guard"))}`);
  }
  if (core.getInput("test-select") || flag("check-test-select")) {
    checked.push(`test-select=${parseTestSelect(core.getInput("test-select"))}`);
  }
  if (core.getInput("result-reuse") || flag("check-result-reuse")) {
    checked.push(`result-reuse=${parseResultReuse(core.getInput("result-reuse"))}`);
  }
  if (core.getInput("max-workers") || flag("check-max-workers")) {
    checked.push(`max-workers=${parseMaxWorkers(core.getInput("max-workers")) || "(unchanged)"}`);
  }

  core.info(`validate-inputs: ok (${checked.join("; ") || "nothing to check"})`);
}

if (require.main === module) {
  run().catch((err) => core.setFailed(errorMessage(err)));
}

module.exports = { run };
