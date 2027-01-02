/******/ (() => { // webpackBootstrap
/******/ 	"use strict";
/******/ 	var __webpack_modules__ = ({

/***/ 13
(module, __unused_webpack_exports, __nccwpck_require__) {



const core = __nccwpck_require__(536);
const { errorMessage } = __nccwpck_require__(357);

const DEFAULT_FORCE_PATHS =
  '[".github/**","**/*.lock","**/package-lock.json","**/Cargo.toml","**/package.json","**/pyproject.toml","**/*.csproj","**/*.sln"]';
const DEFAULT_DOCS_PATHS =
  '["**/*.md","docs/**","LICENSE","LICENSE.*",".gitignore"]';

/**
 * @param {unknown} raw
 * @param {string} label
 * @returns {string[]}
 */
function parseList(raw, label) {
  const text = String(raw || "").trim();
  if (!text) {
    return [];
  }
  let value;
  try {
    value = JSON.parse(text);
  } catch (err) {
    throw new Error(`${label} must be a JSON array of strings: ${errorMessage(err)}`);
  }
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new Error(`${label} must be a JSON array of strings`);
  }
  return /** @type {string[]} */ (value);
}

/**
 * @param {string[]} forcePaths
 * @param {string[]} docsPaths
 * @returns {string}
 */
function toYaml(forcePaths, docsPaths) {
  const lines = ["code:"];
  for (const pattern of forcePaths) {
    lines.push(`  - ${JSON.stringify(pattern)}`);
  }
  lines.push("docs:");
  for (const pattern of docsPaths) {
    lines.push(`  - ${JSON.stringify(pattern)}`);
  }
  // `other` is `**` plus a `!` exclusion for every docs path. dorny/paths-filter
  // must run with predicate-quantifier: some-with-excludes. The default `some`
  // treats `**` as a match for every file, so exclusions never apply.
  lines.push("other:");
  lines.push(`  - ${JSON.stringify("**")}`);
  for (const pattern of docsPaths) {
    lines.push(`  - ${JSON.stringify(`!${pattern}`)}`);
  }
  return `${lines.join("\n")}\n`;
}

async function run() {
  const forcePaths = parseList(
    core.getInput("force-full-ci-paths") || DEFAULT_FORCE_PATHS,
    "force-full-ci-paths",
  );
  const docsPaths = parseList(
    core.getInput("docs-paths") || DEFAULT_DOCS_PATHS,
    "docs-paths",
  );
  const yaml = toYaml(forcePaths, docsPaths);
  core.setOutput("filters", yaml);
  core.info(yaml);
}

if (require.main === require.cache[eval('__filename')]) {
  run().catch((err) => core.setFailed(errorMessage(err)));
}

module.exports = {
  parseList,
  toYaml,
  DEFAULT_FORCE_PATHS,
  DEFAULT_DOCS_PATHS,
};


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
/******/ 	var __webpack_exports__ = __nccwpck_require__(13);
/******/ 	module.exports = __webpack_exports__;
/******/ 	
/******/ })()
;