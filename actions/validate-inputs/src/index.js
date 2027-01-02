"use strict";

const core = require("../../../lib/action");
const {
  parseBoolean,
  parseCanonical,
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

  if (flag("check-shell") || core.getRawInput("shell")) {
    const shell = parseCanonical(core.getRawInput("shell"), "shell", (raw) => parseShell(raw, "shell"), {
      allowEmpty: true,
    });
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
  if (core.getRawInput("static-check") || flag("check-static-check")) {
    checked.push(`static-check=${parseCanonical(core.getRawInput("static-check"), "static-check", parseStaticCheck)}`);
  }
  if (core.getRawInput("zero-work-guard") || flag("check-zero-work-guard")) {
    checked.push(`zero-work-guard=${parseCanonical(core.getRawInput("zero-work-guard"), "zero-work-guard", parseZeroWorkGuard)}`);
  }
  if (core.getRawInput("test-select") || flag("check-test-select")) {
    checked.push(`test-select=${parseCanonical(core.getRawInput("test-select"), "test-select", parseTestSelect)}`);
  }
  if (core.getRawInput("result-reuse") || flag("check-result-reuse")) {
    checked.push(`result-reuse=${parseCanonical(core.getRawInput("result-reuse"), "result-reuse", parseResultReuse)}`);
  }
  if (core.getRawInput("evidence")) {
    checked.push(`evidence=${parseCanonical(core.getRawInput("evidence"), "evidence", parseZeroWorkGuard)}`);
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
