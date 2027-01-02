/******/ (() => { // webpackBootstrap
/******/ 	"use strict";
/******/ 	var __webpack_modules__ = ({

/***/ 64
(module, __unused_webpack_exports, __nccwpck_require__) {



const fs = __nccwpck_require__(24);
const path = __nccwpck_require__(760);
const { spawnSync } = __nccwpck_require__(421);
const core = __nccwpck_require__(536);
const { errorMessage } = __nccwpck_require__(357);

/**
 * Bundled dist/index.js has __dirname = dist. Source lives in src/. GitHub
 * sets GITHUB_ACTION_PATH to the action root.
 *
 * @returns {string}
 */
function actionRoot() {
  const candidates = [
    process.env.GITHUB_ACTION_PATH || "",
    path.resolve(__dirname, ".."),
    __dirname,
  ];
  for (const dir of candidates) {
    if (dir && fs.existsSync(path.join(dir, "setup.sh")) && fs.existsSync(path.join(dir, "local-cache.sh"))) {
      return dir;
    }
  }
  return path.resolve(__dirname, "..");
}

const ACTION_ROOT = actionRoot();

/**
 * GitHub exposes hyphenated inputs as INPUT_PYTHON-UV. The setup scripts read
 * INPUT_PYTHON_UV, matching the previous composite action mapping.
 *
 * @param {NodeJS.ProcessEnv} env
 */
function aliasInputs(env) {
  const pairs = [
    ["python-uv", "PYTHON_UV"],
    ["python-version", "PYTHON_VERSION"],
    ["dotnet-channel", "DOTNET_CHANNEL"],
    ["rust-components", "RUST_COMPONENTS"],
    ["force-isolation", "FORCE_ISOLATION"],
    ["cache-root", "CACHE_ROOT"],
    ["max-workers", "MAX_WORKERS"],
    ["cache-max-gb", "CACHE_MAX_GB"],
    ["cargo-slot", "CARGO_SLOT"],
    ["skip-cache-maintenance", "SKIP_CACHE_MAINTENANCE"],
    ["rust", "RUST"],
    ["node", "NODE"],
    ["dotnet", "DOTNET"],
  ];
  for (const [hyphen, underscored] of pairs) {
    const hyphenKey = `INPUT_${hyphen.replace(/ /g, "_").toUpperCase()}`;
    const underKey = `INPUT_${underscored}`;
    if ((env[underKey] == null || env[underKey] === "") && env[hyphenKey] != null) {
      env[underKey] = env[hyphenKey];
    }
  }
}

/**
 * @param {string} filePath
 * @returns {Record<string, string>}
 */
function readOutputFile(filePath) {
  /** @type {Record<string, string>} */
  const out = {};
  if (!filePath || !fs.existsSync(filePath)) {
    return out;
  }
  for (const line of fs.readFileSync(filePath, "utf8").split(/\r?\n/)) {
    const idx = line.indexOf("=");
    if (idx <= 0) {
      continue;
    }
    out[line.slice(0, idx)] = line.slice(idx + 1);
  }
  return out;
}

/**
 * Match the previous composite action: fork pull requests set CI_FORK_PR.
 *
 * @param {NodeJS.ProcessEnv} env
 */
function applyForkFlag(env) {
  if (env.GITHUB_EVENT_NAME !== "pull_request") {
    env.CI_FORK_PR = "false";
    return;
  }
  const eventPath = env.GITHUB_EVENT_PATH || "";
  if (!eventPath || !fs.existsSync(eventPath)) {
    env.CI_FORK_PR = env.CI_FORK_PR === "true" ? "true" : "false";
    return;
  }
  try {
    const payload = JSON.parse(fs.readFileSync(eventPath, "utf8"));
    const head = payload && payload.pull_request && payload.pull_request.head && payload.pull_request.head.repo;
    const headName = head && head.full_name ? String(head.full_name) : "";
    const repo = env.GITHUB_REPOSITORY || "";
    env.CI_FORK_PR = headName && repo && headName !== repo ? "true" : "false";
  } catch {
    env.CI_FORK_PR = "false";
  }
}

/**
 * @returns {{ command: string, args: string[] }}
 */
function setupCommand() {
  if (process.platform === "win32") {
    const setup = path.join(ACTION_ROOT, "setup.ps1");
    const pwsh = spawnSync("pwsh", ["-NoProfile", "-Command", "exit 0"], { encoding: "utf8" });
    if (pwsh.status === 0) {
      core.info("runner-env: using pwsh");
      return { command: "pwsh", args: ["-NoProfile", "-File", setup] };
    }
    core.info("runner-env: pwsh not found; using Windows PowerShell");
    return { command: "powershell.exe", args: ["-NoProfile", "-File", setup] };
  }
  return { command: "bash", args: [path.join(ACTION_ROOT, "setup.sh")] };
}

function runSetup() {
  aliasInputs(process.env);
  applyForkFlag(process.env);
  const outputPath = process.env.GITHUB_OUTPUT || "";
  if (outputPath && !fs.existsSync(outputPath)) {
    fs.writeFileSync(outputPath, "");
  }
  const { command, args } = setupCommand();
  const result = spawnSync(command, args, {
    stdio: "inherit",
    env: process.env,
  });
  const outputs = readOutputFile(outputPath);
  for (const [key, value] of Object.entries(outputs)) {
    core.setOutput(key, value);
  }
  const cacheRoot = outputs.cache_root || process.env.CI_RUNNER_CACHE_ROOT || "";
  const slot = outputs.cache_slot || process.env.CI_CACHE_SLOT || "";
  const maxGb = core.getInput("cache-max-gb") || process.env.INPUT_CACHE_MAX_GB || "";
  core.saveState("cache_root", cacheRoot);
  core.saveState("cache_slot", slot);
  core.saveState("cache_claim_token", outputs.cache_claim_token || "");
  core.saveState("cache_max_gb", maxGb);
  core.saveState("isolated", outputs.isolated || "");
  if (result.status !== 0) {
    process.exit(result.status == null ? 1 : result.status);
  }
}

if (require.main === require.cache[eval('__filename')]) {
  try {
    runSetup();
  } catch (err) {
    core.setFailed(errorMessage(err));
  }
}

module.exports = { aliasInputs, applyForkFlag, readOutputFile, setupCommand, actionRoot };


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
 * The input exactly as given, for checks that must match raw `if:` comparisons.
 *
 * @param {string} name
 * @returns {string}
 */
function getRawInput(name) {
  const value = process.env[inputName(name)];
  return value == null ? "" : String(value);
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
 * @param {string} name
 * @param {unknown} value
 */
function saveState(name, value) {
  const text = String(value);
  process.env[`STATE_${name}`] = text;
  if (process.env.GITHUB_STATE) {
    appendFile("GITHUB_STATE", `${name}=${text}`);
  }
}

/**
 * @param {string} name
 * @returns {string}
 */
function getState(name) {
  const value = process.env[`STATE_${name}`];
  return value == null ? "" : String(value);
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

module.exports = { getInput, getRawInput, setOutput, setFailed, info, error, saveState, getState, summary };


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

/** An invalid input or config value. Actions fail on these instead of falling back. */
class InputError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = "InputError";
  }
}

/**
 * @param {unknown} err
 * @returns {boolean}
 */
function isInputError(err) {
  return err instanceof InputError;
}

module.exports = { errorMessage, InputError, isInputError };


/***/ },

/***/ 421
(module) {

module.exports = require("node:child_process");

/***/ },

/***/ 24
(module) {

module.exports = require("node:fs");

/***/ },

/***/ 760
(module) {

module.exports = require("node:path");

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
/******/ 	var __webpack_exports__ = __nccwpck_require__(64);
/******/ 	module.exports = __webpack_exports__;
/******/ 	
/******/ })()
;