"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { errorMessage } = require("../../../lib/errors");

const pythonDefaults = require("../defaults/python.json");
const csharpDefaults = require("../defaults/csharp.json");
const rustDefaults = require("../defaults/rust.json");
const javascriptDefaults = require("../defaults/javascript.json");

const LANGUAGE_DEFAULTS = {
  python: pythonDefaults,
  csharp: csharpDefaults,
  rust: rustDefaults,
  javascript: javascriptDefaults,
};

const TOP_KEYS = new Set([
  "version",
  "languages",
  "baseline",
  "baseline_override",
  "scope",
  "exclude",
]);
const LANGUAGE_KEYS = new Set(["typecheck", "lint", "rules", "fast", "build"]);
const TOOL_KEYS = new Set(["tool", "version", "args"]);
const OVERRIDE_KEYS = new Set(["reason", "fingerprints", "baseline_sha256", "approvers"]);

/**
 * @param {unknown} value
 * @param {string} label
 * @param {Set<string>} allowed
 */
function assertKnownKeys(value, label, allowed) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${label} must be an object`);
  }
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) {
      throw new Error(`${label} has unknown key ${JSON.stringify(key)}`);
    }
  }
}

/**
 * @param {string} workdir
 * @returns {string[]}
 */
function detectLanguages(workdir) {
  /** @type {string[]} */
  const found = [];
  const has = (/** @type {string} */ name) => fs.existsSync(path.join(workdir, name));
  if (has("pyproject.toml") || has("setup.py") || has("requirements.txt") || globExists(workdir, ".py")) {
    found.push("python");
  }
  if (has("Cargo.toml")) {
    found.push("rust");
  }
  if (globExists(workdir, ".csproj") || globExists(workdir, ".sln")) {
    found.push("csharp");
  }
  if (has("package.json") || has("tsconfig.json") || globExists(workdir, ".ts") || globExists(workdir, ".js")) {
    found.push("javascript");
  }
  return found;
}

/**
 * @param {string} dir
 * @param {string} suffix
 * @returns {boolean}
 */
function globExists(dir, suffix) {
  if (!fs.existsSync(dir)) {
    return false;
  }
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === "node_modules" || entry.name === ".git" || entry.name === ".ci-workflows") {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isFile() && entry.name.endsWith(suffix)) {
      return true;
    }
    if (entry.isDirectory() && globExists(full, suffix)) {
      return true;
    }
  }
  return false;
}

/**
 * @param {unknown} tool
 * @param {string} label
 */
function parseTool(tool, label) {
  if (tool == null) {
    return null;
  }
  assertKnownKeys(tool, label, TOOL_KEYS);
  const obj = /** @type {{ tool?: unknown, version?: unknown, args?: unknown }} */ (tool);
  if (typeof obj.tool !== "string" || !obj.tool) {
    throw new Error(`${label}.tool must be a non-empty string`);
  }
  if (obj.version != null && typeof obj.version !== "string") {
    throw new Error(`${label}.version must be a string`);
  }
  if (obj.args != null && (!Array.isArray(obj.args) || obj.args.some((/** @type {unknown} */ item) => typeof item !== "string"))) {
    throw new Error(`${label}.args must be an array of strings`);
  }
  return {
    tool: obj.tool,
    version: obj.version ? String(obj.version) : "",
    args: Array.isArray(obj.args) ? obj.args.map((item) => String(item)) : [],
  };
}

/**
 * @param {string} workdir
 * @param {string} configPath
 */
function loadConfig(workdir, configPath) {
  const resolved = path.resolve(workdir, configPath);
  /** @type {Record<string, unknown>} */
  let raw = {};
  if (fs.existsSync(resolved)) {
    try {
      raw = JSON.parse(fs.readFileSync(resolved, "utf8"));
    } catch (err) {
      throw new Error(`static-check config is not valid JSON: ${errorMessage(err)}`);
    }
    assertKnownKeys(raw, "static-check config", TOP_KEYS);
    if (raw.version !== 1) {
      throw new Error("static-check config version must be 1");
    }
  } else if (configPath !== ".ci/static-check.json") {
    throw new Error(`static-check config is missing: ${resolved}`);
  }

  const detected = detectLanguages(workdir);
  /** @type {Record<string, unknown>} */
  const languages = {};
  if (raw.languages) {
    if (!raw.languages || typeof raw.languages !== "object" || Array.isArray(raw.languages)) {
      throw new Error("languages must be an object");
    }
    for (const [name, value] of Object.entries(/** @type {Record<string, unknown>} */ (raw.languages))) {
      if (!LANGUAGE_DEFAULTS[/** @type {keyof typeof LANGUAGE_DEFAULTS} */ (name)]) {
        throw new Error(`unknown language ${JSON.stringify(name)}`);
      }
      assertKnownKeys(value, `languages.${name}`, LANGUAGE_KEYS);
      const lang = /** @type {Record<string, unknown>} */ (value);
      const defaults = /** @type {Record<string, unknown>} */ (
        LANGUAGE_DEFAULTS[/** @type {keyof typeof LANGUAGE_DEFAULTS} */ (name)]
      );
      languages[name] = {
        ...defaults,
        typecheck: Object.prototype.hasOwnProperty.call(lang, "typecheck")
          ? parseTool(lang.typecheck, `languages.${name}.typecheck`)
          : defaults.typecheck || null,
        lint: Object.prototype.hasOwnProperty.call(lang, "lint")
          ? parseTool(lang.lint, `languages.${name}.lint`)
          : defaults.lint || null,
        fast: Object.prototype.hasOwnProperty.call(lang, "fast")
          ? parseTool(lang.fast, `languages.${name}.fast`)
          : defaults.fast || null,
        build: Object.prototype.hasOwnProperty.call(lang, "build")
          ? parseTool(lang.build, `languages.${name}.build`)
          : defaults.build || null,
        rules: Object.prototype.hasOwnProperty.call(lang, "rules")
          ? parseRules(lang.rules, `languages.${name}.rules`)
          : defaults.rules || [],
      };
    }
  } else {
    for (const name of detected) {
      languages[name] = { ...LANGUAGE_DEFAULTS[/** @type {keyof typeof LANGUAGE_DEFAULTS} */ (name)] };
    }
  }

  const scope = raw.scope == null ? "changed" : raw.scope;
  if (scope !== "all" && scope !== "changed") {
    throw new Error(`scope must be all or changed; got ${JSON.stringify(scope)}`);
  }
  if (raw.exclude != null && (!Array.isArray(raw.exclude) || raw.exclude.some((/** @type {unknown} */ item) => typeof item !== "string"))) {
    throw new Error("exclude must be an array of strings");
  }
  if (raw.baseline != null && typeof raw.baseline !== "string") {
    throw new Error("baseline must be a string path");
  }
  if (raw.baseline_override != null && typeof raw.baseline_override !== "string") {
    throw new Error("baseline_override must be a string path");
  }

  return {
    version: 1,
    languages,
    baseline: typeof raw.baseline === "string" ? raw.baseline : ".ci/static-check-baseline.json",
    baselineOverride:
      typeof raw.baseline_override === "string"
        ? raw.baseline_override
        : ".ci/static-check-baseline-override.json",
    scope,
    exclude: Array.isArray(raw.exclude) ? raw.exclude.map((item) => String(item)) : [],
    configPath: fs.existsSync(resolved) ? resolved : "",
  };
}

/**
 * @param {unknown} rules
 * @param {string} label
 * @returns {string[]}
 */
function parseRules(rules, label) {
  if (rules == null) {
    return [];
  }
  if (!Array.isArray(rules) || rules.some((/** @type {unknown} */ item) => typeof item !== "string")) {
    throw new Error(`${label} must be an array of strings`);
  }
  return rules.map((item) => String(item));
}

/**
 * @param {string} workdir
 * @param {string} overridePath
 */
function loadOverride(workdir, overridePath) {
  const resolved = path.resolve(workdir, overridePath);
  if (!fs.existsSync(resolved)) {
    return null;
  }
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(resolved, "utf8"));
  } catch (err) {
    throw new Error(`baseline override is not valid JSON: ${errorMessage(err)}`);
  }
  assertKnownKeys(raw, "baseline override", OVERRIDE_KEYS);
  if (typeof raw.reason !== "string" || !raw.reason.trim()) {
    throw new Error("baseline override reason is required");
  }
  if (raw.fingerprints != null && (!Array.isArray(raw.fingerprints) || raw.fingerprints.some((/** @type {unknown} */ item) => typeof item !== "string"))) {
    throw new Error("baseline override fingerprints must be an array of strings");
  }
  if (raw.baseline_sha256 != null && typeof raw.baseline_sha256 !== "string") {
    throw new Error("baseline override baseline_sha256 must be a string");
  }
  return {
    reason: raw.reason,
    fingerprints: Array.isArray(raw.fingerprints)
      ? raw.fingerprints.map((/** @type {unknown} */ item) => String(item))
      : [],
    baselineSha256: typeof raw.baseline_sha256 === "string" ? raw.baseline_sha256 : "",
    path: resolved,
  };
}

module.exports = {
  LANGUAGE_DEFAULTS,
  detectLanguages,
  loadConfig,
  loadOverride,
};
