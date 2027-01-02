/******/ (() => { // webpackBootstrap
/******/ 	"use strict";
/******/ 	var __webpack_modules__ = ({

/***/ 712
(module, __unused_webpack_exports, __nccwpck_require__) {



const fs = __nccwpck_require__(24);
const path = __nccwpck_require__(760);
const { spawnSync } = __nccwpck_require__(421);

/**
 * @param {string} text
 * @returns {{ pattern: string, owners: string[] }[]}
 */
function parseCodeowners(text) {
  /** @type {{ pattern: string, owners: string[] }[]} */
  const rows = [];
  for (const raw of String(text || "").split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, "").trim();
    if (!line) {
      continue;
    }
    const parts = line.split(/\s+/);
    const pattern = parts.shift();
    if (!pattern) {
      continue;
    }
    rows.push({
      pattern,
      owners: parts.map((item) => item.replace(/^@/, "").toLowerCase()),
    });
  }
  return rows;
}

/**
 * @param {string} filePath
 * @param {string} pattern
 * @returns {boolean}
 */
function matchOwnerPattern(filePath, pattern) {
  const normalized = filePath.replace(/\\/g, "/");
  const pat = pattern.replace(/\\/g, "/").replace(/^\//, "");
  if (pat === "*" || pat === "**") {
    return true;
  }
  if (pat.endsWith("/")) {
    return normalized.startsWith(pat) || normalized.includes(`/${pat}`);
  }
  if (!pat.includes("*")) {
    return normalized === pat || normalized.endsWith(`/${pat}`);
  }
  const escaped = pat.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*\*/g, ".*").replace(/\*/g, "[^/]*");
  return new RegExp(`^${escaped}$`).test(normalized) || new RegExp(`(?:^|/)${escaped}$`).test(normalized);
}

/**
 * Approvers in GitHub's lookup order. With a base commit, the file is read
 * from that commit so a pull request cannot nominate its own approver.
 * @param {string} workdir
 * @param {string} overrideRel
 * @param {string} [baseSha]
 * @returns {string[]}
 */
function codeOwnersFor(workdir, overrideRel, baseSha) {
  for (const rel of [".github/CODEOWNERS", "CODEOWNERS", "docs/CODEOWNERS"]) {
    let text;
    if (baseSha) {
      const shown = spawnSync("git", ["show", `${baseSha}:${rel}`], { cwd: workdir, encoding: "utf8" });
      if (shown.status !== 0) {
        continue;
      }
      text = shown.stdout;
    } else {
      const file = path.join(workdir, rel);
      if (!fs.existsSync(file)) {
        continue;
      }
      text = fs.readFileSync(file, "utf8");
    }
    const rows = parseCodeowners(text);
    /** @type {string[]} */
    let owners = [];
    for (const row of rows) {
      if (matchOwnerPattern(overrideRel, row.pattern)) {
        owners = row.owners;
      }
    }
    return owners;
  }
  return [];
}

/**
 * @param {{ token?: string, repo?: string, pullNumber?: string, headSha?: string, owner?: string, overrideRel: string, workdir: string, baseSha?: string, apiUrl?: string, fetchImpl?: typeof fetch }} input
 * @returns {Promise<{ approved: boolean, reason: string }>}
 */
async function verifyApproval(input) {
  if (!input.token || !input.repo || !input.pullNumber || !input.headSha) {
    return { approved: false, reason: "approval cannot be verified without a pull request token, repo, number, and head SHA" };
  }
  const fetchFn = input.fetchImpl || globalThis.fetch;
  if (typeof fetchFn !== "function") {
    return { approved: false, reason: "approval cannot be verified because fetch is unavailable" };
  }
  const base = String(input.apiUrl || "https://api.github.com").replace(/\/$/, "");
  const url = `${base}/repos/${input.repo}/pulls/${input.pullNumber}/reviews?per_page=100`;
  const response = await fetchFn(url, {
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${input.token}`,
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "AppSprout-dev-static-check",
    },
  });
  if (!response.ok) {
    return { approved: false, reason: `approval API returned ${response.status}` };
  }
  const reviews = await response.json();
  if (!Array.isArray(reviews)) {
    return { approved: false, reason: "approval API did not return a review list" };
  }
  const allowed = new Set(codeOwnersFor(input.workdir, input.overrideRel, input.baseSha));
  if (input.owner) {
    allowed.add(String(input.owner).toLowerCase());
  }
  if (!allowed.size) {
    return { approved: false, reason: "no repository owner or CODEOWNERS entry is available to approve the override" };
  }
  /** @type {Map<string, { state: string, commit: string }>} */
  const latest = new Map();
  for (const review of reviews) {
    const login = String(((review && review.user) || {}).login || "").toLowerCase();
    const state = String((review && review.state) || "");
    const commit = String((review && review.commit_id) || "");
    if (!login || state === "COMMENTED" || state === "PENDING") {
      continue;
    }
    latest.set(login, { state, commit });
  }
  for (const [login, review] of latest) {
    if (review.state === "APPROVED" && review.commit === input.headSha && allowed.has(login)) {
      return { approved: true, reason: `${login} approved ${input.headSha}` };
    }
  }
  return { approved: false, reason: "no owner or code-owner approval of the current head commit" };
}

module.exports = { parseCodeowners, codeOwnersFor, verifyApproval, matchOwnerPattern };


/***/ },

/***/ 980
(module, __unused_webpack_exports, __nccwpck_require__) {



const crypto = __nccwpck_require__(598);
const fs = __nccwpck_require__(24);
const path = __nccwpck_require__(760);
const { spawnSync } = __nccwpck_require__(421);

/**
 * @param {string | Buffer} text
 * @returns {string}
 */
function sha256(text) {
  return crypto.createHash("sha256").update(text).digest("hex");
}

/**
 * @param {string} line
 * @returns {string}
 */
function normalizeLine(line) {
  return String(line || "").trim().replace(/\s+/g, " ");
}

/**
 * @param {{ file: string, line: number }} finding
 * @param {string} workdir
 * @returns {string}
 */
function lineHash(finding, workdir) {
  const filePath = path.resolve(workdir, finding.file);
  let line = "";
  if (fs.existsSync(filePath)) {
    const lines = fs.readFileSync(filePath, "utf8").split(/\r?\n/);
    line = lines[Math.max(0, finding.line - 1)] || "";
  }
  return sha256(normalizeLine(line));
}

/**
 * @param {string} rule
 * @param {string} file
 * @param {string} hash
 * @returns {string}
 */
function fingerprintId(rule, file, hash) {
  return `${rule}:${file.replace(/\\/g, "/")}:${hash}`;
}

/**
 * @param {string} filePath
 */
function readBaseline(filePath) {
  if (!filePath || !fs.existsSync(filePath)) {
    return { version: 1, entries: [] };
  }
  const raw = JSON.parse(fs.readFileSync(filePath, "utf8"));
  if (!raw || raw.version !== 1 || !Array.isArray(raw.entries)) {
    throw new Error(`baseline ${filePath} must have version 1 and an entries array`);
  }
  for (const entry of raw.entries) {
    if (!entry || typeof entry.rule !== "string" || typeof entry.path !== "string" || typeof entry.hash !== "string") {
      throw new Error(`baseline ${filePath} entries need rule, path, and hash`);
    }
  }
  return raw;
}

/**
 * @param {{ rule: string, path: string, hash: string, count?: number }[]} entries
 * @returns {Map<string, number>}
 */
function countMap(entries) {
  /** @type {Map<string, number>} */
  const map = new Map();
  for (const entry of entries || []) {
    const key = `${entry.rule}\0${entry.path}\0${entry.hash}`;
    map.set(key, (map.get(key) || 0) + (entry.count || 1));
  }
  return map;
}

/**
 * @param {string} workdir
 * @param {string} relPath
 * @param {string} baseSha
 * @returns {string | null}
 */
function readGitFile(workdir, relPath, baseSha) {
  if (!baseSha) {
    return null;
  }
  const result = spawnSync("git", ["show", `${baseSha}:${relPath.replace(/\\/g, "/")}`], {
    cwd: workdir,
    encoding: "utf8",
  });
  if (result.status !== 0) {
    return null;
  }
  return result.stdout;
}

/**
 * @param {string} workdir
 * @param {string} sha
 * @returns {boolean}
 */
function commitExists(workdir, sha) {
  if (!sha) {
    return false;
  }
  const result = spawnSync("git", ["cat-file", "-e", `${sha}^{commit}`], {
    cwd: workdir,
    encoding: "utf8",
  });
  return result.status === 0;
}

/**
 * @param {string} workdir
 * @param {string} baseSha
 * @returns {string[]}
 */
function changedFiles(workdir, baseSha) {
  if (!baseSha) {
    return [];
  }
  const result = spawnSync("git", ["diff", "--name-only", `${baseSha}...HEAD`], {
    cwd: workdir,
    encoding: "utf8",
  });
  const text = result.status === 0 ? result.stdout : "";
  if (result.status !== 0) {
    const fallback = spawnSync("git", ["diff", "--name-only", baseSha], {
      cwd: workdir,
      encoding: "utf8",
    });
    if (fallback.status !== 0) {
      return [];
    }
    return fallback.stdout.split(/\r?\n/).filter(Boolean).map((item) => item.replace(/\\/g, "/"));
  }
  return text.split(/\r?\n/).filter(Boolean).map((item) => item.replace(/\\/g, "/"));
}

/**
 * @param {string} workdir
 * @param {string} baseSha
 * @returns {string}
 */
function mergeBase(workdir, baseSha) {
  if (!baseSha) {
    return "";
  }
  const result = spawnSync("git", ["merge-base", baseSha, "HEAD"], {
    cwd: workdir,
    encoding: "utf8",
  });
  if (result.status === 0 && result.stdout.trim()) {
    return result.stdout.trim();
  }
  return baseSha;
}

module.exports = {
  sha256,
  lineHash,
  fingerprintId,
  readBaseline,
  countMap,
  readGitFile,
  commitExists,
  changedFiles,
  mergeBase,
};


/***/ },

/***/ 961
(module, __unused_webpack_exports, __nccwpck_require__) {



const fs = __nccwpck_require__(24);
const path = __nccwpck_require__(760);
const { errorMessage } = __nccwpck_require__(357);

const pythonDefaults = __nccwpck_require__(447);
const csharpDefaults = __nccwpck_require__(662);
const rustDefaults = __nccwpck_require__(711);
const javascriptDefaults = __nccwpck_require__(214);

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


/***/ },

/***/ 499
(module, __unused_webpack_exports, __nccwpck_require__) {



const fs = __nccwpck_require__(24);
const path = __nccwpck_require__(760);
const core = __nccwpck_require__(536);
const { errorMessage } = __nccwpck_require__(357);
const { runStaticCheck, writeErrorReport } = __nccwpck_require__(614);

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

if (require.main === require.cache[eval('__filename')]) {
  run();
}

module.exports = { run };


/***/ },

/***/ 204
(module, __unused_webpack_exports, __nccwpck_require__) {



const path = __nccwpck_require__(760);

/**
 * @typedef {{ tool: string, rule: string, severity: string, file: string, line: number, column: number, message: string, baseline: boolean, kind: "type" | "lint" | "rule" }} Finding
 */

/**
 * @param {string} workdir
 * @param {string} filePath
 * @returns {string}
 */
function relativeFile(workdir, filePath) {
  const resolved = path.resolve(workdir, filePath);
  const rel = path.relative(workdir, resolved);
  return (rel || filePath).replace(/\\/g, "/");
}

/**
 * @param {string} text
 * @returns {unknown}
 */
function parseJson(text) {
  const trimmed = String(text || "").trim();
  if (!trimmed) {
    return [];
  }
  return JSON.parse(trimmed);
}

/**
 * @param {string} stdout
 * @param {string} workdir
 * @returns {Finding[]}
 */
function parseTy(stdout, workdir) {
  const rows = parseJson(stdout);
  if (!Array.isArray(rows)) {
    throw new Error("ty output is not a JSON array");
  }
  return rows.map((row) => {
    const item = /** @type {{ check_name?: string, description?: string, severity?: string, location?: { path?: string, positions?: { begin?: { line?: number, column?: number } } } }} */ (
      row
    );
    const begin = (((item.location || {}).positions || {}).begin) || {};
    return {
      tool: "ty",
      rule: String(item.check_name || "ty"),
      severity: "error",
      file: relativeFile(workdir, String((item.location || {}).path || "")),
      line: Number(begin.line || 1),
      column: Number(begin.column || 1),
      message: String(item.description || item.check_name || "ty finding"),
      baseline: false,
      kind: "type",
    };
  });
}

/**
 * @param {string} stdout
 * @param {string} workdir
 * @returns {Finding[]}
 */
function parseRuff(stdout, workdir) {
  const rows = parseJson(stdout);
  if (!Array.isArray(rows)) {
    throw new Error("ruff output is not a JSON array");
  }
  return rows.map((row) => {
    const item = /** @type {{ code?: string, name?: string, message?: string, filename?: string, location?: { row?: number, column?: number }, severity?: string }} */ (
      row
    );
    return {
      tool: "ruff",
      rule: String(item.code || item.name || "ruff"),
      severity: String(item.severity || "error"),
      file: relativeFile(workdir, String(item.filename || "")),
      line: Number((item.location || {}).row || 1),
      column: Number((item.location || {}).column || 1),
      message: String(item.message || item.name || "ruff finding"),
      baseline: false,
      kind: "lint",
    };
  });
}

/**
 * @param {string} stdout
 * @param {string} workdir
 * @returns {Finding[]}
 */
function parseAstGrep(stdout, workdir) {
  const rows = parseJson(stdout);
  if (!Array.isArray(rows)) {
    throw new Error("ast-grep output is not a JSON array");
  }
  return rows.map((row) => {
    const item = /** @type {{ ruleId?: string, message?: string, severity?: string, file?: string, range?: { start?: { line?: number, column?: number } } }} */ (
      row
    );
    const start = (item.range || {}).start || {};
    return {
      tool: "ast-grep",
      rule: String(item.ruleId || "ast-grep"),
      severity: String(item.severity || "error"),
      file: relativeFile(workdir, String(item.file || "")),
      line: Number(start.line || 0) + 1,
      column: Number(start.column || 0) + 1,
      message: String(item.message || item.ruleId || "ast-grep finding"),
      baseline: false,
      kind: "rule",
    };
  });
}

/**
 * @param {string} stdout
 * @param {string} stderr
 * @param {string} workdir
 * @returns {Finding[]}
 */
function parseTsc(stdout, stderr, workdir) {
  const text = `${stdout || ""}\n${stderr || ""}`;
  /** @type {Finding[]} */
  const findings = [];
  const pattern = /^(.+)\((\d+),(\d+)\):\s+(error|warning)\s+(TS\d+):\s+(.*)$/;
  for (const line of text.split(/\r?\n/)) {
    const match = pattern.exec(line.trim());
    if (!match) {
      continue;
    }
    findings.push({
      tool: "tsc",
      rule: match[5],
      severity: match[4] === "warning" ? "warning" : "error",
      file: relativeFile(workdir, match[1]),
      line: Number(match[2]),
      column: Number(match[3]),
      message: match[6],
      baseline: false,
      kind: "type",
    });
  }
  return findings;
}

module.exports = { parseTy, parseRuff, parseAstGrep, parseTsc, relativeFile };


/***/ },

/***/ 722
(module, __unused_webpack_exports, __nccwpck_require__) {



const { countMap, fingerprintId } = __nccwpck_require__(980);

/**
 * @typedef {{ rule: string, path: string, hash: string, count?: number }} BaselineEntry
 */

/**
 * @param {{ current: BaselineEntry[], base: BaselineEntry[] | null, override: { fingerprints: string[], baselineSha256: string, reason: string } | null, currentBaselineSha256: string, approval: { approved: boolean, reason: string }, local: boolean }} input
 */
function evaluateBaselineGrowth(input) {
  const currentCounts = countMap(input.current);
  const baseCounts = input.base == null ? new Map() : countMap(input.base);
  /** @type {string[]} */
  const added = [];
  for (const [key, count] of currentCounts.entries()) {
    const previous = baseCounts.get(key) || 0;
    if (count > previous) {
      const [rule, file, hash] = key.split("\0");
      added.push(fingerprintId(rule, file, hash));
    }
  }

  if (!added.length) {
    return { ok: true, added, pendingApproval: false, message: "baseline did not grow" };
  }

  const firstBaseline = input.base == null || input.base.length === 0;
  if (!input.override) {
    return {
      ok: false,
      added,
      pendingApproval: false,
      message: firstBaseline
        ? "initial baseline requires an override that names the baseline SHA-256"
        : "baseline grew without an approved override",
    };
  }

  if (firstBaseline) {
    if (!input.override.baselineSha256 || input.override.baselineSha256 !== input.currentBaselineSha256) {
      return {
        ok: false,
        added,
        pendingApproval: false,
        message: "initial baseline override must name the SHA-256 of the baseline file",
      };
    }
  } else {
    const listed = new Set(input.override.fingerprints);
    const missing = added.filter((item) => !listed.has(item));
    if (missing.length) {
      return {
        ok: false,
        added,
        pendingApproval: false,
        message: "baseline override does not list every added fingerprint",
      };
    }
  }

  if (input.local) {
    return {
      ok: true,
      added,
      pendingApproval: true,
      message: `baseline override still needs approval: ${input.override.reason}`,
    };
  }

  if (!input.approval.approved) {
    return {
      ok: false,
      added,
      pendingApproval: false,
      message: `baseline override is not approved: ${input.approval.reason}`,
    };
  }

  return {
    ok: true,
    added,
    pendingApproval: false,
    message: `baseline growth approved: ${input.override.reason}`,
  };
}

/**
 * @param {{ findings: { tool?: string, rule: string, severity?: string, file: string, line?: number, column?: number, message?: string, kind: string }[], hashes: string[], baselineEntries: BaselineEntry[], scope: string, changed: Set<string> }} input
 */
function applyBaseline(input) {
  const remaining = countMap(input.baselineEntries);
  let baselineFindings = 0;
  let newFindings = 0;
  const findings = input.findings.map((finding, index) => {
    const hash = input.hashes[index];
    const key = `${finding.rule}\0${finding.file}\0${hash}`;
    const available = remaining.get(key) || 0;
    const inBaseline = available > 0;
    if (inBaseline) {
      remaining.set(key, available - 1);
      baselineFindings += 1;
    }
    const unchangedLint =
      input.scope === "changed" &&
      finding.kind !== "type" &&
      input.changed.size > 0 &&
      !input.changed.has(finding.file);
    const countsAsNew = !inBaseline && !unchangedLint;
    if (countsAsNew) {
      newFindings += 1;
    }
    return { ...finding, baseline: inBaseline, fails: countsAsNew, hash };
  });
  return { findings, baselineFindings, newFindings };
}

module.exports = { evaluateBaselineGrowth, applyBaseline };


/***/ },

/***/ 614
(module, __unused_webpack_exports, __nccwpck_require__) {



const fs = __nccwpck_require__(24);
const path = __nccwpck_require__(760);
/** @type {(patterns: string[], options?: { dot?: boolean }) => (input: string) => boolean} */
const picomatch = __nccwpck_require__(6);
const { errorMessage } = __nccwpck_require__(357);
const { writeJson } = __nccwpck_require__(62);
const { loadConfig, loadOverride } = __nccwpck_require__(961);
const {
  lineHash,
  readBaseline,
  readGitFile,
  commitExists,
  changedFiles,
  mergeBase,
  sha256,
} = __nccwpck_require__(980);
const { applyBaseline, evaluateBaselineGrowth } = __nccwpck_require__(722);
const { verifyApproval } = __nccwpck_require__(712);
const { ensureTool, runTool, findTsc, commandExists } = __nccwpck_require__(848);
const { parseTy, parseRuff, parseAstGrep, parseTsc } = __nccwpck_require__(204);

/**
 * @typedef {import("./parse").Finding} Finding
 */

/**
 * @param {string} value
 * @param {string} name
 * @param {string[]} allowed
 * @param {string} fallback
 */
function parseEnum(value, name, allowed, fallback) {
  const text = String(value || "").trim() || fallback;
  if (!allowed.includes(text)) {
    throw new Error(`${name} must be ${allowed.join("|")}; got ${JSON.stringify(value)}`);
  }
  return text;
}

/**
 * @param {string} workdir
 * @param {string[]} patterns
 * @returns {(file: string) => boolean}
 */
function excludeMatcher(workdir, patterns) {
  if (!patterns.length) {
    return () => false;
  }
  const match = picomatch(patterns, { dot: true });
  return (file) => match(file.replace(/\\/g, "/"));
}

/**
 * @param {string} dir
 * @returns {string[]}
 */
function listRuleFiles(dir) {
  if (!fs.existsSync(dir)) {
    throw new Error(`rules path is missing: ${dir}`);
  }
  const stat = fs.statSync(dir);
  if (stat.isFile()) {
    return [dir];
  }
  /** @type {string[]} */
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...listRuleFiles(full));
    } else if (entry.name.endsWith(".yml") || entry.name.endsWith(".yaml")) {
      out.push(full);
    }
  }
  return out.sort();
}

/**
 * @param {string} language
 * @param {string} stage
 * @returns {boolean}
 */
function runFastChecks(language, stage) {
  if (stage === "build") {
    return false;
  }
  return true;
}

/**
 * @param {string} language
 * @param {string} stage
 */
function runBuildChecks(language, stage) {
  if (language !== "csharp" && language !== "rust") {
    return false;
  }
  return stage === "build" || stage === "all";
}

/**
 * @param {{ workdir: string, configPath: string, mode: string, scope: string, stage: string, baseSha: string, local: boolean, token?: string, repo?: string, pullNumber?: string, headSha?: string, owner?: string, apiUrl?: string, fetchImpl?: typeof fetch, reportPath?: string }} options
 */
async function runStaticCheck(options) {
  const workdir = path.resolve(options.workdir || ".");
  const mode = parseEnum(options.mode, "mode", ["enforce", "report"], "enforce");
  const stage = parseEnum(options.stage, "stage", ["auto", "fast", "build", "all"], "auto");
  const resolvedStage = stage === "auto" ? "all" : stage;
  const config = loadConfig(workdir, options.configPath || ".ci/static-check.json");
  const scope = parseEnum(options.scope || config.scope, "scope", ["all", "changed"], config.scope);
  const excluded = excludeMatcher(workdir, config.exclude);
  /** @type {Finding[]} */
  const findings = [];
  /** @type {{ name: string, version: string }[]} */
  const tools = [];

  const languages = Object.keys(config.languages);
  if (!languages.length) {
    throw new Error("static-check found no languages to check");
  }

  for (const language of languages) {
    const lang = /** @type {{ typecheck?: { tool: string, args: string[] } | null, lint?: { tool: string, args: string[] } | null, fast?: { tool: string, args?: string[] } | null, build?: { tool: string, args: string[] } | null, rules?: string[] }} */ (
      config.languages[language]
    );
    if (runFastChecks(language, resolvedStage)) {
      if (lang.typecheck) {
        findings.push(...(await runTypecheck(language, lang.typecheck, workdir, tools)));
      }
      if (lang.lint && lang.lint.tool !== "ast-grep") {
        findings.push(...(await runLint(language, lang.lint, workdir, tools)));
      }
      const wantsAstGrep =
        (lang.lint && lang.lint.tool === "ast-grep") ||
        Boolean(lang.fast) ||
        (Array.isArray(lang.rules) && lang.rules.length > 0);
      if (wantsAstGrep) {
        findings.push(...(await runAstGrep(lang, workdir, tools)));
      }
    }
    if (runBuildChecks(language, resolvedStage) && lang.build) {
      findings.push(...runCompiler(language, lang.build, workdir, tools));
    }
  }

  const visible = findings.filter((item) => !excluded(item.file));
  const hashes = visible.map((item) => lineHash(item, workdir));
  const baselinePath = path.resolve(workdir, config.baseline);
  const baseline = readBaseline(fs.existsSync(baselinePath) ? baselinePath : "");
  const requestedBase = options.baseSha || "";
  const baseSha = mergeBase(workdir, requestedBase);
  const baselineExists = fs.existsSync(baselinePath);
  if (baselineExists && (!baseSha || !commitExists(workdir, baseSha))) {
    throw new Error(
      `static-check cannot read base commit ${requestedBase || "(missing)"}; fetch that commit before checking a repository that already has a baseline`,
    );
  }
  /** @type {{ rule: string, path: string, hash: string, count?: number }[] | null} */
  let baseEntries = null;
  if (baseSha && commitExists(workdir, baseSha)) {
    const baseText = readGitFile(workdir, config.baseline, baseSha);
    if (baseText != null) {
      const parsed = JSON.parse(baseText);
      baseEntries = Array.isArray(parsed.entries) ? parsed.entries : [];
    }
  }
  const changed = new Set(changedFiles(workdir, baseSha));
  const applied = applyBaseline({
    findings: visible,
    hashes,
    baselineEntries: baseline.entries,
    scope,
    changed,
  });

  const override = loadOverride(workdir, config.baselineOverride);
  const currentSha = baselineExists ? sha256(fs.readFileSync(baselinePath)) : "";
  let growth = {
    ok: true,
    added: /** @type {string[]} */ ([]),
    pendingApproval: false,
    message: "no baseline file",
  };
  if (baselineExists) {
    const approval = options.local
      ? { approved: false, reason: "local run" }
      : await verifyApproval({
          token: options.token,
          repo: options.repo,
          pullNumber: options.pullNumber,
          headSha: options.headSha,
          owner: options.owner,
          overrideRel: config.baselineOverride,
          workdir,
          baseSha,
          apiUrl: options.apiUrl,
          fetchImpl: options.fetchImpl,
        });
    growth = evaluateBaselineGrowth({
      current: baseline.entries,
      base: baseEntries,
      override,
      currentBaselineSha256: currentSha,
      approval,
      local: Boolean(options.local),
    });
  }

  const failing = applied.findings.filter((item) => item.fails);
  let result = "pass";
  if (!growth.ok) {
    result = "fail";
  } else if (failing.length) {
    result = "fail";
  }

  const report = {
    schema_version: "1.0.0",
    result,
    mode,
    scope,
    stage: resolvedStage,
    tools,
    findings: applied.findings.map((item) => {
      const finding = /** @type {Finding & { baseline: boolean }} */ (item);
      return {
        tool: finding.tool,
        rule: finding.rule,
        severity: finding.severity,
        file: finding.file,
        line: finding.line,
        column: finding.column,
        message: finding.message,
        baseline: finding.baseline,
      };
    }),
    new_findings: applied.newFindings,
    baseline_findings: applied.baselineFindings,
    baseline_growth: growth,
  };
  const reportPath = path.resolve(workdir, options.reportPath || "static-check.json");
  writeJson(reportPath, report);

  const enforceFail = mode === "enforce" && (failing.length > 0 || !growth.ok);
  return {
    result,
    findings: applied.findings.length,
    newFindings: applied.newFindings,
    baselineFindings: applied.baselineFindings,
    reportPath,
    report,
    enforceFail,
    growth,
  };
}

/**
 * @param {string} language
 * @param {{ tool: string, args: string[] }} spec
 * @param {string} workdir
 * @param {{ name: string, version: string }[]} tools
 * @returns {Promise<Finding[]>}
 */
async function runTypecheck(language, spec, workdir, tools) {
  if (spec.tool === "ty") {
    const tool = await ensureTool("ty");
    tools.push({ name: "ty", version: tool.version });
    const args = ["check", "--output-format", "gitlab", ...(spec.args.filter((item) => item !== "check"))];
    const ran = runTool(tool.path, args, workdir);
    if (ran.error) {
      throw new Error(`ty failed to start: ${errorMessage(ran.error)}`);
    }
    if (ran.status !== 0 && ran.status !== 1) {
      throw new Error(`ty errored: ${ran.stderr || ran.stdout || `exit ${ran.status}`}`);
    }
    return parseTy(ran.stdout, workdir);
  }
  if (spec.tool === "tsc") {
    if (!fs.existsSync(path.join(workdir, "tsconfig.json"))) {
      return [];
    }
    const tsc = findTsc(workdir);
    if (!tsc) {
      throw new Error("missing tool tsc: install the project's TypeScript before running static-check");
    }
    tools.push({ name: "tsc", version: "project" });
    const ran = runTool(tsc.command, [...tsc.prefix, "--noEmit", "--pretty", "false", ...spec.args.filter((item) => item !== "--noEmit")], workdir);
    if (ran.error) {
      throw new Error(`tsc failed to start: ${errorMessage(ran.error)}`);
    }
    const parsed = parseTsc(ran.stdout, ran.stderr, workdir);
    if (ran.status !== 0 && !parsed.length) {
      throw new Error(`tsc errored: ${ran.stderr || ran.stdout || `exit ${ran.status}`}`);
    }
    return parsed;
  }
  throw new Error(`unsupported typecheck tool ${spec.tool} for ${language}`);
}

/**
 * @param {string} language
 * @param {{ tool: string, args: string[] }} spec
 * @param {string} workdir
 * @param {{ name: string, version: string }[]} tools
 * @returns {Promise<Finding[]>}
 */
async function runLint(language, spec, workdir, tools) {
  if (spec.tool === "ruff") {
    const tool = await ensureTool("ruff");
    tools.push({ name: "ruff", version: tool.version });
    const args = ["check", "--output-format", "json", ...(spec.args.filter((item) => item !== "check"))];
    const ran = runTool(tool.path, args, workdir);
    if (ran.error) {
      throw new Error(`ruff failed to start: ${errorMessage(ran.error)}`);
    }
    if (ran.status !== 0 && ran.status !== 1) {
      throw new Error(`ruff errored: ${ran.stderr || ran.stdout || `exit ${ran.status}`}`);
    }
    return parseRuff(ran.stdout || "[]", workdir);
  }
  if (spec.tool === "ast-grep") {
    return runAstGrep({ rules: [] }, workdir, tools);
  }
  throw new Error(`unsupported lint tool ${spec.tool} for ${language}`);
}

/**
 * @param {{ rules?: string[] }} lang
 * @param {string} workdir
 * @param {{ name: string, version: string }[]} tools
 * @returns {Promise<Finding[]>}
 */
async function runAstGrep(lang, workdir, tools) {
  const rules = Array.isArray(lang.rules) ? lang.rules : [];
  if (!rules.length) {
    return [];
  }
  const tool = await ensureTool("ast-grep");
  if (!tools.some((item) => item.name === "ast-grep")) {
    tools.push({ name: "ast-grep", version: tool.version });
  }
  /** @type {Finding[]} */
  const findings = [];
  for (const rulePath of rules) {
    const files = listRuleFiles(path.resolve(workdir, rulePath));
    for (const file of files) {
      const ran = runTool(tool.path, ["scan", "--json", "--rule", file, workdir], workdir);
      if (ran.error) {
        throw new Error(`ast-grep failed to start: ${errorMessage(ran.error)}`);
      }
      if (ran.status !== 0 && ran.status !== 1) {
        throw new Error(`ast-grep errored: ${ran.stderr || ran.stdout || `exit ${ran.status}`}`);
      }
      findings.push(...parseAstGrep(ran.stdout || "[]", workdir));
    }
  }
  return findings;
}

/**
 * @param {string} language
 * @param {{ tool: string, args: string[] }} spec
 * @param {string} workdir
 * @param {{ name: string, version: string }[]} tools
 * @returns {Finding[]}
 */
function runCompiler(language, spec, workdir, tools) {
  if (language === "csharp") {
    if (!commandExists("dotnet")) {
      throw new Error("missing tool dotnet");
    }
    tools.push({ name: "dotnet", version: "path" });
    const ran = runTool("dotnet", spec.args.length ? spec.args : ["build"], workdir);
    if (ran.error) {
      throw new Error(`dotnet failed to start: ${errorMessage(ran.error)}`);
    }
    if (ran.status !== 0) {
      return [
        {
          tool: "dotnet",
          rule: "build",
          severity: "error",
          file: ".",
          line: 1,
          column: 1,
          message: (ran.stdout || ran.stderr || "dotnet build failed").split(/\r?\n/).filter(Boolean).slice(-1)[0],
          baseline: false,
          kind: "type",
        },
      ];
    }
    return [];
  }
  if (language === "rust") {
    if (!commandExists("cargo")) {
      throw new Error("missing tool cargo");
    }
    tools.push({ name: "clippy", version: "path" });
    const ran = runTool("cargo", spec.args.length ? spec.args : ["clippy", "--all-targets", "--", "-D", "warnings"], workdir);
    if (ran.error) {
      throw new Error(`cargo failed to start: ${errorMessage(ran.error)}`);
    }
    if (ran.status !== 0) {
      return [
        {
          tool: "clippy",
          rule: "clippy",
          severity: "error",
          file: ".",
          line: 1,
          column: 1,
          message: (ran.stderr || ran.stdout || "cargo clippy failed").split(/\r?\n/).filter(Boolean).slice(-1)[0],
          baseline: false,
          kind: "type",
        },
      ];
    }
    return [];
  }
  return [];
}

/**
 * @param {unknown} err
 * @param {string} reportPath
 */
function writeErrorReport(err, reportPath) {
  const report = {
    schema_version: "1.0.0",
    result: "error",
    findings: [],
    message: errorMessage(err),
  };
  writeJson(reportPath, report);
  return report;
}

module.exports = { runStaticCheck, writeErrorReport, parseEnum };


/***/ },

/***/ 848
(module, __unused_webpack_exports, __nccwpck_require__) {



const crypto = __nccwpck_require__(598);
const fs = __nccwpck_require__(24);
const os = __nccwpck_require__(161);
const path = __nccwpck_require__(760);
const { spawnSync } = __nccwpck_require__(421);
const toolsManifest = __nccwpck_require__(20);

/**
 * @param {string} platform
 * @param {string} arch
 * @returns {string}
 */
function platformKeyFor(platform, arch) {
  const osName = platform === "win32" ? "win32" : platform === "darwin" ? "darwin" : platform === "linux" ? "linux" : "";
  if (!osName) {
    throw new Error(`unsupported platform for pinned tools: ${JSON.stringify(platform)}`);
  }
  if (arch !== "arm64" && arch !== "x64") {
    throw new Error(`unsupported architecture for pinned tools: ${JSON.stringify(arch)}`);
  }
  return `${osName}-${arch}`;
}

/**
 * @returns {string}
 */
function platformKey() {
  return platformKeyFor(process.platform, process.arch);
}

/**
 * @returns {string}
 */
function toolRoot() {
  if (process.env.STATIC_CHECK_TOOL_DIR) {
    return process.env.STATIC_CHECK_TOOL_DIR;
  }
  if (process.env.RUNNER_ENVIRONMENT === "self-hosted" && process.env.CI_RUNNER_CACHE_ROOT) {
    return path.join(process.env.CI_RUNNER_CACHE_ROOT, "static-check-tools");
  }
  if (process.env.RUNNER_TEMP) {
    return path.join(process.env.RUNNER_TEMP, "static-check-tools");
  }
  return path.join(os.tmpdir(), "static-check-tools");
}

/**
 * @param {string} filePath
 * @returns {string}
 */
function fileSha256(filePath) {
  const hash = crypto.createHash("sha256");
  hash.update(fs.readFileSync(filePath));
  return hash.digest("hex");
}

/**
 * @param {string} url
 * @param {string} dest
 */
async function download(url, dest) {
  const response = await fetch(url, {
    headers: { "User-Agent": "AppSprout-dev-static-check" },
    redirect: "follow",
  });
  if (!response.ok) {
    throw new Error(`failed to download ${url}: HTTP ${response.status}`);
  }
  const buf = Buffer.from(await response.arrayBuffer());
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, buf);
}

/**
 * @param {string} archive
 * @param {string} dest
 * @param {string} kind
 */
function extract(archive, dest, kind) {
  fs.mkdirSync(dest, { recursive: true });
  if (kind === "zip") {
    const unzip = spawnSync("unzip", ["-o", archive, "-d", dest], { encoding: "utf8" });
    if (unzip.status === 0) {
      return;
    }
  }
  const result = spawnSync("tar", ["-xf", archive, "-C", dest], { encoding: "utf8" });
  if (result.status !== 0) {
    throw new Error(`failed to extract ${archive}: ${result.stderr || result.stdout}`);
  }
}

/**
 * @param {string} name
 * @returns {Promise<{ path: string, version: string }>}
 */
async function ensureTool(name) {
  const spec = toolsManifest[/** @type {keyof typeof toolsManifest} */ (name)];
  if (!spec) {
    throw new Error(`unknown pinned tool ${name}`);
  }
  const key = platformKey();
  const asset = spec.assets[/** @type {keyof typeof spec.assets} */ (key)];
  if (!asset) {
    throw new Error(`no pinned ${name} binary for ${key}`);
  }
  const root = path.join(toolRoot(), `${name}-${spec.version}-${key}`);
  const binaryName = path.basename(asset.binary);
  const cached = path.join(root, binaryName);
  if (fs.existsSync(cached)) {
    return { path: cached, version: spec.version };
  }
  const extracted = path.join(root, asset.binary);
  if (fs.existsSync(extracted)) {
    return { path: extracted, version: spec.version };
  }
  if (process.env.STATIC_CHECK_SKIP_DOWNLOAD === "1") {
    throw new Error(`missing tool ${name} ${spec.version}`);
  }
  const archive = path.join(root, "download.bin");
  fs.mkdirSync(root, { recursive: true });
  await download(asset.url, archive);
  const actual = fileSha256(archive);
  if (actual !== asset.sha256) {
    throw new Error(`${name} checksum mismatch: expected ${asset.sha256}, got ${actual}`);
  }
  extract(archive, root, asset.archive);
  if (fs.existsSync(extracted)) {
    if (process.platform !== "win32") {
      fs.chmodSync(extracted, 0o755);
    }
    return { path: extracted, version: spec.version };
  }
  if (fs.existsSync(cached)) {
    if (process.platform !== "win32") {
      fs.chmodSync(cached, 0o755);
    }
    return { path: cached, version: spec.version };
  }
  throw new Error(`${name} archive did not contain ${asset.binary}`);
}

/**
 * @param {string} command
 * @param {string[]} args
 * @param {string} cwd
 */
function runTool(command, args, cwd) {
  return spawnSync(command, args, {
    cwd,
    encoding: "utf8",
    env: process.env,
    windowsHide: true,
  });
}

/**
 * @param {string} workdir
 * @returns {{ command: string, prefix: string[] } | null}
 */
function findTsc(workdir) {
  const localJs = path.join(workdir, "node_modules", "typescript", "bin", "tsc");
  if (fs.existsSync(localJs)) {
    return { command: process.execPath, prefix: [localJs] };
  }
  const localBin = path.join(workdir, "node_modules", ".bin", process.platform === "win32" ? "tsc.cmd" : "tsc");
  if (fs.existsSync(localBin) && process.platform !== "win32") {
    return { command: localBin, prefix: [] };
  }
  return null;
}

/**
 * @param {string} command
 * @returns {boolean}
 */
function commandExists(command) {
  const probe = process.platform === "win32" ? "where" : "which";
  const result = spawnSync(probe, [command], { encoding: "utf8" });
  return result.status === 0;
}

module.exports = { ensureTool, runTool, findTsc, toolRoot, platformKey, platformKeyFor, commandExists };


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

/***/ 62
(module, __unused_webpack_exports, __nccwpck_require__) {



const fs = __nccwpck_require__(24);
const path = __nccwpck_require__(760);

/**
 * @param {string} filePath
 * @param {unknown} fallback
 * @returns {unknown}
 */
function readJson(filePath, fallback) {
  if (!filePath || !fs.existsSync(filePath)) {
    return fallback;
  }
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

/**
 * @param {string} filePath
 * @param {unknown} value
 */
function writeJson(filePath, value) {
  fs.mkdirSync(path.dirname(path.resolve(filePath)), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

/**
 * @param {string} dir
 * @param {(full: string) => boolean} [predicate]
 * @returns {string[]}
 */
function walkFiles(dir, predicate) {
  /** @type {string[]} */
  const out = [];
  if (!dir || !fs.existsSync(dir)) {
    return out;
  }
  /**
   * @param {string} current
   */
  const walk = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (!predicate || predicate(full)) {
        out.push(full);
      }
    }
  };
  walk(dir);
  return out.sort();
}

module.exports = { readJson, writeJson, walkFiles };


/***/ },

/***/ 6
(module, __unused_webpack_exports, __nccwpck_require__) {



module.exports = __nccwpck_require__(16);


/***/ },

/***/ 595
(module, __unused_webpack_exports, __nccwpck_require__) {



const path = __nccwpck_require__(928);
const WIN_SLASH = '\\\\/';
const WIN_NO_SLASH = `[^${WIN_SLASH}]`;

/**
 * Posix glob regex
 */

const DOT_LITERAL = '\\.';
const PLUS_LITERAL = '\\+';
const QMARK_LITERAL = '\\?';
const SLASH_LITERAL = '\\/';
const ONE_CHAR = '(?=.)';
const QMARK = '[^/]';
const END_ANCHOR = `(?:${SLASH_LITERAL}|$)`;
const START_ANCHOR = `(?:^|${SLASH_LITERAL})`;
const DOTS_SLASH = `${DOT_LITERAL}{1,2}${END_ANCHOR}`;
const NO_DOT = `(?!${DOT_LITERAL})`;
const NO_DOTS = `(?!${START_ANCHOR}${DOTS_SLASH})`;
const NO_DOT_SLASH = `(?!${DOT_LITERAL}{0,1}${END_ANCHOR})`;
const NO_DOTS_SLASH = `(?!${DOTS_SLASH})`;
const QMARK_NO_DOT = `[^.${SLASH_LITERAL}]`;
const STAR = `${QMARK}*?`;

const POSIX_CHARS = {
  DOT_LITERAL,
  PLUS_LITERAL,
  QMARK_LITERAL,
  SLASH_LITERAL,
  ONE_CHAR,
  QMARK,
  END_ANCHOR,
  DOTS_SLASH,
  NO_DOT,
  NO_DOTS,
  NO_DOT_SLASH,
  NO_DOTS_SLASH,
  QMARK_NO_DOT,
  STAR,
  START_ANCHOR
};

/**
 * Windows glob regex
 */

const WINDOWS_CHARS = {
  ...POSIX_CHARS,

  SLASH_LITERAL: `[${WIN_SLASH}]`,
  QMARK: WIN_NO_SLASH,
  STAR: `${WIN_NO_SLASH}*?`,
  DOTS_SLASH: `${DOT_LITERAL}{1,2}(?:[${WIN_SLASH}]|$)`,
  NO_DOT: `(?!${DOT_LITERAL})`,
  NO_DOTS: `(?!(?:^|[${WIN_SLASH}])${DOT_LITERAL}{1,2}(?:[${WIN_SLASH}]|$))`,
  NO_DOT_SLASH: `(?!${DOT_LITERAL}{0,1}(?:[${WIN_SLASH}]|$))`,
  NO_DOTS_SLASH: `(?!${DOT_LITERAL}{1,2}(?:[${WIN_SLASH}]|$))`,
  QMARK_NO_DOT: `[^.${WIN_SLASH}]`,
  START_ANCHOR: `(?:^|[${WIN_SLASH}])`,
  END_ANCHOR: `(?:[${WIN_SLASH}]|$)`
};

/**
 * POSIX Bracket Regex
 */

const POSIX_REGEX_SOURCE = {
  alnum: 'a-zA-Z0-9',
  alpha: 'a-zA-Z',
  ascii: '\\x00-\\x7F',
  blank: ' \\t',
  cntrl: '\\x00-\\x1F\\x7F',
  digit: '0-9',
  graph: '\\x21-\\x7E',
  lower: 'a-z',
  print: '\\x20-\\x7E ',
  punct: '\\-!"#$%&\'()\\*+,./:;<=>?@[\\]^_`{|}~',
  space: ' \\t\\r\\n\\v\\f',
  upper: 'A-Z',
  word: 'A-Za-z0-9_',
  xdigit: 'A-Fa-f0-9'
};

module.exports = {
  MAX_LENGTH: 1024 * 64,
  POSIX_REGEX_SOURCE,

  // regular expressions
  REGEX_BACKSLASH: /\\(?![*+?^${}(|)[\]])/g,
  REGEX_NON_SPECIAL_CHARS: /^[^@![\].,$*+?^{}()|\\/]+/,
  REGEX_SPECIAL_CHARS: /[-*+?.^${}(|)[\]]/,
  REGEX_SPECIAL_CHARS_BACKREF: /(\\?)((\W)(\3*))/g,
  REGEX_SPECIAL_CHARS_GLOBAL: /([-*+?.^${}(|)[\]])/g,
  REGEX_REMOVE_BACKSLASH: /(?:\[.*?[^\\]\]|\\(?=.))/g,

  // Replace globs with equivalent patterns to reduce parsing time.
  REPLACEMENTS: {
    '***': '*',
    '**/**': '**',
    '**/**/**': '**'
  },

  // Digits
  CHAR_0: 48, /* 0 */
  CHAR_9: 57, /* 9 */

  // Alphabet chars.
  CHAR_UPPERCASE_A: 65, /* A */
  CHAR_LOWERCASE_A: 97, /* a */
  CHAR_UPPERCASE_Z: 90, /* Z */
  CHAR_LOWERCASE_Z: 122, /* z */

  CHAR_LEFT_PARENTHESES: 40, /* ( */
  CHAR_RIGHT_PARENTHESES: 41, /* ) */

  CHAR_ASTERISK: 42, /* * */

  // Non-alphabetic chars.
  CHAR_AMPERSAND: 38, /* & */
  CHAR_AT: 64, /* @ */
  CHAR_BACKWARD_SLASH: 92, /* \ */
  CHAR_CARRIAGE_RETURN: 13, /* \r */
  CHAR_CIRCUMFLEX_ACCENT: 94, /* ^ */
  CHAR_COLON: 58, /* : */
  CHAR_COMMA: 44, /* , */
  CHAR_DOT: 46, /* . */
  CHAR_DOUBLE_QUOTE: 34, /* " */
  CHAR_EQUAL: 61, /* = */
  CHAR_EXCLAMATION_MARK: 33, /* ! */
  CHAR_FORM_FEED: 12, /* \f */
  CHAR_FORWARD_SLASH: 47, /* / */
  CHAR_GRAVE_ACCENT: 96, /* ` */
  CHAR_HASH: 35, /* # */
  CHAR_HYPHEN_MINUS: 45, /* - */
  CHAR_LEFT_ANGLE_BRACKET: 60, /* < */
  CHAR_LEFT_CURLY_BRACE: 123, /* { */
  CHAR_LEFT_SQUARE_BRACKET: 91, /* [ */
  CHAR_LINE_FEED: 10, /* \n */
  CHAR_NO_BREAK_SPACE: 160, /* \u00A0 */
  CHAR_PERCENT: 37, /* % */
  CHAR_PLUS: 43, /* + */
  CHAR_QUESTION_MARK: 63, /* ? */
  CHAR_RIGHT_ANGLE_BRACKET: 62, /* > */
  CHAR_RIGHT_CURLY_BRACE: 125, /* } */
  CHAR_RIGHT_SQUARE_BRACKET: 93, /* ] */
  CHAR_SEMICOLON: 59, /* ; */
  CHAR_SINGLE_QUOTE: 39, /* ' */
  CHAR_SPACE: 32, /*   */
  CHAR_TAB: 9, /* \t */
  CHAR_UNDERSCORE: 95, /* _ */
  CHAR_VERTICAL_LINE: 124, /* | */
  CHAR_ZERO_WIDTH_NOBREAK_SPACE: 65279, /* \uFEFF */

  SEP: path.sep,

  /**
   * Create EXTGLOB_CHARS
   */

  extglobChars(chars) {
    return {
      '!': { type: 'negate', open: '(?:(?!(?:', close: `))${chars.STAR})` },
      '?': { type: 'qmark', open: '(?:', close: ')?' },
      '+': { type: 'plus', open: '(?:', close: ')+' },
      '*': { type: 'star', open: '(?:', close: ')*' },
      '@': { type: 'at', open: '(?:', close: ')' }
    };
  },

  /**
   * Create GLOB_CHARS
   */

  globChars(win32) {
    return win32 === true ? WINDOWS_CHARS : POSIX_CHARS;
  }
};


/***/ },

/***/ 265
(module, __unused_webpack_exports, __nccwpck_require__) {



const constants = __nccwpck_require__(595);
const utils = __nccwpck_require__(59);

/**
 * Constants
 */

const {
  MAX_LENGTH,
  POSIX_REGEX_SOURCE,
  REGEX_NON_SPECIAL_CHARS,
  REGEX_SPECIAL_CHARS_BACKREF,
  REPLACEMENTS
} = constants;

/**
 * Helpers
 */

const expandRange = (args, options) => {
  if (typeof options.expandRange === 'function') {
    return options.expandRange(...args, options);
  }

  args.sort();
  const value = `[${args.join('-')}]`;

  try {
    /* eslint-disable-next-line no-new */
    new RegExp(value);
  } catch (ex) {
    return args.map(v => utils.escapeRegex(v)).join('..');
  }

  return value;
};

/**
 * Create the message for a syntax error
 */

const syntaxError = (type, char) => {
  return `Missing ${type}: "${char}" - use "\\\\${char}" to match literal characters`;
};

/**
 * Parse the given input string.
 * @param {String} input
 * @param {Object} options
 * @return {Object}
 */

const parse = (input, options) => {
  if (typeof input !== 'string') {
    throw new TypeError('Expected a string');
  }

  input = REPLACEMENTS[input] || input;

  const opts = { ...options };
  const max = typeof opts.maxLength === 'number' ? Math.min(MAX_LENGTH, opts.maxLength) : MAX_LENGTH;

  let len = input.length;
  if (len > max) {
    throw new SyntaxError(`Input length: ${len}, exceeds maximum allowed length: ${max}`);
  }

  const bos = { type: 'bos', value: '', output: opts.prepend || '' };
  const tokens = [bos];

  const capture = opts.capture ? '' : '?:';
  const win32 = utils.isWindows(options);

  // create constants based on platform, for windows or posix
  const PLATFORM_CHARS = constants.globChars(win32);
  const EXTGLOB_CHARS = constants.extglobChars(PLATFORM_CHARS);

  const {
    DOT_LITERAL,
    PLUS_LITERAL,
    SLASH_LITERAL,
    ONE_CHAR,
    DOTS_SLASH,
    NO_DOT,
    NO_DOT_SLASH,
    NO_DOTS_SLASH,
    QMARK,
    QMARK_NO_DOT,
    STAR,
    START_ANCHOR
  } = PLATFORM_CHARS;

  const globstar = opts => {
    return `(${capture}(?:(?!${START_ANCHOR}${opts.dot ? DOTS_SLASH : DOT_LITERAL}).)*?)`;
  };

  const nodot = opts.dot ? '' : NO_DOT;
  const qmarkNoDot = opts.dot ? QMARK : QMARK_NO_DOT;
  let star = opts.bash === true ? globstar(opts) : STAR;

  if (opts.capture) {
    star = `(${star})`;
  }

  // minimatch options support
  if (typeof opts.noext === 'boolean') {
    opts.noextglob = opts.noext;
  }

  const state = {
    input,
    index: -1,
    start: 0,
    dot: opts.dot === true,
    consumed: '',
    output: '',
    prefix: '',
    backtrack: false,
    negated: false,
    brackets: 0,
    braces: 0,
    parens: 0,
    quotes: 0,
    globstar: false,
    tokens
  };

  input = utils.removePrefix(input, state);
  len = input.length;

  const extglobs = [];
  const braces = [];
  const stack = [];
  let prev = bos;
  let value;

  /**
   * Tokenizing helpers
   */

  const eos = () => state.index === len - 1;
  const peek = state.peek = (n = 1) => input[state.index + n];
  const advance = state.advance = () => input[++state.index] || '';
  const remaining = () => input.slice(state.index + 1);
  const consume = (value = '', num = 0) => {
    state.consumed += value;
    state.index += num;
  };

  const append = token => {
    state.output += token.output != null ? token.output : token.value;
    consume(token.value);
  };

  const negate = () => {
    let count = 1;

    while (peek() === '!' && (peek(2) !== '(' || peek(3) === '?')) {
      advance();
      state.start++;
      count++;
    }

    if (count % 2 === 0) {
      return false;
    }

    state.negated = true;
    state.start++;
    return true;
  };

  const increment = type => {
    state[type]++;
    stack.push(type);
  };

  const decrement = type => {
    state[type]--;
    stack.pop();
  };

  /**
   * Push tokens onto the tokens array. This helper speeds up
   * tokenizing by 1) helping us avoid backtracking as much as possible,
   * and 2) helping us avoid creating extra tokens when consecutive
   * characters are plain text. This improves performance and simplifies
   * lookbehinds.
   */

  const push = tok => {
    if (prev.type === 'globstar') {
      const isBrace = state.braces > 0 && (tok.type === 'comma' || tok.type === 'brace');
      const isExtglob = tok.extglob === true || (extglobs.length && (tok.type === 'pipe' || tok.type === 'paren'));

      if (tok.type !== 'slash' && tok.type !== 'paren' && !isBrace && !isExtglob) {
        state.output = state.output.slice(0, -prev.output.length);
        prev.type = 'star';
        prev.value = '*';
        prev.output = star;
        state.output += prev.output;
      }
    }

    if (extglobs.length && tok.type !== 'paren') {
      extglobs[extglobs.length - 1].inner += tok.value;
    }

    if (tok.value || tok.output) append(tok);
    if (prev && prev.type === 'text' && tok.type === 'text') {
      prev.value += tok.value;
      prev.output = (prev.output || '') + tok.value;
      return;
    }

    tok.prev = prev;
    tokens.push(tok);
    prev = tok;
  };

  const extglobOpen = (type, value) => {
    const token = { ...EXTGLOB_CHARS[value], conditions: 1, inner: '' };

    token.prev = prev;
    token.parens = state.parens;
    token.output = state.output;
    const output = (opts.capture ? '(' : '') + token.open;

    increment('parens');
    push({ type, value, output: state.output ? '' : ONE_CHAR });
    push({ type: 'paren', extglob: true, value: advance(), output });
    extglobs.push(token);
  };

  const extglobClose = token => {
    let output = token.close + (opts.capture ? ')' : '');
    let rest;

    if (token.type === 'negate') {
      let extglobStar = star;

      if (token.inner && token.inner.length > 1 && token.inner.includes('/')) {
        extglobStar = globstar(opts);
      }

      if (extglobStar !== star || eos() || /^\)+$/.test(remaining())) {
        output = token.close = `)$))${extglobStar}`;
      }

      if (token.inner.includes('*') && (rest = remaining()) && /^\.[^\\/.]+$/.test(rest)) {
        // Any non-magical string (`.ts`) or even nested expression (`.{ts,tsx}`) can follow after the closing parenthesis.
        // In this case, we need to parse the string and use it in the output of the original pattern.
        // Suitable patterns: `/!(*.d).ts`, `/!(*.d).{ts,tsx}`, `**/!(*-dbg).@(js)`.
        //
        // Disabling the `fastpaths` option due to a problem with parsing strings as `.ts` in the pattern like `**/!(*.d).ts`.
        const expression = parse(rest, { ...options, fastpaths: false }).output;

        output = token.close = `)${expression})${extglobStar})`;
      }

      if (token.prev.type === 'bos') {
        state.negatedExtglob = true;
      }
    }

    push({ type: 'paren', extglob: true, value, output });
    decrement('parens');
  };

  /**
   * Fast paths
   */

  if (opts.fastpaths !== false && !/(^[*!]|[/()[\]{}"])/.test(input)) {
    let backslashes = false;

    let output = input.replace(REGEX_SPECIAL_CHARS_BACKREF, (m, esc, chars, first, rest, index) => {
      if (first === '\\') {
        backslashes = true;
        return m;
      }

      if (first === '?') {
        if (esc) {
          return esc + first + (rest ? QMARK.repeat(rest.length) : '');
        }
        if (index === 0) {
          return qmarkNoDot + (rest ? QMARK.repeat(rest.length) : '');
        }
        return QMARK.repeat(chars.length);
      }

      if (first === '.') {
        return DOT_LITERAL.repeat(chars.length);
      }

      if (first === '*') {
        if (esc) {
          return esc + first + (rest ? star : '');
        }
        return star;
      }
      return esc ? m : `\\${m}`;
    });

    if (backslashes === true) {
      if (opts.unescape === true) {
        output = output.replace(/\\/g, '');
      } else {
        output = output.replace(/\\+/g, m => {
          return m.length % 2 === 0 ? '\\\\' : (m ? '\\' : '');
        });
      }
    }

    if (output === input && opts.contains === true) {
      state.output = input;
      return state;
    }

    state.output = utils.wrapOutput(output, state, options);
    return state;
  }

  /**
   * Tokenize input until we reach end-of-string
   */

  while (!eos()) {
    value = advance();

    if (value === '\u0000') {
      continue;
    }

    /**
     * Escaped characters
     */

    if (value === '\\') {
      const next = peek();

      if (next === '/' && opts.bash !== true) {
        continue;
      }

      if (next === '.' || next === ';') {
        continue;
      }

      if (!next) {
        value += '\\';
        push({ type: 'text', value });
        continue;
      }

      // collapse slashes to reduce potential for exploits
      const match = /^\\+/.exec(remaining());
      let slashes = 0;

      if (match && match[0].length > 2) {
        slashes = match[0].length;
        state.index += slashes;
        if (slashes % 2 !== 0) {
          value += '\\';
        }
      }

      if (opts.unescape === true) {
        value = advance();
      } else {
        value += advance();
      }

      if (state.brackets === 0) {
        push({ type: 'text', value });
        continue;
      }
    }

    /**
     * If we're inside a regex character class, continue
     * until we reach the closing bracket.
     */

    if (state.brackets > 0 && (value !== ']' || prev.value === '[' || prev.value === '[^')) {
      if (opts.posix !== false && value === ':') {
        const inner = prev.value.slice(1);
        if (inner.includes('[')) {
          prev.posix = true;

          if (inner.includes(':')) {
            const idx = prev.value.lastIndexOf('[');
            const pre = prev.value.slice(0, idx);
            const rest = prev.value.slice(idx + 2);
            const posix = POSIX_REGEX_SOURCE[rest];
            if (posix) {
              prev.value = pre + posix;
              state.backtrack = true;
              advance();

              if (!bos.output && tokens.indexOf(prev) === 1) {
                bos.output = ONE_CHAR;
              }
              continue;
            }
          }
        }
      }

      if ((value === '[' && peek() !== ':') || (value === '-' && peek() === ']')) {
        value = `\\${value}`;
      }

      if (value === ']' && (prev.value === '[' || prev.value === '[^')) {
        value = `\\${value}`;
      }

      if (opts.posix === true && value === '!' && prev.value === '[') {
        value = '^';
      }

      prev.value += value;
      append({ value });
      continue;
    }

    /**
     * If we're inside a quoted string, continue
     * until we reach the closing double quote.
     */

    if (state.quotes === 1 && value !== '"') {
      value = utils.escapeRegex(value);
      prev.value += value;
      append({ value });
      continue;
    }

    /**
     * Double quotes
     */

    if (value === '"') {
      state.quotes = state.quotes === 1 ? 0 : 1;
      if (opts.keepQuotes === true) {
        push({ type: 'text', value });
      }
      continue;
    }

    /**
     * Parentheses
     */

    if (value === '(') {
      increment('parens');
      push({ type: 'paren', value });
      continue;
    }

    if (value === ')') {
      if (state.parens === 0 && opts.strictBrackets === true) {
        throw new SyntaxError(syntaxError('opening', '('));
      }

      const extglob = extglobs[extglobs.length - 1];
      if (extglob && state.parens === extglob.parens + 1) {
        extglobClose(extglobs.pop());
        continue;
      }

      push({ type: 'paren', value, output: state.parens ? ')' : '\\)' });
      decrement('parens');
      continue;
    }

    /**
     * Square brackets
     */

    if (value === '[') {
      if (opts.nobracket === true || !remaining().includes(']')) {
        if (opts.nobracket !== true && opts.strictBrackets === true) {
          throw new SyntaxError(syntaxError('closing', ']'));
        }

        value = `\\${value}`;
      } else {
        increment('brackets');
      }

      push({ type: 'bracket', value });
      continue;
    }

    if (value === ']') {
      if (opts.nobracket === true || (prev && prev.type === 'bracket' && prev.value.length === 1)) {
        push({ type: 'text', value, output: `\\${value}` });
        continue;
      }

      if (state.brackets === 0) {
        if (opts.strictBrackets === true) {
          throw new SyntaxError(syntaxError('opening', '['));
        }

        push({ type: 'text', value, output: `\\${value}` });
        continue;
      }

      decrement('brackets');

      const prevValue = prev.value.slice(1);
      if (prev.posix !== true && prevValue[0] === '^' && !prevValue.includes('/')) {
        value = `/${value}`;
      }

      prev.value += value;
      append({ value });

      // when literal brackets are explicitly disabled
      // assume we should match with a regex character class
      if (opts.literalBrackets === false || utils.hasRegexChars(prevValue)) {
        continue;
      }

      const escaped = utils.escapeRegex(prev.value);
      state.output = state.output.slice(0, -prev.value.length);

      // when literal brackets are explicitly enabled
      // assume we should escape the brackets to match literal characters
      if (opts.literalBrackets === true) {
        state.output += escaped;
        prev.value = escaped;
        continue;
      }

      // when the user specifies nothing, try to match both
      prev.value = `(${capture}${escaped}|${prev.value})`;
      state.output += prev.value;
      continue;
    }

    /**
     * Braces
     */

    if (value === '{' && opts.nobrace !== true) {
      increment('braces');

      const open = {
        type: 'brace',
        value,
        output: '(',
        outputIndex: state.output.length,
        tokensIndex: state.tokens.length
      };

      braces.push(open);
      push(open);
      continue;
    }

    if (value === '}') {
      const brace = braces[braces.length - 1];

      if (opts.nobrace === true || !brace) {
        push({ type: 'text', value, output: value });
        continue;
      }

      let output = ')';

      if (brace.dots === true) {
        const arr = tokens.slice();
        const range = [];

        for (let i = arr.length - 1; i >= 0; i--) {
          tokens.pop();
          if (arr[i].type === 'brace') {
            break;
          }
          if (arr[i].type !== 'dots') {
            range.unshift(arr[i].value);
          }
        }

        output = expandRange(range, opts);
        state.backtrack = true;
      }

      if (brace.comma !== true && brace.dots !== true) {
        const out = state.output.slice(0, brace.outputIndex);
        const toks = state.tokens.slice(brace.tokensIndex);
        brace.value = brace.output = '\\{';
        value = output = '\\}';
        state.output = out;
        for (const t of toks) {
          state.output += (t.output || t.value);
        }
      }

      push({ type: 'brace', value, output });
      decrement('braces');
      braces.pop();
      continue;
    }

    /**
     * Pipes
     */

    if (value === '|') {
      if (extglobs.length > 0) {
        extglobs[extglobs.length - 1].conditions++;
      }
      push({ type: 'text', value });
      continue;
    }

    /**
     * Commas
     */

    if (value === ',') {
      let output = value;

      const brace = braces[braces.length - 1];
      if (brace && stack[stack.length - 1] === 'braces') {
        brace.comma = true;
        output = '|';
      }

      push({ type: 'comma', value, output });
      continue;
    }

    /**
     * Slashes
     */

    if (value === '/') {
      // if the beginning of the glob is "./", advance the start
      // to the current index, and don't add the "./" characters
      // to the state. This greatly simplifies lookbehinds when
      // checking for BOS characters like "!" and "." (not "./")
      if (prev.type === 'dot' && state.index === state.start + 1) {
        state.start = state.index + 1;
        state.consumed = '';
        state.output = '';
        tokens.pop();
        prev = bos; // reset "prev" to the first token
        continue;
      }

      push({ type: 'slash', value, output: SLASH_LITERAL });
      continue;
    }

    /**
     * Dots
     */

    if (value === '.') {
      if (state.braces > 0 && prev.type === 'dot') {
        if (prev.value === '.') prev.output = DOT_LITERAL;
        const brace = braces[braces.length - 1];
        prev.type = 'dots';
        prev.output += value;
        prev.value += value;
        brace.dots = true;
        continue;
      }

      if ((state.braces + state.parens) === 0 && prev.type !== 'bos' && prev.type !== 'slash') {
        push({ type: 'text', value, output: DOT_LITERAL });
        continue;
      }

      push({ type: 'dot', value, output: DOT_LITERAL });
      continue;
    }

    /**
     * Question marks
     */

    if (value === '?') {
      const isGroup = prev && prev.value === '(';
      if (!isGroup && opts.noextglob !== true && peek() === '(' && peek(2) !== '?') {
        extglobOpen('qmark', value);
        continue;
      }

      if (prev && prev.type === 'paren') {
        const next = peek();
        let output = value;

        if (next === '<' && !utils.supportsLookbehinds()) {
          throw new Error('Node.js v10 or higher is required for regex lookbehinds');
        }

        if ((prev.value === '(' && !/[!=<:]/.test(next)) || (next === '<' && !/<([!=]|\w+>)/.test(remaining()))) {
          output = `\\${value}`;
        }

        push({ type: 'text', value, output });
        continue;
      }

      if (opts.dot !== true && (prev.type === 'slash' || prev.type === 'bos')) {
        push({ type: 'qmark', value, output: QMARK_NO_DOT });
        continue;
      }

      push({ type: 'qmark', value, output: QMARK });
      continue;
    }

    /**
     * Exclamation
     */

    if (value === '!') {
      if (opts.noextglob !== true && peek() === '(') {
        if (peek(2) !== '?' || !/[!=<:]/.test(peek(3))) {
          extglobOpen('negate', value);
          continue;
        }
      }

      if (opts.nonegate !== true && state.index === 0) {
        negate();
        continue;
      }
    }

    /**
     * Plus
     */

    if (value === '+') {
      if (opts.noextglob !== true && peek() === '(' && peek(2) !== '?') {
        extglobOpen('plus', value);
        continue;
      }

      if ((prev && prev.value === '(') || opts.regex === false) {
        push({ type: 'plus', value, output: PLUS_LITERAL });
        continue;
      }

      if ((prev && (prev.type === 'bracket' || prev.type === 'paren' || prev.type === 'brace')) || state.parens > 0) {
        push({ type: 'plus', value });
        continue;
      }

      push({ type: 'plus', value: PLUS_LITERAL });
      continue;
    }

    /**
     * Plain text
     */

    if (value === '@') {
      if (opts.noextglob !== true && peek() === '(' && peek(2) !== '?') {
        push({ type: 'at', extglob: true, value, output: '' });
        continue;
      }

      push({ type: 'text', value });
      continue;
    }

    /**
     * Plain text
     */

    if (value !== '*') {
      if (value === '$' || value === '^') {
        value = `\\${value}`;
      }

      const match = REGEX_NON_SPECIAL_CHARS.exec(remaining());
      if (match) {
        value += match[0];
        state.index += match[0].length;
      }

      push({ type: 'text', value });
      continue;
    }

    /**
     * Stars
     */

    if (prev && (prev.type === 'globstar' || prev.star === true)) {
      prev.type = 'star';
      prev.star = true;
      prev.value += value;
      prev.output = star;
      state.backtrack = true;
      state.globstar = true;
      consume(value);
      continue;
    }

    let rest = remaining();
    if (opts.noextglob !== true && /^\([^?]/.test(rest)) {
      extglobOpen('star', value);
      continue;
    }

    if (prev.type === 'star') {
      if (opts.noglobstar === true) {
        consume(value);
        continue;
      }

      const prior = prev.prev;
      const before = prior.prev;
      const isStart = prior.type === 'slash' || prior.type === 'bos';
      const afterStar = before && (before.type === 'star' || before.type === 'globstar');

      if (opts.bash === true && (!isStart || (rest[0] && rest[0] !== '/'))) {
        push({ type: 'star', value, output: '' });
        continue;
      }

      const isBrace = state.braces > 0 && (prior.type === 'comma' || prior.type === 'brace');
      const isExtglob = extglobs.length && (prior.type === 'pipe' || prior.type === 'paren');
      if (!isStart && prior.type !== 'paren' && !isBrace && !isExtglob) {
        push({ type: 'star', value, output: '' });
        continue;
      }

      // strip consecutive `/**/`
      while (rest.slice(0, 3) === '/**') {
        const after = input[state.index + 4];
        if (after && after !== '/') {
          break;
        }
        rest = rest.slice(3);
        consume('/**', 3);
      }

      if (prior.type === 'bos' && eos()) {
        prev.type = 'globstar';
        prev.value += value;
        prev.output = globstar(opts);
        state.output = prev.output;
        state.globstar = true;
        consume(value);
        continue;
      }

      if (prior.type === 'slash' && prior.prev.type !== 'bos' && !afterStar && eos()) {
        state.output = state.output.slice(0, -(prior.output + prev.output).length);
        prior.output = `(?:${prior.output}`;

        prev.type = 'globstar';
        prev.output = globstar(opts) + (opts.strictSlashes ? ')' : '|$)');
        prev.value += value;
        state.globstar = true;
        state.output += prior.output + prev.output;
        consume(value);
        continue;
      }

      if (prior.type === 'slash' && prior.prev.type !== 'bos' && rest[0] === '/') {
        const end = rest[1] !== void 0 ? '|$' : '';

        state.output = state.output.slice(0, -(prior.output + prev.output).length);
        prior.output = `(?:${prior.output}`;

        prev.type = 'globstar';
        prev.output = `${globstar(opts)}${SLASH_LITERAL}|${SLASH_LITERAL}${end})`;
        prev.value += value;

        state.output += prior.output + prev.output;
        state.globstar = true;

        consume(value + advance());

        push({ type: 'slash', value: '/', output: '' });
        continue;
      }

      if (prior.type === 'bos' && rest[0] === '/') {
        prev.type = 'globstar';
        prev.value += value;
        prev.output = `(?:^|${SLASH_LITERAL}|${globstar(opts)}${SLASH_LITERAL})`;
        state.output = prev.output;
        state.globstar = true;
        consume(value + advance());
        push({ type: 'slash', value: '/', output: '' });
        continue;
      }

      // remove single star from output
      state.output = state.output.slice(0, -prev.output.length);

      // reset previous token to globstar
      prev.type = 'globstar';
      prev.output = globstar(opts);
      prev.value += value;

      // reset output with globstar
      state.output += prev.output;
      state.globstar = true;
      consume(value);
      continue;
    }

    const token = { type: 'star', value, output: star };

    if (opts.bash === true) {
      token.output = '.*?';
      if (prev.type === 'bos' || prev.type === 'slash') {
        token.output = nodot + token.output;
      }
      push(token);
      continue;
    }

    if (prev && (prev.type === 'bracket' || prev.type === 'paren') && opts.regex === true) {
      token.output = value;
      push(token);
      continue;
    }

    if (state.index === state.start || prev.type === 'slash' || prev.type === 'dot') {
      if (prev.type === 'dot') {
        state.output += NO_DOT_SLASH;
        prev.output += NO_DOT_SLASH;

      } else if (opts.dot === true) {
        state.output += NO_DOTS_SLASH;
        prev.output += NO_DOTS_SLASH;

      } else {
        state.output += nodot;
        prev.output += nodot;
      }

      if (peek() !== '*') {
        state.output += ONE_CHAR;
        prev.output += ONE_CHAR;
      }
    }

    push(token);
  }

  while (state.brackets > 0) {
    if (opts.strictBrackets === true) throw new SyntaxError(syntaxError('closing', ']'));
    state.output = utils.escapeLast(state.output, '[');
    decrement('brackets');
  }

  while (state.parens > 0) {
    if (opts.strictBrackets === true) throw new SyntaxError(syntaxError('closing', ')'));
    state.output = utils.escapeLast(state.output, '(');
    decrement('parens');
  }

  while (state.braces > 0) {
    if (opts.strictBrackets === true) throw new SyntaxError(syntaxError('closing', '}'));
    state.output = utils.escapeLast(state.output, '{');
    decrement('braces');
  }

  if (opts.strictSlashes !== true && (prev.type === 'star' || prev.type === 'bracket')) {
    push({ type: 'maybe_slash', value: '', output: `${SLASH_LITERAL}?` });
  }

  // rebuild the output if we had to backtrack at any point
  if (state.backtrack === true) {
    state.output = '';

    for (const token of state.tokens) {
      state.output += token.output != null ? token.output : token.value;

      if (token.suffix) {
        state.output += token.suffix;
      }
    }
  }

  return state;
};

/**
 * Fast paths for creating regular expressions for common glob patterns.
 * This can significantly speed up processing and has very little downside
 * impact when none of the fast paths match.
 */

parse.fastpaths = (input, options) => {
  const opts = { ...options };
  const max = typeof opts.maxLength === 'number' ? Math.min(MAX_LENGTH, opts.maxLength) : MAX_LENGTH;
  const len = input.length;
  if (len > max) {
    throw new SyntaxError(`Input length: ${len}, exceeds maximum allowed length: ${max}`);
  }

  input = REPLACEMENTS[input] || input;
  const win32 = utils.isWindows(options);

  // create constants based on platform, for windows or posix
  const {
    DOT_LITERAL,
    SLASH_LITERAL,
    ONE_CHAR,
    DOTS_SLASH,
    NO_DOT,
    NO_DOTS,
    NO_DOTS_SLASH,
    STAR,
    START_ANCHOR
  } = constants.globChars(win32);

  const nodot = opts.dot ? NO_DOTS : NO_DOT;
  const slashDot = opts.dot ? NO_DOTS_SLASH : NO_DOT;
  const capture = opts.capture ? '' : '?:';
  const state = { negated: false, prefix: '' };
  let star = opts.bash === true ? '.*?' : STAR;

  if (opts.capture) {
    star = `(${star})`;
  }

  const globstar = opts => {
    if (opts.noglobstar === true) return star;
    return `(${capture}(?:(?!${START_ANCHOR}${opts.dot ? DOTS_SLASH : DOT_LITERAL}).)*?)`;
  };

  const create = str => {
    switch (str) {
      case '*':
        return `${nodot}${ONE_CHAR}${star}`;

      case '.*':
        return `${DOT_LITERAL}${ONE_CHAR}${star}`;

      case '*.*':
        return `${nodot}${star}${DOT_LITERAL}${ONE_CHAR}${star}`;

      case '*/*':
        return `${nodot}${star}${SLASH_LITERAL}${ONE_CHAR}${slashDot}${star}`;

      case '**':
        return nodot + globstar(opts);

      case '**/*':
        return `(?:${nodot}${globstar(opts)}${SLASH_LITERAL})?${slashDot}${ONE_CHAR}${star}`;

      case '**/*.*':
        return `(?:${nodot}${globstar(opts)}${SLASH_LITERAL})?${slashDot}${star}${DOT_LITERAL}${ONE_CHAR}${star}`;

      case '**/.*':
        return `(?:${nodot}${globstar(opts)}${SLASH_LITERAL})?${DOT_LITERAL}${ONE_CHAR}${star}`;

      default: {
        const match = /^(.*?)\.(\w+)$/.exec(str);
        if (!match) return;

        const source = create(match[1]);
        if (!source) return;

        return source + DOT_LITERAL + match[2];
      }
    }
  };

  const output = utils.removePrefix(input, state);
  let source = create(output);

  if (source && opts.strictSlashes !== true) {
    source += `${SLASH_LITERAL}?`;
  }

  return source;
};

module.exports = parse;


/***/ },

/***/ 16
(module, __unused_webpack_exports, __nccwpck_require__) {



const path = __nccwpck_require__(928);
const scan = __nccwpck_require__(781);
const parse = __nccwpck_require__(265);
const utils = __nccwpck_require__(59);
const constants = __nccwpck_require__(595);
const isObject = val => val && typeof val === 'object' && !Array.isArray(val);

/**
 * Creates a matcher function from one or more glob patterns. The
 * returned function takes a string to match as its first argument,
 * and returns true if the string is a match. The returned matcher
 * function also takes a boolean as the second argument that, when true,
 * returns an object with additional information.
 *
 * ```js
 * const picomatch = require('picomatch');
 * // picomatch(glob[, options]);
 *
 * const isMatch = picomatch('*.!(*a)');
 * console.log(isMatch('a.a')); //=> false
 * console.log(isMatch('a.b')); //=> true
 * ```
 * @name picomatch
 * @param {String|Array} `globs` One or more glob patterns.
 * @param {Object=} `options`
 * @return {Function=} Returns a matcher function.
 * @api public
 */

const picomatch = (glob, options, returnState = false) => {
  if (Array.isArray(glob)) {
    const fns = glob.map(input => picomatch(input, options, returnState));
    const arrayMatcher = str => {
      for (const isMatch of fns) {
        const state = isMatch(str);
        if (state) return state;
      }
      return false;
    };
    return arrayMatcher;
  }

  const isState = isObject(glob) && glob.tokens && glob.input;

  if (glob === '' || (typeof glob !== 'string' && !isState)) {
    throw new TypeError('Expected pattern to be a non-empty string');
  }

  const opts = options || {};
  const posix = utils.isWindows(options);
  const regex = isState
    ? picomatch.compileRe(glob, options)
    : picomatch.makeRe(glob, options, false, true);

  const state = regex.state;
  delete regex.state;

  let isIgnored = () => false;
  if (opts.ignore) {
    const ignoreOpts = { ...options, ignore: null, onMatch: null, onResult: null };
    isIgnored = picomatch(opts.ignore, ignoreOpts, returnState);
  }

  const matcher = (input, returnObject = false) => {
    const { isMatch, match, output } = picomatch.test(input, regex, options, { glob, posix });
    const result = { glob, state, regex, posix, input, output, match, isMatch };

    if (typeof opts.onResult === 'function') {
      opts.onResult(result);
    }

    if (isMatch === false) {
      result.isMatch = false;
      return returnObject ? result : false;
    }

    if (isIgnored(input)) {
      if (typeof opts.onIgnore === 'function') {
        opts.onIgnore(result);
      }
      result.isMatch = false;
      return returnObject ? result : false;
    }

    if (typeof opts.onMatch === 'function') {
      opts.onMatch(result);
    }
    return returnObject ? result : true;
  };

  if (returnState) {
    matcher.state = state;
  }

  return matcher;
};

/**
 * Test `input` with the given `regex`. This is used by the main
 * `picomatch()` function to test the input string.
 *
 * ```js
 * const picomatch = require('picomatch');
 * // picomatch.test(input, regex[, options]);
 *
 * console.log(picomatch.test('foo/bar', /^(?:([^/]*?)\/([^/]*?))$/));
 * // { isMatch: true, match: [ 'foo/', 'foo', 'bar' ], output: 'foo/bar' }
 * ```
 * @param {String} `input` String to test.
 * @param {RegExp} `regex`
 * @return {Object} Returns an object with matching info.
 * @api public
 */

picomatch.test = (input, regex, options, { glob, posix } = {}) => {
  if (typeof input !== 'string') {
    throw new TypeError('Expected input to be a string');
  }

  if (input === '') {
    return { isMatch: false, output: '' };
  }

  const opts = options || {};
  const format = opts.format || (posix ? utils.toPosixSlashes : null);
  let match = input === glob;
  let output = (match && format) ? format(input) : input;

  if (match === false) {
    output = format ? format(input) : input;
    match = output === glob;
  }

  if (match === false || opts.capture === true) {
    if (opts.matchBase === true || opts.basename === true) {
      match = picomatch.matchBase(input, regex, options, posix);
    } else {
      match = regex.exec(output);
    }
  }

  return { isMatch: Boolean(match), match, output };
};

/**
 * Match the basename of a filepath.
 *
 * ```js
 * const picomatch = require('picomatch');
 * // picomatch.matchBase(input, glob[, options]);
 * console.log(picomatch.matchBase('foo/bar.js', '*.js'); // true
 * ```
 * @param {String} `input` String to test.
 * @param {RegExp|String} `glob` Glob pattern or regex created by [.makeRe](#makeRe).
 * @return {Boolean}
 * @api public
 */

picomatch.matchBase = (input, glob, options, posix = utils.isWindows(options)) => {
  const regex = glob instanceof RegExp ? glob : picomatch.makeRe(glob, options);
  return regex.test(path.basename(input));
};

/**
 * Returns true if **any** of the given glob `patterns` match the specified `string`.
 *
 * ```js
 * const picomatch = require('picomatch');
 * // picomatch.isMatch(string, patterns[, options]);
 *
 * console.log(picomatch.isMatch('a.a', ['b.*', '*.a'])); //=> true
 * console.log(picomatch.isMatch('a.a', 'b.*')); //=> false
 * ```
 * @param {String|Array} str The string to test.
 * @param {String|Array} patterns One or more glob patterns to use for matching.
 * @param {Object} [options] See available [options](#options).
 * @return {Boolean} Returns true if any patterns match `str`
 * @api public
 */

picomatch.isMatch = (str, patterns, options) => picomatch(patterns, options)(str);

/**
 * Parse a glob pattern to create the source string for a regular
 * expression.
 *
 * ```js
 * const picomatch = require('picomatch');
 * const result = picomatch.parse(pattern[, options]);
 * ```
 * @param {String} `pattern`
 * @param {Object} `options`
 * @return {Object} Returns an object with useful properties and output to be used as a regex source string.
 * @api public
 */

picomatch.parse = (pattern, options) => {
  if (Array.isArray(pattern)) return pattern.map(p => picomatch.parse(p, options));
  return parse(pattern, { ...options, fastpaths: false });
};

/**
 * Scan a glob pattern to separate the pattern into segments.
 *
 * ```js
 * const picomatch = require('picomatch');
 * // picomatch.scan(input[, options]);
 *
 * const result = picomatch.scan('!./foo/*.js');
 * console.log(result);
 * { prefix: '!./',
 *   input: '!./foo/*.js',
 *   start: 3,
 *   base: 'foo',
 *   glob: '*.js',
 *   isBrace: false,
 *   isBracket: false,
 *   isGlob: true,
 *   isExtglob: false,
 *   isGlobstar: false,
 *   negated: true }
 * ```
 * @param {String} `input` Glob pattern to scan.
 * @param {Object} `options`
 * @return {Object} Returns an object with
 * @api public
 */

picomatch.scan = (input, options) => scan(input, options);

/**
 * Compile a regular expression from the `state` object returned by the
 * [parse()](#parse) method.
 *
 * @param {Object} `state`
 * @param {Object} `options`
 * @param {Boolean} `returnOutput` Intended for implementors, this argument allows you to return the raw output from the parser.
 * @param {Boolean} `returnState` Adds the state to a `state` property on the returned regex. Useful for implementors and debugging.
 * @return {RegExp}
 * @api public
 */

picomatch.compileRe = (state, options, returnOutput = false, returnState = false) => {
  if (returnOutput === true) {
    return state.output;
  }

  const opts = options || {};
  const prepend = opts.contains ? '' : '^';
  const append = opts.contains ? '' : '$';

  let source = `${prepend}(?:${state.output})${append}`;
  if (state && state.negated === true) {
    source = `^(?!${source}).*$`;
  }

  const regex = picomatch.toRegex(source, options);
  if (returnState === true) {
    regex.state = state;
  }

  return regex;
};

/**
 * Create a regular expression from a parsed glob pattern.
 *
 * ```js
 * const picomatch = require('picomatch');
 * const state = picomatch.parse('*.js');
 * // picomatch.compileRe(state[, options]);
 *
 * console.log(picomatch.compileRe(state));
 * //=> /^(?:(?!\.)(?=.)[^/]*?\.js)$/
 * ```
 * @param {String} `state` The object returned from the `.parse` method.
 * @param {Object} `options`
 * @param {Boolean} `returnOutput` Implementors may use this argument to return the compiled output, instead of a regular expression. This is not exposed on the options to prevent end-users from mutating the result.
 * @param {Boolean} `returnState` Implementors may use this argument to return the state from the parsed glob with the returned regular expression.
 * @return {RegExp} Returns a regex created from the given pattern.
 * @api public
 */

picomatch.makeRe = (input, options = {}, returnOutput = false, returnState = false) => {
  if (!input || typeof input !== 'string') {
    throw new TypeError('Expected a non-empty string');
  }

  let parsed = { negated: false, fastpaths: true };

  if (options.fastpaths !== false && (input[0] === '.' || input[0] === '*')) {
    parsed.output = parse.fastpaths(input, options);
  }

  if (!parsed.output) {
    parsed = parse(input, options);
  }

  return picomatch.compileRe(parsed, options, returnOutput, returnState);
};

/**
 * Create a regular expression from the given regex source string.
 *
 * ```js
 * const picomatch = require('picomatch');
 * // picomatch.toRegex(source[, options]);
 *
 * const { output } = picomatch.parse('*.js');
 * console.log(picomatch.toRegex(output));
 * //=> /^(?:(?!\.)(?=.)[^/]*?\.js)$/
 * ```
 * @param {String} `source` Regular expression source string.
 * @param {Object} `options`
 * @return {RegExp}
 * @api public
 */

picomatch.toRegex = (source, options) => {
  try {
    const opts = options || {};
    return new RegExp(source, opts.flags || (opts.nocase ? 'i' : ''));
  } catch (err) {
    if (options && options.debug === true) throw err;
    return /$^/;
  }
};

/**
 * Picomatch constants.
 * @return {Object}
 */

picomatch.constants = constants;

/**
 * Expose "picomatch"
 */

module.exports = picomatch;


/***/ },

/***/ 781
(module, __unused_webpack_exports, __nccwpck_require__) {



const utils = __nccwpck_require__(59);
const {
  CHAR_ASTERISK,             /* * */
  CHAR_AT,                   /* @ */
  CHAR_BACKWARD_SLASH,       /* \ */
  CHAR_COMMA,                /* , */
  CHAR_DOT,                  /* . */
  CHAR_EXCLAMATION_MARK,     /* ! */
  CHAR_FORWARD_SLASH,        /* / */
  CHAR_LEFT_CURLY_BRACE,     /* { */
  CHAR_LEFT_PARENTHESES,     /* ( */
  CHAR_LEFT_SQUARE_BRACKET,  /* [ */
  CHAR_PLUS,                 /* + */
  CHAR_QUESTION_MARK,        /* ? */
  CHAR_RIGHT_CURLY_BRACE,    /* } */
  CHAR_RIGHT_PARENTHESES,    /* ) */
  CHAR_RIGHT_SQUARE_BRACKET  /* ] */
} = __nccwpck_require__(595);

const isPathSeparator = code => {
  return code === CHAR_FORWARD_SLASH || code === CHAR_BACKWARD_SLASH;
};

const depth = token => {
  if (token.isPrefix !== true) {
    token.depth = token.isGlobstar ? Infinity : 1;
  }
};

/**
 * Quickly scans a glob pattern and returns an object with a handful of
 * useful properties, like `isGlob`, `path` (the leading non-glob, if it exists),
 * `glob` (the actual pattern), `negated` (true if the path starts with `!` but not
 * with `!(`) and `negatedExtglob` (true if the path starts with `!(`).
 *
 * ```js
 * const pm = require('picomatch');
 * console.log(pm.scan('foo/bar/*.js'));
 * { isGlob: true, input: 'foo/bar/*.js', base: 'foo/bar', glob: '*.js' }
 * ```
 * @param {String} `str`
 * @param {Object} `options`
 * @return {Object} Returns an object with tokens and regex source string.
 * @api public
 */

const scan = (input, options) => {
  const opts = options || {};

  const length = input.length - 1;
  const scanToEnd = opts.parts === true || opts.scanToEnd === true;
  const slashes = [];
  const tokens = [];
  const parts = [];

  let str = input;
  let index = -1;
  let start = 0;
  let lastIndex = 0;
  let isBrace = false;
  let isBracket = false;
  let isGlob = false;
  let isExtglob = false;
  let isGlobstar = false;
  let braceEscaped = false;
  let backslashes = false;
  let negated = false;
  let negatedExtglob = false;
  let finished = false;
  let braces = 0;
  let prev;
  let code;
  let token = { value: '', depth: 0, isGlob: false };

  const eos = () => index >= length;
  const peek = () => str.charCodeAt(index + 1);
  const advance = () => {
    prev = code;
    return str.charCodeAt(++index);
  };

  while (index < length) {
    code = advance();
    let next;

    if (code === CHAR_BACKWARD_SLASH) {
      backslashes = token.backslashes = true;
      code = advance();

      if (code === CHAR_LEFT_CURLY_BRACE) {
        braceEscaped = true;
      }
      continue;
    }

    if (braceEscaped === true || code === CHAR_LEFT_CURLY_BRACE) {
      braces++;

      while (eos() !== true && (code = advance())) {
        if (code === CHAR_BACKWARD_SLASH) {
          backslashes = token.backslashes = true;
          advance();
          continue;
        }

        if (code === CHAR_LEFT_CURLY_BRACE) {
          braces++;
          continue;
        }

        if (braceEscaped !== true && code === CHAR_DOT && (code = advance()) === CHAR_DOT) {
          isBrace = token.isBrace = true;
          isGlob = token.isGlob = true;
          finished = true;

          if (scanToEnd === true) {
            continue;
          }

          break;
        }

        if (braceEscaped !== true && code === CHAR_COMMA) {
          isBrace = token.isBrace = true;
          isGlob = token.isGlob = true;
          finished = true;

          if (scanToEnd === true) {
            continue;
          }

          break;
        }

        if (code === CHAR_RIGHT_CURLY_BRACE) {
          braces--;

          if (braces === 0) {
            braceEscaped = false;
            isBrace = token.isBrace = true;
            finished = true;
            break;
          }
        }
      }

      if (scanToEnd === true) {
        continue;
      }

      break;
    }

    if (code === CHAR_FORWARD_SLASH) {
      slashes.push(index);
      tokens.push(token);
      token = { value: '', depth: 0, isGlob: false };

      if (finished === true) continue;
      if (prev === CHAR_DOT && index === (start + 1)) {
        start += 2;
        continue;
      }

      lastIndex = index + 1;
      continue;
    }

    if (opts.noext !== true) {
      const isExtglobChar = code === CHAR_PLUS
        || code === CHAR_AT
        || code === CHAR_ASTERISK
        || code === CHAR_QUESTION_MARK
        || code === CHAR_EXCLAMATION_MARK;

      if (isExtglobChar === true && peek() === CHAR_LEFT_PARENTHESES) {
        isGlob = token.isGlob = true;
        isExtglob = token.isExtglob = true;
        finished = true;
        if (code === CHAR_EXCLAMATION_MARK && index === start) {
          negatedExtglob = true;
        }

        if (scanToEnd === true) {
          while (eos() !== true && (code = advance())) {
            if (code === CHAR_BACKWARD_SLASH) {
              backslashes = token.backslashes = true;
              code = advance();
              continue;
            }

            if (code === CHAR_RIGHT_PARENTHESES) {
              isGlob = token.isGlob = true;
              finished = true;
              break;
            }
          }
          continue;
        }
        break;
      }
    }

    if (code === CHAR_ASTERISK) {
      if (prev === CHAR_ASTERISK) isGlobstar = token.isGlobstar = true;
      isGlob = token.isGlob = true;
      finished = true;

      if (scanToEnd === true) {
        continue;
      }
      break;
    }

    if (code === CHAR_QUESTION_MARK) {
      isGlob = token.isGlob = true;
      finished = true;

      if (scanToEnd === true) {
        continue;
      }
      break;
    }

    if (code === CHAR_LEFT_SQUARE_BRACKET) {
      while (eos() !== true && (next = advance())) {
        if (next === CHAR_BACKWARD_SLASH) {
          backslashes = token.backslashes = true;
          advance();
          continue;
        }

        if (next === CHAR_RIGHT_SQUARE_BRACKET) {
          isBracket = token.isBracket = true;
          isGlob = token.isGlob = true;
          finished = true;
          break;
        }
      }

      if (scanToEnd === true) {
        continue;
      }

      break;
    }

    if (opts.nonegate !== true && code === CHAR_EXCLAMATION_MARK && index === start) {
      negated = token.negated = true;
      start++;
      continue;
    }

    if (opts.noparen !== true && code === CHAR_LEFT_PARENTHESES) {
      isGlob = token.isGlob = true;

      if (scanToEnd === true) {
        while (eos() !== true && (code = advance())) {
          if (code === CHAR_LEFT_PARENTHESES) {
            backslashes = token.backslashes = true;
            code = advance();
            continue;
          }

          if (code === CHAR_RIGHT_PARENTHESES) {
            finished = true;
            break;
          }
        }
        continue;
      }
      break;
    }

    if (isGlob === true) {
      finished = true;

      if (scanToEnd === true) {
        continue;
      }

      break;
    }
  }

  if (opts.noext === true) {
    isExtglob = false;
    isGlob = false;
  }

  let base = str;
  let prefix = '';
  let glob = '';

  if (start > 0) {
    prefix = str.slice(0, start);
    str = str.slice(start);
    lastIndex -= start;
  }

  if (base && isGlob === true && lastIndex > 0) {
    base = str.slice(0, lastIndex);
    glob = str.slice(lastIndex);
  } else if (isGlob === true) {
    base = '';
    glob = str;
  } else {
    base = str;
  }

  if (base && base !== '' && base !== '/' && base !== str) {
    if (isPathSeparator(base.charCodeAt(base.length - 1))) {
      base = base.slice(0, -1);
    }
  }

  if (opts.unescape === true) {
    if (glob) glob = utils.removeBackslashes(glob);

    if (base && backslashes === true) {
      base = utils.removeBackslashes(base);
    }
  }

  const state = {
    prefix,
    input,
    start,
    base,
    glob,
    isBrace,
    isBracket,
    isGlob,
    isExtglob,
    isGlobstar,
    negated,
    negatedExtglob
  };

  if (opts.tokens === true) {
    state.maxDepth = 0;
    if (!isPathSeparator(code)) {
      tokens.push(token);
    }
    state.tokens = tokens;
  }

  if (opts.parts === true || opts.tokens === true) {
    let prevIndex;

    for (let idx = 0; idx < slashes.length; idx++) {
      const n = prevIndex ? prevIndex + 1 : start;
      const i = slashes[idx];
      const value = input.slice(n, i);
      if (opts.tokens) {
        if (idx === 0 && start !== 0) {
          tokens[idx].isPrefix = true;
          tokens[idx].value = prefix;
        } else {
          tokens[idx].value = value;
        }
        depth(tokens[idx]);
        state.maxDepth += tokens[idx].depth;
      }
      if (idx !== 0 || value !== '') {
        parts.push(value);
      }
      prevIndex = i;
    }

    if (prevIndex && prevIndex + 1 < input.length) {
      const value = input.slice(prevIndex + 1);
      parts.push(value);

      if (opts.tokens) {
        tokens[tokens.length - 1].value = value;
        depth(tokens[tokens.length - 1]);
        state.maxDepth += tokens[tokens.length - 1].depth;
      }
    }

    state.slashes = slashes;
    state.parts = parts;
  }

  return state;
};

module.exports = scan;


/***/ },

/***/ 59
(__unused_webpack_module, exports, __nccwpck_require__) {



const path = __nccwpck_require__(928);
const win32 = process.platform === 'win32';
const {
  REGEX_BACKSLASH,
  REGEX_REMOVE_BACKSLASH,
  REGEX_SPECIAL_CHARS,
  REGEX_SPECIAL_CHARS_GLOBAL
} = __nccwpck_require__(595);

exports.isObject = val => val !== null && typeof val === 'object' && !Array.isArray(val);
exports.hasRegexChars = str => REGEX_SPECIAL_CHARS.test(str);
exports.isRegexChar = str => str.length === 1 && exports.hasRegexChars(str);
exports.escapeRegex = str => str.replace(REGEX_SPECIAL_CHARS_GLOBAL, '\\$1');
exports.toPosixSlashes = str => str.replace(REGEX_BACKSLASH, '/');

exports.removeBackslashes = str => {
  return str.replace(REGEX_REMOVE_BACKSLASH, match => {
    return match === '\\' ? '' : match;
  });
};

exports.supportsLookbehinds = () => {
  const segs = process.version.slice(1).split('.').map(Number);
  if (segs.length === 3 && segs[0] >= 9 || (segs[0] === 8 && segs[1] >= 10)) {
    return true;
  }
  return false;
};

exports.isWindows = options => {
  if (options && typeof options.windows === 'boolean') {
    return options.windows;
  }
  return win32 === true || path.sep === '\\';
};

exports.escapeLast = (input, char, lastIdx) => {
  const idx = input.lastIndexOf(char, lastIdx);
  if (idx === -1) return input;
  if (input[idx - 1] === '\\') return exports.escapeLast(input, char, idx - 1);
  return `${input.slice(0, idx)}\\${input.slice(idx)}`;
};

exports.removePrefix = (input, state = {}) => {
  let output = input;
  if (output.startsWith('./')) {
    output = output.slice(2);
    state.prefix = './';
  }
  return output;
};

exports.wrapOutput = (input, state = {}, options = {}) => {
  const prepend = options.contains ? '' : '^';
  const append = options.contains ? '' : '$';

  let output = `${prepend}(?:${input})${append}`;
  if (state.negated === true) {
    output = `(?:^(?!${output}).*$)`;
  }
  return output;
};


/***/ },

/***/ 421
(module) {

module.exports = require("node:child_process");

/***/ },

/***/ 598
(module) {

module.exports = require("node:crypto");

/***/ },

/***/ 24
(module) {

module.exports = require("node:fs");

/***/ },

/***/ 161
(module) {

module.exports = require("node:os");

/***/ },

/***/ 760
(module) {

module.exports = require("node:path");

/***/ },

/***/ 928
(module) {

module.exports = require("path");

/***/ },

/***/ 662
(module) {

module.exports = /*#__PURE__*/JSON.parse('{"language":"csharp","needs_dependencies":false,"fast":{"tool":"ast-grep","version":"0.51.4"},"build":{"tool":"dotnet","args":["build"]},"rules":[]}');

/***/ },

/***/ 214
(module) {

module.exports = /*#__PURE__*/JSON.parse('{"language":"javascript","needs_dependencies":true,"typecheck":{"tool":"tsc","args":["--noEmit"]},"lint":{"tool":"ast-grep","version":"0.51.4"},"rules":[]}');

/***/ },

/***/ 447
(module) {

module.exports = /*#__PURE__*/JSON.parse('{"language":"python","needs_dependencies":true,"typecheck":{"tool":"ty","version":"1.5.0","args":["check"]},"lint":{"tool":"ruff","version":"0.17.8","args":["check"]},"rules":[]}');

/***/ },

/***/ 711
(module) {

module.exports = /*#__PURE__*/JSON.parse('{"language":"rust","needs_dependencies":false,"fast":{"tool":"ast-grep","version":"0.51.4"},"build":{"tool":"clippy","args":["clippy","--all-targets","--","-D","warnings"]},"rules":[]}');

/***/ },

/***/ 20
(module) {

module.exports = /*#__PURE__*/JSON.parse('{"ty":{"version":"1.5.0","assets":{"linux-x64":{"url":"https://github.com/astral-sh/ty/releases/download/1.5.0/ty-x86_64-unknown-linux-gnu.tar.gz","sha256":"de0fbbcdecc1de7c6afc6f27719e342786113836ee1dc493c998b5a311e95e2e","archive":"tar.gz","binary":"ty-x86_64-unknown-linux-gnu/ty"},"linux-arm64":{"url":"https://github.com/astral-sh/ty/releases/download/1.5.0/ty-aarch64-unknown-linux-gnu.tar.gz","sha256":"c36bc9968dcc9dd8788bd220eef0b3d988e9e160cb4326ef43fb2796466eddd2","archive":"tar.gz","binary":"ty-aarch64-unknown-linux-gnu/ty"},"win32-x64":{"url":"https://github.com/astral-sh/ty/releases/download/1.5.0/ty-x86_64-pc-windows-msvc.zip","sha256":"6178f2e7631fff8021a6cdcb89a0720ea5139c73a90c765988e75d6fbba5da41","archive":"zip","binary":"ty.exe"},"win32-arm64":{"url":"https://github.com/astral-sh/ty/releases/download/1.5.0/ty-aarch64-pc-windows-msvc.zip","sha256":"2a5545b2275ccaaff7e77967090c321ca4473c6005e1e7eb0f936e36aa7c86d0","archive":"zip","binary":"ty.exe"}}},"ruff":{"version":"0.17.8","assets":{"linux-x64":{"url":"https://github.com/astral-sh/ruff/releases/download/0.17.8/ruff-x86_64-unknown-linux-gnu.tar.gz","sha256":"eb8f0373b712c82e328f85665d1db98ca3442c7e3a7bf6ba64bc9cbaaf94d5d5","archive":"tar.gz","binary":"ruff-x86_64-unknown-linux-gnu/ruff"},"linux-arm64":{"url":"https://github.com/astral-sh/ruff/releases/download/0.17.8/ruff-aarch64-unknown-linux-gnu.tar.gz","sha256":"331d7d3e4a1c2f2faf54336f796c5b77f31befd57fab370b9eeec02b29c46e19","archive":"tar.gz","binary":"ruff-aarch64-unknown-linux-gnu/ruff"},"win32-x64":{"url":"https://github.com/astral-sh/ruff/releases/download/0.17.8/ruff-x86_64-pc-windows-msvc.zip","sha256":"ed862f3aa59beac013c20006dc283b2b8db9ffe2eae04d2fbe36e2ada9c2bed0","archive":"zip","binary":"ruff.exe"},"win32-arm64":{"url":"https://github.com/astral-sh/ruff/releases/download/0.17.8/ruff-aarch64-pc-windows-msvc.zip","sha256":"fddc23e264ebc264a3cb9bd756de5790aebf207537a21c29b135e8895dedf6b3","archive":"zip","binary":"ruff.exe"}}},"ast-grep":{"version":"0.51.4","assets":{"linux-x64":{"url":"https://github.com/ast-grep/ast-grep/releases/download/0.51.4/app-x86_64-unknown-linux-gnu.zip","sha256":"d45e3e09868fe7feda84a8d3ea507529c651b5a251e4a39b628a4030180b02e1","archive":"zip","binary":"ast-grep"},"linux-arm64":{"url":"https://github.com/ast-grep/ast-grep/releases/download/0.51.4/app-aarch64-unknown-linux-gnu.zip","sha256":"f69f77886e2facaf1ef953566f2dc50cbdc8a6ee0f491d77bbb213443fc7113b","archive":"zip","binary":"ast-grep"},"win32-x64":{"url":"https://github.com/ast-grep/ast-grep/releases/download/0.51.4/app-x86_64-pc-windows-msvc.zip","sha256":"815abb95d923b4468dc5cae419b8e5af337de2622711cff51545539294114295","archive":"zip","binary":"ast-grep.exe"},"win32-arm64":{"url":"https://github.com/ast-grep/ast-grep/releases/download/0.51.4/app-aarch64-pc-windows-msvc.zip","sha256":"6b7802e86c7a954222471320ddcceea1937d8f1932667bec2e0a0dbd815d9de5","archive":"zip","binary":"ast-grep.exe"}}}}');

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
/******/ 	var __webpack_exports__ = __nccwpck_require__(499);
/******/ 	module.exports = __webpack_exports__;
/******/ 	
/******/ })()
;