/******/ (() => { // webpackBootstrap
/******/ 	"use strict";
/******/ 	var __webpack_modules__ = ({

/***/ 186
(module, __unused_webpack_exports, __nccwpck_require__) {



const core = __nccwpck_require__(536);
const { errorMessage } = __nccwpck_require__(357);
const { parseBoolean } = __nccwpck_require__(844);

/**
 * @typedef {{ result?: string, outputs?: Record<string, unknown> }} NeedJob
 * @typedef {Record<string, NeedJob>} Needs
 * @typedef {{ lint?: string, test?: string, build?: string, buildBeforeTest?: boolean, [job: string]: string | boolean | undefined }} Commands
 * @typedef {{ job: string, result: string, verdict: string, reason: string }} GateRow
 */

const ALWAYS_REQUIRED = ["changes", "docs"];
const HEAVY_JOBS = ["lint", "test", "build"];

/**
 * @param {unknown} value
 * @param {string} [name]
 * @returns {boolean}
 */
function truthy(value, name) {
  return parseBoolean(value, name || "fail-closed", { defaultValue: false });
}

/**
 * @param {Needs} needs
 * @param {string} name
 * @returns {string}
 */
function jobResult(needs, name) {
  const job = needs[name] || {};
  return String(job.result || "");
}

/**
 * @param {Needs} needs
 * @param {string} job
 * @param {string} key
 * @returns {string}
 */
function jobOutput(needs, job, key) {
  const outputs = ((needs[job] || {}).outputs) || {};
  const value = outputs[key];
  return value == null ? "" : String(value);
}

/**
 * @param {unknown} raw
 * @returns {string[]}
 */
function parseRequiredJobs(raw) {
  const text = String(raw || "").trim();
  if (!text) {
    return [];
  }
  if (text.startsWith("[")) {
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch (err) {
      throw new Error(`required-jobs is not valid JSON: ${errorMessage(err)}`);
    }
    if (!Array.isArray(parsed)) {
      throw new Error("required-jobs JSON must be an array of job ids");
    }
    return parsed.map((item) => String(item).trim()).filter(Boolean);
  }
  return text
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

/**
 * @param {{ commands?: Commands, lint?: string, test?: string, build?: string, buildBeforeTest?: unknown, requiredJobs?: unknown, failClosed?: unknown, requireAllNeeds?: unknown } | null | undefined} options
 */
function normalizeOptions(options) {
  if (!options) {
    return {
      commands: { lint: "", test: "", build: "", buildBeforeTest: false },
      requiredJobs: [],
      failClosed: false,
      requireAllNeeds: false,
    };
  }
  const source = options.commands || {
    lint: options.lint || "",
    test: options.test || "",
    build: options.build || "",
    buildBeforeTest: options.buildBeforeTest,
  };
  const commands = {
    lint: source.lint || "",
    test: source.test || "",
    build: source.build || "",
    buildBeforeTest: truthy(source.buildBeforeTest, "build-before-test"),
  };
  return {
    commands,
    requiredJobs: Array.isArray(options.requiredJobs)
      ? /** @type {unknown[]} */ (options.requiredJobs).map((item) => String(item).trim()).filter(Boolean)
      : parseRequiredJobs(options.requiredJobs),
    failClosed: truthy(options.failClosed, "fail-closed"),
    requireAllNeeds: truthy(options.requireAllNeeds, "require-all-needs"),
  };
}

/**
 * @param {Needs} needs
 * @param {string[]} requiredJobs
 * @param {boolean} requireAllNeeds
 */
function evaluateFailClosed(needs, requiredJobs, requireAllNeeds) {
  const needed = Object.keys(needs || {});
  const jobs = requiredJobs.length ? requiredJobs : needed;
  /** @type {GateRow[]} */
  const rows = [];
  let failed = false;

  if (!jobs.length) {
    return {
      ok: false,
      rows: [
        {
          job: "(none)",
          result: "(missing)",
          verdict: "FAIL",
          reason: "fail-closed mode has no required jobs",
        },
      ],
      runHeavy: "",
      docsOnly: "",
      mode: "fail-closed",
    };
  }

  if (requireAllNeeds) {
    const requiredSet = new Set(jobs);
    for (const name of needed) {
      if (!requiredSet.has(name)) {
        failed = true;
        rows.push({
          job: name,
          result: jobResult(needs, name) || "(missing)",
          verdict: "FAIL",
          reason: "require-all-needs: job is in needs but missing from required-jobs",
        });
      }
    }
    for (const name of jobs) {
      if (!needed.includes(name)) {
        failed = true;
        rows.push({
          job: name,
          result: "(missing)",
          verdict: "FAIL",
          reason: "require-all-needs: listed job is missing from needs",
        });
      }
    }
  }

  for (const job of jobs) {
    const result = jobResult(needs, job);
    const ok = result === "success";
    if (!ok) {
      failed = true;
    }
    let reason = "required job succeeded";
    if (!result) {
      reason = "result missing";
    } else if (result !== "success") {
      reason = `fail-closed: result is ${result}`;
    }
    rows.push({ job, result: result || "(missing)", verdict: ok ? "pass" : "FAIL", reason });
  }

  return { ok: !failed, rows, runHeavy: "", docsOnly: "", mode: "fail-closed" };
}

/**
 * @param {Needs} needs
 * @param {Commands} commands
 */
function evaluateFastGate(needs, commands) {
  const runHeavy = jobOutput(needs, "changes", "run_heavy");
  const docsOnly = jobOutput(needs, "changes", "docs_only");
  /** @type {GateRow[]} */
  const rows = [];
  let failed = false;

  /**
   * @param {string} job
   * @param {string} result
   * @param {boolean} ok
   * @param {string} reason
   */
  const add = (job, result, ok, reason) => {
    if (!ok) {
      failed = true;
    }
    rows.push({ job, result: result || "(missing)", verdict: ok ? "pass" : "FAIL", reason });
  };

  for (const job of ALWAYS_REQUIRED) {
    const result = jobResult(needs, job);
    if (result === "success") {
      add(job, result, true, "required job succeeded");
    } else if (!result) {
      add(job, result, false, "result missing");
    } else {
      const staticCheck = job === "changes" ? jobOutput(needs, "changes", "static_check") : "";
      if (job === "changes" && (staticCheck === "fail" || staticCheck === "error")) {
        add(job, result, false, `heavy jobs skipped because static-check ${staticCheck}`);
      } else {
        add(job, result, false, `required job result is ${result}`);
      }
    }
  }

  for (const job of HEAVY_JOBS) {
    const result = jobResult(needs, job);
    const configured = Boolean(String(commands[job] || "").trim());
    if (!configured) {
      if (result === "skipped" || result === "success" || result === "") {
        add(job, result || "skipped", true, `skipped: no ${job} command configured`);
      } else {
        add(job, result, false, `result is ${result}`);
      }
      continue;
    }
    if (result === "success") {
      add(job, result, true, "succeeded");
    } else if (result === "skipped" && runHeavy === "false") {
      add(job, result, true, "skipped: changes.outputs.run_heavy=false (docs-only)");
    } else if (result === "skipped") {
      add(
        job,
        result,
        false,
        `skipped without a docs-only decision (run_heavy=${runHeavy || "missing"})`,
      );
    } else if (!result) {
      add(job, result, false, "result missing");
    } else {
      add(job, result, false, `result is ${result}`);
    }
  }

  const buildBeforeTest = Boolean(commands.buildBeforeTest);
  if (Object.prototype.hasOwnProperty.call(needs, "test-after-build") || buildBeforeTest) {
    const after = jobResult(needs, "test-after-build");
    const original = jobResult(needs, "test");
    if (buildBeforeTest) {
      if (after === "success") {
        add("test-after-build", after, true, "succeeded after build");
      } else if (after === "skipped" && runHeavy === "false") {
        add("test-after-build", after, true, "skipped: changes.outputs.run_heavy=false (docs-only)");
      } else {
        add("test-after-build", after, false, `build-before-test requires test-after-build success; result is ${after || "missing"}`);
      }
      const testRow = rows.find((row) => row.job === "test");
      if (testRow && original === "skipped") {
        testRow.verdict = "pass";
        testRow.reason = "skipped: build-before-test selected test-after-build";
        failed = rows.some((row) => row.verdict === "FAIL");
      }
    } else if (after && after !== "skipped") {
      add("test-after-build", after, after === "success", after === "success" ? "succeeded" : `result is ${after}`);
    } else if (after === "skipped") {
      add("test-after-build", after, true, "skipped: build-before-test is false");
    }
  }

  return { ok: !failed, rows, runHeavy, docsOnly, mode: "fast-gate" };
}

/**
 * @param {Needs} needs
 * @param {unknown} options
 */
function evaluate(needs, options) {
  const normalized = normalizeOptions(
    options && typeof options === "object" ? /** @type {Parameters<typeof normalizeOptions>[0]} */ (options) : null,
  );
  if (normalized.failClosed || normalized.requiredJobs.length) {
    const required = normalized.requiredJobs.length
      ? normalized.requiredJobs
      : Object.keys(needs || {});
    return evaluateFailClosed(needs, required, normalized.requireAllNeeds);
  }
  if (normalized.requireAllNeeds) {
    return evaluateFailClosed(needs, Object.keys(needs || {}), true);
  }
  return evaluateFastGate(needs, normalized.commands);
}

/**
 * @param {{ rows: GateRow[], mode: string, runHeavy: string, docsOnly: string, ok: boolean }} result
 * @returns {string}
 */
function render(result) {
  const lines = ["| job | result | verdict | reason |", "| --- | --- | --- | --- |"];
  for (const row of result.rows) {
    lines.push(`| ${row.job} | ${row.result} | ${row.verdict} | ${row.reason} |`);
  }
  lines.push("");
  if (result.mode === "fail-closed") {
    lines.push("mode: fail-closed (success is required; skip and cancel fail the gate)");
  } else {
    lines.push(
      `changes outputs: run_heavy=${result.runHeavy || "(missing)"} docs_only=${result.docsOnly || "(missing)"}`,
    );
  }
  lines.push(result.ok ? "ci-gate: PASS" : "ci-gate: FAIL");
  if (!result.ok) {
    lines.push("Failed checks:");
    for (const row of result.rows) {
      if (row.verdict === "FAIL") {
        lines.push(`- ${row.job}: result=${row.result}; ${row.reason}`);
      }
    }
  }
  return lines.join("\n");
}

async function run() {
  const raw = core.getInput("needs-json", { required: true });
  let needs;
  try {
    needs = JSON.parse(raw);
  } catch (err) {
    throw new Error(`needs-json is not valid JSON: ${errorMessage(err)}`);
  }
  const result = evaluate(needs, {
    commands: {
      lint: core.getInput("lint-command"),
      test: core.getInput("test-command"),
      build: core.getInput("build-command"),
      buildBeforeTest: core.getInput("build-before-test"),
    },
    requiredJobs: core.getInput("required-jobs"),
    failClosed: core.getInput("fail-closed"),
    requireAllNeeds: core.getInput("require-all-needs"),
  });
  const text = render(result);
  core.info(text);
  await core.summary.addHeading("ci-gate", 2).addRaw(`${text}\n`).write();
  if (!result.ok) {
    core.setFailed("ci-gate: FAIL");
  }
}

if (require.main === require.cache[eval('__filename')]) {
  run().catch((err) => core.setFailed(errorMessage(err)));
}

module.exports = { evaluate, render, parseRequiredJobs };


/***/ },

/***/ 536
(module, __unused_webpack_exports, __nccwpck_require__) {



const fs = __nccwpck_require__(24);

/**
 * @param {string} name
 * @returns {string}
 */
function inputName(name) {
  return `INPUT_${String(name).replace(/ /g, "_").toUpperCase()}`;
}

/**
 * @param {string} name
 * @param {{ required?: boolean }} [options]
 * @returns {string}
 */
function getInput(name, options = {}) {
  const value = process.env[inputName(name)];
  const text = value == null ? "" : String(value).trim();
  if (options.required && !text) {
    throw new Error(`Input required and not supplied: ${name}`);
  }
  return text;
}

/**
 * @param {string} envName
 * @param {string} line
 */
function appendFile(envName, line) {
  const target = process.env[envName];
  if (!target) {
    return;
  }
  fs.appendFileSync(target, `${line}\n`, "utf8");
}

/**
 * @param {string} name
 * @param {unknown} value
 */
function setOutput(name, value) {
  const text = String(value);
  if (process.env.GITHUB_OUTPUT) {
    if (text.includes("\n")) {
      const delimiter = `ghadelimiter_${Date.now()}`;
      fs.appendFileSync(
        process.env.GITHUB_OUTPUT,
        `${name}<<${delimiter}\n${text}\n${delimiter}\n`,
        "utf8",
      );
    } else {
      appendFile("GITHUB_OUTPUT", `${name}=${text}`);
    }
  }
}

/**
 * @param {string} message
 */
function info(message) {
  process.stdout.write(`${message}\n`);
}

/**
 * @param {string} message
 */
function error(message) {
  process.stdout.write(`::error::${message}\n`);
}

/**
 * @param {string} message
 */
function setFailed(message) {
  error(message);
  process.exitCode = 1;
}

const summary = {
  /** @type {string[]} */
  chunks: [],
  /**
   * @param {string} text
   * @param {number} [level]
   */
  addHeading(text, level = 1) {
    this.chunks.push(`<h${level}>${text}</h${level}>\n`);
    return this;
  },
  /**
   * @param {string[]} items
   */
  addList(items) {
    this.chunks.push(`<ul>${items.map((item) => `<li>${item}</li>`).join("")}</ul>\n`);
    return this;
  },
  /**
   * @param {string} text
   */
  addRaw(text) {
    this.chunks.push(String(text));
    return this;
  },
  async write() {
    const body = this.chunks.join("");
    this.chunks = [];
    if (process.env.GITHUB_STEP_SUMMARY) {
      fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, body, "utf8");
    } else {
      process.stdout.write(body);
    }
  },
};

module.exports = { getInput, setOutput, setFailed, info, error, summary };


/***/ },

/***/ 357
(module) {



/**
 * @param {unknown} err
 * @returns {string}
 */
function errorMessage(err) {
  return err instanceof Error ? err.message : String(err);
}

module.exports = { errorMessage };


/***/ },

/***/ 844
(module, __unused_webpack_exports, __nccwpck_require__) {



const { errorMessage } = __nccwpck_require__(357);

const TRUE_ALIASES = ["1", "true", "yes", "on"];
const FALSE_ALIASES = ["0", "false", "no", "off"];
const KNOWN_TOOLCHAINS = ["rust", "python-uv", "node", "dotnet"];
const KNOWN_SHELLS = ["bash", "pwsh"];

/**
 * @param {unknown} value
 * @returns {string}
 */
function textOf(value) {
  return value == null ? "" : String(value);
}

/**
 * @param {unknown} raw
 * @param {string} name
 * @param {{ required?: boolean, defaultValue?: boolean }} [options]
 * @returns {boolean}
 */
function parseBoolean(raw, name, options) {
  const opts = options || {};
  const original = textOf(raw);
  const text = original.trim().toLowerCase();
  if (!text) {
    if (opts.required) {
      throw new Error(`${name} is required and must be true or false`);
    }
    return Boolean(opts.defaultValue);
  }
  if (TRUE_ALIASES.includes(text)) {
    return true;
  }
  if (FALSE_ALIASES.includes(text)) {
    return false;
  }
  throw new Error(
    `${name} must be true or false (aliases 1/yes/on and 0/no/off); got ${JSON.stringify(original)}`,
  );
}

/**
 * @param {unknown} raw
 * @param {string} [name]
 * @returns {string}
 */
function parseShell(raw, name) {
  const label = name || "shell";
  const text = textOf(raw).trim();
  const value = text || "bash";
  if (!KNOWN_SHELLS.includes(value)) {
    throw new Error(`${label} must be bash or pwsh; got ${JSON.stringify(textOf(raw))}`);
  }
  return value;
}

/**
 * @param {unknown} raw
 * @param {string} [name]
 * @returns {string[]}
 */
function parseToolchains(raw, name) {
  const label = name || "toolchains";
  const text = textOf(raw).trim();
  if (!text) {
    return [];
  }
  const items = text.split(",").map((item) => item.trim());
  const seen = new Set();
  /** @type {string[]} */
  const out = [];
  for (const item of items) {
    if (!item) {
      throw new Error(`${label} contains an empty name`);
    }
    if (!KNOWN_TOOLCHAINS.includes(item)) {
      throw new Error(
        `${label} contains unknown name ${JSON.stringify(item)}; allowed: ${KNOWN_TOOLCHAINS.join(",")}`,
      );
    }
    if (seen.has(item)) {
      throw new Error(`${label} repeats ${JSON.stringify(item)}`);
    }
    seen.add(item);
    out.push(item);
  }
  return out;
}

/**
 * @param {unknown} raw
 * @param {string} [name]
 * @returns {string[] | null}
 */
function parseRunsOn(raw, name) {
  const label = name || "runs-on";
  const text = textOf(raw).trim();
  if (!text) {
    return null;
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new Error(`${label} must be a JSON array of runner labels: ${errorMessage(err)}`);
  }
  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new Error(`${label} must be a non-empty JSON array of runner labels`);
  }
  for (const item of parsed) {
    if (typeof item !== "string" || !item.trim()) {
      throw new Error(`${label} must be a non-empty JSON array of non-empty strings`);
    }
  }
  return parsed.map((item) => String(item).trim());
}

/**
 * @param {unknown} raw
 * @param {string} name
 * @returns {boolean}
 */
function parseTrueFalse(raw, name) {
  const original = textOf(raw);
  const text = original.trim();
  if (!text || text === "false") {
    return false;
  }
  if (text === "true") {
    return true;
  }
  throw new Error(`${name} must be true or false; got ${JSON.stringify(original)}`);
}

/**
 * @param {unknown} raw
 * @param {string} name
 * @param {number | null} [defaultValue]
 * @returns {number}
 */
function parseNonNegativeInt(raw, name, defaultValue) {
  const original = textOf(raw).trim();
  if (!original) {
    if (defaultValue == null) {
      throw new Error(`${name} is required and must be an integer >= 0`);
    }
    return defaultValue;
  }
  if (!/^[0-9]+$/.test(original)) {
    throw new Error(`${name} must be an integer >= 0; got ${JSON.stringify(textOf(raw))}`);
  }
  return Number(original);
}

/**
 * @param {unknown} raw
 * @param {string} name
 * @param {number | null} [defaultValue]
 * @returns {number}
 */
function parsePositiveInt(raw, name, defaultValue) {
  const value = parseNonNegativeInt(raw, name, defaultValue);
  if (value < 1) {
    throw new Error(`${name} must be an integer >= 1; got ${JSON.stringify(textOf(raw))}`);
  }
  return value;
}

/**
 * @param {Record<string, unknown> | null | undefined} inputs
 * @returns {Record<string, unknown>}
 */
function validateProvided(inputs) {
  const src = inputs || {};
  /** @type {Record<string, unknown>} */
  const checked = {};
  if (Object.prototype.hasOwnProperty.call(src, "shell") && textOf(src.shell).trim()) {
    checked.shell = parseShell(src.shell, "shell");
  }
  if (Object.prototype.hasOwnProperty.call(src, "toolchains")) {
    checked.toolchains = parseToolchains(src.toolchains, "toolchains");
  }
  if (Object.prototype.hasOwnProperty.call(src, "runs-on") || Object.prototype.hasOwnProperty.call(src, "runsOn")) {
    checked.runsOn = parseRunsOn(src["runs-on"] != null ? src["runs-on"] : src.runsOn, "runs-on");
  }
  if (Object.prototype.hasOwnProperty.call(src, "fail-closed") || Object.prototype.hasOwnProperty.call(src, "failClosed")) {
    const raw = src["fail-closed"] != null ? src["fail-closed"] : src.failClosed;
    checked.failClosed = parseBoolean(raw, "fail-closed", { defaultValue: false });
  }
  if (Object.prototype.hasOwnProperty.call(src, "require-all-needs") || Object.prototype.hasOwnProperty.call(src, "requireAllNeeds")) {
    const raw = src["require-all-needs"] != null ? src["require-all-needs"] : src.requireAllNeeds;
    checked.requireAllNeeds = parseBoolean(raw, "require-all-needs", { defaultValue: false });
  }
  for (const key of ["rust", "python-uv", "node", "dotnet", "force-isolation"]) {
    if (Object.prototype.hasOwnProperty.call(src, key)) {
      checked[key] = parseBoolean(src[key], key, { defaultValue: false });
    }
  }
  if (Object.prototype.hasOwnProperty.call(src, "warmup")) {
    checked.warmup = parseNonNegativeInt(src.warmup, "warmup", 12);
  }
  if (Object.prototype.hasOwnProperty.call(src, "repeats")) {
    checked.repeats = parsePositiveInt(src.repeats, "repeats", 200);
  }
  if (Object.prototype.hasOwnProperty.call(src, "static-check") || Object.prototype.hasOwnProperty.call(src, "staticCheck")) {
    const raw = src["static-check"] != null ? src["static-check"] : src.staticCheck;
    checked.staticCheck = parseStaticCheck(raw);
  }
  return checked;
}

/**
 * @param {unknown} raw
 * @returns {string}
 */
function parseStaticCheck(raw) {
  const text = textOf(raw).trim() || "off";
  if (text !== "off" && text !== "enforce" && text !== "report") {
    throw new Error(`static-check must be off, enforce, or report; got ${JSON.stringify(raw)}`);
  }
  return text;
}

module.exports = {
  TRUE_ALIASES,
  FALSE_ALIASES,
  KNOWN_TOOLCHAINS,
  KNOWN_SHELLS,
  parseBoolean,
  parseShell,
  parseToolchains,
  parseRunsOn,
  parseTrueFalse,
  parseNonNegativeInt,
  parsePositiveInt,
  parseStaticCheck,
  validateProvided,
};


/***/ },

/***/ 24
(module) {

module.exports = require("node:fs");

/***/ }

/******/ 	});
/************************************************************************/
/******/ 	// The module cache
/******/ 	var __webpack_module_cache__ = {};
/******/ 	
/******/ 	// The require function
/******/ 	function __nccwpck_require__(moduleId) {
/******/ 		// Check if module is in cache
/******/ 		var cachedModule = __webpack_module_cache__[moduleId];
/******/ 		if (cachedModule !== undefined) {
/******/ 			return cachedModule.exports;
/******/ 		}
/******/ 		// Create a new module (and put it into the cache)
/******/ 		var module = __webpack_module_cache__[moduleId] = {
/******/ 			// no module.id needed
/******/ 			// no module.loaded needed
/******/ 			exports: {}
/******/ 		};
/******/ 	
/******/ 		// Execute the module function
/******/ 		var threw = true;
/******/ 		try {
/******/ 			__webpack_modules__[moduleId](module, module.exports, __nccwpck_require__);
/******/ 			threw = false;
/******/ 		} finally {
/******/ 			if(threw) delete __webpack_module_cache__[moduleId];
/******/ 		}
/******/ 	
/******/ 		// Return the exports of the module
/******/ 		return module.exports;
/******/ 	}
/******/ 	
/************************************************************************/
/******/ 	/* webpack/runtime/asset-relocator-loader */
/******/ 	if (typeof __nccwpck_require__ !== 'undefined') __nccwpck_require__.ab = __dirname + "/";
/******/ 	
/************************************************************************/
/******/ 	
/******/ 	// startup
/******/ 	// Load entry module and return exports
/******/ 	// This entry module is referenced by other modules so it can't be inlined
/******/ 	var __webpack_exports__ = __nccwpck_require__(186);
/******/ 	module.exports = __webpack_exports__;
/******/ 	
/******/ })()
;