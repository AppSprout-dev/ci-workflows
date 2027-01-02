/******/ (() => { // webpackBootstrap
/******/ 	"use strict";
/******/ 	var __webpack_modules__ = ({

/***/ 917
(module, __unused_webpack_exports, __nccwpck_require__) {



const fs = __nccwpck_require__(24);
const path = __nccwpck_require__(760);
const core = __nccwpck_require__(536);
const { errorMessage, isInputError } = __nccwpck_require__(357);
const { parseBoolean, parseEnum, parseTestSelect } = __nccwpck_require__(844);
const { loadConfig, buildMap, readMap, writeMap, selectTests } = __nccwpck_require__(219);
const { scoreWouldHaveMissed } = __nccwpck_require__(670);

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

if (require.main === require.cache[eval('__filename')]) {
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

/***/ 389
(module, __unused_webpack_exports, __nccwpck_require__) {



const crypto = __nccwpck_require__(598);
const fs = __nccwpck_require__(24);
const path = __nccwpck_require__(760);
const { spawnSync } = __nccwpck_require__(421);
const { matchesAny } = __nccwpck_require__(300);
const { sha256Canonical } = __nccwpck_require__(220);

const MAP_FORMAT_VERSION = 1;
const CARGO_FULL_SUITE_PATHS = [
  "Cargo.lock",
  "**/Cargo.lock",
  "Cargo.toml",
  "**/Cargo.toml",
  "**/build.rs",
  "rust-toolchain",
  "rust-toolchain.toml",
  "**/rust-toolchain",
  "**/rust-toolchain.toml",
  ".cargo/**",
  "**/.cargo/**",
  ".github/**",
  ".ci/**",
  "Makefile",
  "**/Makefile",
];

/**
 * @param {string} filePath
 * @returns {string}
 */
function sha256File(filePath) {
  return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

/**
 * @returns {{ os: string, arch: string, rustc: string, cargo: string }}
 */
function detectCargoEnvironment() {
  const rustc = spawnSync("rustc", ["-V"], { encoding: "utf8" });
  const cargo = spawnSync("cargo", ["-V"], { encoding: "utf8" });
  return {
    os: process.platform,
    arch: process.arch,
    rustc: rustc.status === 0 ? String(rustc.stdout || rustc.stderr || "").trim() : "",
    cargo: cargo.status === 0 ? String(cargo.stdout || cargo.stderr || "").trim() : "",
  };
}

/**
 * @param {string} workdir
 * @returns {{ ok: boolean, reason: string, metadata?: Record<string, unknown> }}
 */
function loadMetadata(workdir) {
  const result = spawnSync("cargo", ["metadata", "--format-version", "1", "--no-deps", "--offline"], {
    cwd: workdir,
    encoding: "utf8",
    maxBuffer: 20 * 1024 * 1024,
  });
  if (result.status !== 0) {
    const retry = spawnSync("cargo", ["metadata", "--format-version", "1", "--no-deps"], {
      cwd: workdir,
      encoding: "utf8",
      maxBuffer: 20 * 1024 * 1024,
    });
    if (retry.status !== 0) {
      return { ok: false, reason: `cargo metadata failed: ${retry.stderr || retry.stdout || result.stderr || "error"}` };
    }
    try {
      return { ok: true, reason: "cargo metadata", metadata: JSON.parse(retry.stdout) };
    } catch (err) {
      return { ok: false, reason: `cargo metadata is unreadable: ${err instanceof Error ? err.message : String(err)}` };
    }
  }
  try {
    return { ok: true, reason: "cargo metadata", metadata: JSON.parse(result.stdout) };
  } catch (err) {
    return { ok: false, reason: `cargo metadata is unreadable: ${err instanceof Error ? err.message : String(err)}` };
  }
}

/**
 * @param {string} workdir
 * @param {string} manifestPath
 * @returns {string}
 */
function packageRoot(workdir, manifestPath) {
  const abs = path.resolve(manifestPath);
  return path.relative(workdir, path.dirname(abs)).replace(/\\/g, "/") || ".";
}

/**
 * @param {Record<string, unknown>} metadata
 * @param {string} workdir
 */
function workspaceGraph(metadata, workdir) {
  const packages = Array.isArray(metadata.packages) ? metadata.packages : [];
  const members = new Set(Array.isArray(metadata.workspace_members) ? metadata.workspace_members.map(String) : []);
  /** @type {Record<string, { name: string, manifest_path: string, root: string, dependencies: string[] }>} */
  const byName = {};
  /** @type {Record<string, string>} */
  const idToName = {};
  for (const raw of packages) {
    const pkg = /** @type {{ id?: string, name?: string, manifest_path?: string, dependencies?: { name?: string }[] }} */ (raw);
    if (!pkg.id || !pkg.name || !pkg.manifest_path) {
      continue;
    }
    if (members.size && !members.has(String(pkg.id))) {
      continue;
    }
    idToName[String(pkg.id)] = String(pkg.name);
    byName[String(pkg.name)] = {
      name: String(pkg.name),
      manifest_path: path.relative(workdir, pkg.manifest_path).replace(/\\/g, "/"),
      root: packageRoot(workdir, pkg.manifest_path),
      dependencies: [],
    };
  }
  for (const raw of packages) {
    const pkg = /** @type {{ id?: string, name?: string, dependencies?: { name?: string }[] }} */ (raw);
    if (!pkg.name || !byName[String(pkg.name)]) {
      continue;
    }
    const deps = Array.isArray(pkg.dependencies) ? pkg.dependencies : [];
    byName[String(pkg.name)].dependencies = [
      ...new Set(deps.map((dep) => String(dep.name || "")).filter((name) => name && byName[name])),
    ].sort();
  }
  return byName;
}

/**
 * @param {Record<string, { dependencies: string[] }>} packages
 * @returns {Record<string, string[]>}
 */
function reverseDependents(packages) {
  /** @type {Record<string, Set<string>>} */
  const reverse = {};
  for (const name of Object.keys(packages)) {
    reverse[name] = reverse[name] || new Set();
  }
  for (const [name, row] of Object.entries(packages)) {
    for (const dep of row.dependencies || []) {
      reverse[dep] = reverse[dep] || new Set();
      reverse[dep].add(name);
    }
  }
  /** @type {Record<string, string[]>} */
  const out = {};
  for (const [name, set] of Object.entries(reverse)) {
    out[name] = [...set].sort();
  }
  return out;
}

/**
 * @param {string} start
 * @param {Record<string, string[]>} reverse
 * @returns {string[]}
 */
function affectedPackages(start, reverse) {
  /** @type {Set<string>} */
  const found = new Set();
  const queue = [start];
  while (queue.length) {
    const current = queue.shift();
    if (!current || found.has(current)) {
      continue;
    }
    found.add(current);
    for (const next of reverse[current] || []) {
      queue.push(next);
    }
  }
  return [...found].sort();
}

/**
 * @param {string} dir
 * @param {(rel: string) => boolean} [keep]
 * @returns {string[]}
 */
function listRelFiles(dir, keep) {
  /** @type {string[]} */
  const out = [];
  /**
   * @param {string} current
   */
  const walk = (current) => {
    if (!fs.existsSync(current)) {
      return;
    }
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      if (entry.name === ".git" || entry.name === ".ci-workflows" || entry.name === "target" || entry.name === "node_modules") {
        continue;
      }
      const full = path.join(current, entry.name);
      const rel = path.relative(dir, full).replace(/\\/g, "/");
      if (entry.isDirectory()) {
        walk(full);
      } else if (!keep || keep(rel)) {
        out.push(rel);
      }
    }
  };
  walk(dir);
  return out.sort();
}

/**
 * @param {string} posix
 * @returns {boolean}
 */
function rootPackageOwns(posix) {
  if (posix === "Cargo.toml" || posix === "build.rs") {
    return true;
  }
  return (
    posix === "src" ||
    posix.startsWith("src/") ||
    posix === "tests" ||
    posix.startsWith("tests/") ||
    posix === "benches" ||
    posix.startsWith("benches/") ||
    posix === "examples" ||
    posix.startsWith("examples/")
  );
}

/**
 * @param {string} rel
 * @param {Record<string, { root: string }>} packages
 * @returns {string}
 */
function packageForPath(rel, packages) {
  const posix = rel.replace(/\\/g, "/");
  let best = "";
  let bestLen = -1;
  for (const [name, row] of Object.entries(packages)) {
    const root = row.root === "." ? "" : row.root;
    if (root === "") {
      if (rootPackageOwns(posix) && bestLen < 0) {
        best = name;
        bestLen = 0;
      }
      continue;
    }
    if (posix === root || posix.startsWith(`${root}/`)) {
      if (root.length > bestLen) {
        best = name;
        bestLen = root.length;
      }
    }
  }
  return best;
}

/**
 * @param {string} workdir
 * @param {{ sourceRun?: string, commit?: string }} [meta]
 */
function buildCargoMap(workdir, meta) {
  const loaded = loadMetadata(workdir);
  if (!loaded.ok || !loaded.metadata) {
    throw new Error(loaded.reason);
  }
  const packages = workspaceGraph(loaded.metadata, workdir);
  if (!Object.keys(packages).length) {
    throw new Error("cargo metadata listed no workspace packages");
  }
  /** @type {Record<string, { sha256: string, package: string }>} */
  const files = {};
  for (const rel of listRelFiles(workdir)) {
    const pkg = packageForPath(rel, packages);
    if (!pkg) {
      continue;
    }
    files[rel] = { sha256: sha256File(path.join(workdir, rel)), package: pkg };
  }
  const env = detectCargoEnvironment();
  if (!env.rustc || !env.cargo) {
    throw new Error("rustc or cargo is not available to build the selection map");
  }
  const body = {
    format_version: MAP_FORMAT_VERSION,
    language: "cargo",
    environment: env,
    generated_commit: (meta && meta.commit) || "",
    source_run: (meta && meta.sourceRun) || "",
    packages,
    reverse: reverseDependents(packages),
    files,
  };
  return { ...body, map_sha256: sha256Canonical(body) };
}

/**
 * @param {unknown} raw
 */
function verifyCargoMap(raw) {
  if (!raw || typeof raw !== "object") {
    return { ok: false, reason: "selection map is missing or unreadable" };
  }
  const map = /** @type {Record<string, unknown>} */ (raw);
  if (Number(map.format_version) !== MAP_FORMAT_VERSION) {
    return { ok: false, reason: "selection map format is unknown" };
  }
  if (String(map.language || "") !== "cargo") {
    return { ok: false, reason: "selection map language is not cargo" };
  }
  const copy = { ...map };
  const claimed = String(copy.map_sha256 || "");
  delete copy.map_sha256;
  if (!claimed || claimed !== sha256Canonical(copy)) {
    return { ok: false, reason: "selection map hash does not match" };
  }
  return { ok: true, reason: "map hash matches", map };
}

/**
 * @param {Record<string, unknown>} map
 * @param {{ os: string, arch: string, rustc: string, cargo: string }} env
 */
function cargoEnvironmentMatches(map, env) {
  const recorded = map.environment && typeof map.environment === "object" ? /** @type {Record<string, string>} */ (map.environment) : {};
  if (recorded.os !== env.os || recorded.arch !== env.arch) {
    return false;
  }
  if (!recorded.rustc || !env.rustc || recorded.rustc !== env.rustc) {
    return false;
  }
  if (!recorded.cargo || !env.cargo || recorded.cargo !== env.cargo) {
    return false;
  }
  return true;
}

/**
 * @param {string} posix
 * @param {string[]} extraFull
 */
function cargoRequiresFullSuite(posix, extraFull) {
  if (matchesAny(posix, [...CARGO_FULL_SUITE_PATHS, ...extraFull])) {
    return true;
  }
  const base = path.basename(posix);
  return base === "build.rs" || base === "Cargo.toml" || base === "Cargo.lock" || base.startsWith("rust-toolchain");
}

/**
 * @param {{ workdir: string, extraFull: string[], map: Record<string, unknown> | null, mapPath?: string, eventName: string, ref: string, integrationBranch: string, baseSha: string, changedFiles: (workdir: string, baseSha: string) => { ok: boolean, files: string[], reason: string } }} input
 */
function selectCargoTests(input) {
  /**
   * @param {string} reason
   */
  const full = (reason) => ({
    mode: "full",
    reason,
    selected: /** @type {string[]} */ ([]),
    args: "",
    fail_closed: true,
  });

  const verified = verifyCargoMap(input.map);
  if (!verified.ok || !verified.map) {
    return full(verified.reason);
  }
  const map = verified.map;
  const env = detectCargoEnvironment();
  if (!env.rustc || !env.cargo) {
    return full("rustc or cargo is not available");
  }
  if (!cargoEnvironmentMatches(map, env)) {
    return full("selection map was built in another environment");
  }

  const diff = input.changedFiles(input.workdir, input.baseSha);
  if (!diff.ok) {
    return full(diff.reason);
  }
  if (!diff.files.length) {
    return full("changed file list is empty");
  }

  const files = /** @type {Record<string, { sha256: string, package: string }>} */ (map.files || {});
  const packages = /** @type {Record<string, { name: string }>} */ (map.packages || {});
  const mapPath = String(input.mapPath || ".ci/test-select-map.json").replace(/\\/g, "/");
  const changed = diff.files.map((rel) => rel.replace(/\\/g, "/")).filter((posix) => posix !== mapPath);
  const docsOnly = changed.length > 0 && changed.every((posix) => matchesAny(posix, ["**/*.md", "docs/**", "LICENSE", "LICENSE.*", ".gitignore"]));

  for (const posix of changed) {
    if (cargoRequiresFullSuite(posix, input.extraFull)) {
      return full(`${posix} requires the full suite`);
    }
    if (docsOnly && matchesAny(posix, ["**/*.md", "docs/**", "LICENSE", "LICENSE.*", ".gitignore"])) {
      continue;
    }
    if (!files[posix]) {
      if (!fs.existsSync(path.join(input.workdir, posix))) {
        return full(`${posix} was removed`);
      }
      return full(`${posix} is new or unmapped`);
    }
  }

  for (const rel of Object.keys(files)) {
    const fullPath = path.join(input.workdir, rel);
    if (!fs.existsSync(fullPath)) {
      return full(`${rel} from the map is missing on disk`);
    }
    const current = sha256File(fullPath);
    if (files[rel].sha256 !== current && !diff.files.includes(rel)) {
      return full(`selection map is stale for ${rel}`);
    }
  }

  let currentMap;
  try {
    currentMap = buildCargoMap(input.workdir, {});
  } catch (err) {
    return full(`current tree cannot be mapped: ${err instanceof Error ? err.message : String(err)}`);
  }

  /** @type {Set<string>} */
  const selected = new Set();
  for (const posix of changed) {
    if (docsOnly && matchesAny(posix, ["**/*.md", "docs/**", "LICENSE", "LICENSE.*", ".gitignore"])) {
      continue;
    }
    const pkg = (currentMap.files[posix] && currentMap.files[posix].package) || packageForPath(posix, currentMap.packages);
    if (!pkg) {
      return full(`${posix} is new or unmapped`);
    }
    for (const name of affectedPackages(pkg, currentMap.reverse)) {
      selected.add(name);
    }
  }

  const list = [...selected].sort();
  const total = Object.keys(packages).length;
  if (!list.length) {
    return full("selector mapped no tests");
  }
  if (list.length === total) {
    return { mode: "full", reason: "selection covers the full suite", selected: list, args: "", fail_closed: false };
  }
  return {
    mode: "subset",
    reason: `selected ${list.length} of ${total} crates`,
    selected: list,
    args: list.map((name) => `-p ${name}`).join(" "),
    fail_closed: false,
  };
}

/**
 * Split a command string into argv, honoring quotes and escapes.
 * @param {string} command
 * @returns {string[]}
 */
function splitCommandArgv(command) {
  return splitCommandTokens(command).map((token) => token.value);
}

/**
 * Split a command into decoded values plus the original source text of each
 * token, so a rewrite can keep the caller's quoting.
 * @param {string} command
 * @returns {{ raw: string, value: string }[]}
 */
function splitCommandTokens(command) {
  /** @type {{ raw: string, value: string }[]} */
  const tokens = [];
  const text = String(command || "");
  let i = 0;
  while (i < text.length) {
    while (i < text.length && (text[i] === " " || text[i] === "\t" || text[i] === "\n")) {
      i += 1;
    }
    if (i >= text.length) {
      break;
    }
    const start = i;
    let value = "";
    let quote = "";
    while (i < text.length) {
      const c = text[i];
      if (quote) {
        if (quote === "'" && c === "'") {
          quote = "";
          i += 1;
          continue;
        }
        if (quote === '"' && c === '"') {
          quote = "";
          i += 1;
          continue;
        }
        if (quote === '"' && c === "\\" && i + 1 < text.length) {
          value += text[i + 1];
          i += 2;
          continue;
        }
        value += c;
        i += 1;
        continue;
      }
      if (c === " " || c === "\t" || c === "\n") {
        break;
      }
      if (c === "'" || c === '"') {
        quote = c;
        i += 1;
        continue;
      }
      if (c === "\\" && i + 1 < text.length) {
        value += text[i + 1];
        i += 2;
        continue;
      }
      value += c;
      i += 1;
    }
    tokens.push({ raw: text.slice(start, i), value });
  }
  return tokens;
}

/**
 * @param {string} command
 * @param {string} args
 * @returns {string}
 */
function applyCargoSelection(command, args) {
  const trimmed = String(command || "").trim();
  if (!args) {
    return trimmed;
  }
  const tokens = splitCommandTokens(trimmed);
  const dash = tokens.findIndex((token) => token.value === "--");
  const head = dash >= 0 ? tokens.slice(0, dash) : tokens.slice();
  const tail = dash >= 0 ? tokens.slice(dash) : [];
  const filtered = head.filter((token) => token.value !== "--workspace" && token.value !== "--all");
  const extra = String(args)
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  return [...filtered.map((token) => token.raw), ...extra, ...tail.map((token) => token.raw)].join(" ");
}

module.exports = {
  MAP_FORMAT_VERSION,
  CARGO_FULL_SUITE_PATHS,
  detectCargoEnvironment,
  loadMetadata,
  workspaceGraph,
  reverseDependents,
  affectedPackages,
  packageForPath,
  buildCargoMap,
  verifyCargoMap,
  cargoEnvironmentMatches,
  cargoRequiresFullSuite,
  selectCargoTests,
  splitCommandArgv,
  splitCommandTokens,
  applyCargoSelection,
};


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

/***/ 300
(module) {



/**
 * Minimal glob: ** matches across directories, * matches within a segment.
 * @param {string} pattern
 * @returns {RegExp}
 */
function globToRegExp(pattern) {
  const normalized = String(pattern || "").replace(/\\/g, "/");
  let out = "^";
  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized[i];
    if (ch === "*" && normalized[i + 1] === "*") {
      out += ".*";
      i += 1;
      if (normalized[i + 1] === "/") {
        i += 1;
      }
    } else if (ch === "*") {
      out += "[^/]*";
    } else if (ch === "?") {
      out += "[^/]";
    } else if ("+.^${}()|[]\\".includes(ch)) {
      out += `\\${ch}`;
    } else {
      out += ch;
    }
  }
  out += "$";
  return new RegExp(out);
}

/**
 * @param {string} relPath
 * @param {string[]} patterns
 * @returns {boolean}
 */
function matchesAny(relPath, patterns) {
  const value = String(relPath || "").replace(/\\/g, "/");
  return (patterns || []).some((pattern) => globToRegExp(pattern).test(value));
}

module.exports = { globToRegExp, matchesAny };


/***/ },

/***/ 664
(module) {



/**
 * @param {unknown} text
 * @returns {string}
 */
function decode(text) {
  return String(text || "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

/**
 * @param {string} tag
 * @param {string} name
 * @returns {string}
 */
function attr(tag, name) {
  const match = tag.match(new RegExp(`(?:^|\\s)${name}\\s*=\\s*"([^"]*)"`, "i"));
  if (match) {
    return decode(match[1]);
  }
  const single = tag.match(new RegExp(`(?:^|\\s)${name}\\s*=\\s*'([^']*)'`, "i"));
  return single ? decode(single[1]) : "";
}

/**
 * @param {unknown} xml
 * @returns {string}
 */
function stripBom(xml) {
  return String(xml || "").replace(/^\uFEFF/, "");
}

/**
 * @param {unknown} xml
 * @returns {string}
 */
function suiteName(xml) {
  const text = stripBom(xml);
  const match = text.match(/<testsuite\b([^>]*)>/i);
  return match ? attr(match[1], "name") : "";
}

/**
 * @param {unknown} value
 * @returns {number | null}
 */
function parseCount(value) {
  const text = String(value || "").trim();
  if (!text) {
    return null;
  }
  if (!/^[0-9]+$/.test(text)) {
    return null;
  }
  return Number(text);
}

/**
 * @param {string} xml
 * @returns {{ start: number, end: number, attrs: string, inner: string }[]}
 */
function topLevelSuites(xml) {
  /** @type {{ start: number, end: number, attrs: string, inner: string }[]} */
  const suites = [];
  const openRe = /<testsuite\b([^>]*)>/gi;
  let match;
  while ((match = openRe.exec(xml))) {
    const start = match.index;
    const attrs = match[1] || "";
    const selfClosing = /\/\s*$/.test(attrs);
    if (selfClosing) {
      suites.push({ start, end: openRe.lastIndex, attrs, inner: "" });
      continue;
    }
    const close = xml.toLowerCase().indexOf("</testsuite>", openRe.lastIndex);
    if (close < 0) {
      return [];
    }
    const end = close + "</testsuite>".length;
    suites.push({ start, end, attrs, inner: xml.slice(openRe.lastIndex, close) });
    openRe.lastIndex = end;
  }
  return suites;
}

/**
 * Count tests from JUnit XML. Does not change failure parsing.
 *
 * @param {unknown} xml
 * @returns {{ status: "counted" | "error", executed: number | null, skipped: number | null, failed: number | null, message: string }}
 */
function parseJunitCounts(xml) {
  const counts = parseJunitHeaderCounts(xml);
  const observed = observedJunitFailures(stripBom(xml));
  if (observed > (counts.failed || 0)) {
    return { ...counts, failed: observed };
  }
  return counts;
}

/**
 * Failures visible below the header, so a header that under-reports cannot
 * hide a failed case. Output and comment bodies are ignored.
 *
 * @param {string} xml
 * @returns {number}
 */
function observedJunitFailures(xml) {
  const body = xml
    .replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(system-out|system-err)\b[^>]*>[\s\S]*?<\/\1>/gi, "");
  let cases = 0;
  const caseRe = /<testcase\b[^>]*?\/>|<testcase\b[^>]*>([\s\S]*?)<\/testcase>/gi;
  let match;
  while ((match = caseRe.exec(body))) {
    if (match[1] && /<(failure|error)\b/i.test(match[1])) {
      cases += 1;
    }
  }
  let suites = 0;
  for (const suite of topLevelSuites(body)) {
    suites += (parseCount(attr(suite.attrs, "failures")) || 0) + (parseCount(attr(suite.attrs, "errors")) || 0);
  }
  return Math.max(cases, suites);
}

/**
 * @param {unknown} xml
 * @returns {{ status: "counted" | "error", executed: number | null, skipped: number | null, failed: number | null, message: string }}
 */
function parseJunitHeaderCounts(xml) {
  const text = stripBom(xml);
  if (!String(text).trim()) {
    return { status: "error", executed: null, skipped: null, failed: null, message: "JUnit file is empty" };
  }
  if (!/<testsuites?\b/i.test(text) && !/<testcase\b/i.test(text)) {
    return { status: "error", executed: null, skipped: null, failed: null, message: "JUnit file has no testsuite" };
  }

  const suitesTag = text.match(/<testsuites\b([^>]*)>/i);
  if (suitesTag) {
    const tests = parseCount(attr(suitesTag[1], "tests"));
    const skipped = parseCount(attr(suitesTag[1], "skipped")) || 0;
    const failures = parseCount(attr(suitesTag[1], "failures")) || 0;
    const errors = parseCount(attr(suitesTag[1], "errors")) || 0;
    if (tests != null) {
      if (skipped > tests) {
        return {
          status: "error",
          executed: null,
          skipped: null,
          failed: null,
          message: "JUnit skipped count is larger than tests",
        };
      }
      return {
        status: "counted",
        executed: tests - skipped,
        skipped,
        failed: failures + errors,
        message: "junit testsuites attributes",
      };
    }
  }

  const suites = topLevelSuites(text);
  if (suites.length) {
    let tests = 0;
    let skipped = 0;
    let failed = 0;
    let sawTests = false;
    for (const suite of suites) {
      const suiteTests = parseCount(attr(suite.attrs, "tests"));
      const suiteSkipped = parseCount(attr(suite.attrs, "skipped"));
      const suiteFailures = parseCount(attr(suite.attrs, "failures")) || 0;
      const suiteErrors = parseCount(attr(suite.attrs, "errors")) || 0;
      if (suiteTests == null) {
        const cases = suite.inner.match(/<testcase\b/gi) || [];
        const skippedCases = suite.inner.match(/<skipped\b/gi) || [];
        tests += cases.length;
        skipped += skippedCases.length;
        failed += (suite.inner.match(/<(failure|error)\b/gi) || []).length;
        sawTests = true;
        continue;
      }
      sawTests = true;
      tests += suiteTests;
      skipped += suiteSkipped || 0;
      failed += suiteFailures + suiteErrors;
    }
    if (!sawTests) {
      return { status: "error", executed: null, skipped: null, failed: null, message: "JUnit counts are missing" };
    }
    if (skipped > tests) {
      return {
        status: "error",
        executed: null,
        skipped: null,
        failed: null,
        message: "JUnit skipped count is larger than tests",
      };
    }
    return {
      status: "counted",
      executed: tests - skipped,
      skipped,
      failed,
      message: "junit testsuite attributes",
    };
  }

  const cases = text.match(/<testcase\b[\s\S]*?(?:\/>|<\/testcase>)/gi) || [];
  if (!cases.length) {
    return { status: "error", executed: null, skipped: null, failed: null, message: "JUnit file has no test cases or counts" };
  }
  let skipped = 0;
  let failed = 0;
  for (const item of cases) {
    if (/<skipped\b/i.test(item)) {
      skipped += 1;
    } else if (/<(failure|error)\b/i.test(item)) {
      failed += 1;
    }
  }
  return {
    status: "counted",
    executed: cases.length - skipped,
    skipped,
    failed,
    message: "junit testcase elements",
  };
}

/**
 * @param {unknown} xml
 * @returns {{ test_id: string | null, message: string, expected: string | null, actual: string | null, log_excerpt: string[] }[]}
 */
function parseJunit(xml) {
  /** @type {{ test_id: string | null, message: string, expected: string | null, actual: string | null, log_excerpt: string[] }[]} */
  const failures = [];
  const text = stripBom(xml);
  const caseRe = /<testcase\b([^>]*)\/>|<testcase\b([^>]*)>([\s\S]*?)<\/testcase>/gi;
  let match;
  while ((match = caseRe.exec(text))) {
    const attrs = match[1] || match[2] || "";
    const body = match[3] || "";
    const classname = attr(attrs, "classname");
    const name = attr(attrs, "name");
    const testId = classname && name ? `${classname}::${name}` : name || classname;
    const failMatch = body.match(/<(failure|error)\b([^>]*)\/>|<(failure|error)\b([^>]*)>([\s\S]*?)<\/\3>/i);
    if (!failMatch) {
      continue;
    }
    const failAttrs = failMatch[2] || failMatch[4] || "";
    const failBody = decode((failMatch[5] || "").trim());
    const message = attr(failAttrs, "message") || failBody.split(/\r?\n/)[0] || "failure";
    failures.push({
      test_id: testId || null,
      message,
      expected: attr(failAttrs, "expected") || null,
      actual: attr(failAttrs, "actual") || null,
      log_excerpt: failBody ? failBody.split(/\r?\n/) : [],
    });
  }
  return failures;
}

/**
 * Failed JUnit cases with the attributes needed to match a selection.
 *
 * @param {unknown} xml
 * @returns {{ test_id: string | null, classname: string, name: string, file: string }[]}
 */
function parseJunitFailedCases(xml) {
  /** @type {{ test_id: string | null, classname: string, name: string, file: string }[]} */
  const failures = [];
  const text = stripBom(xml);
  const caseRe = /<testcase\b([^>]*)\/>|<testcase\b([^>]*)>([\s\S]*?)<\/testcase>/gi;
  let match;
  while ((match = caseRe.exec(text))) {
    const attrs = match[1] || match[2] || "";
    const body = match[3] || "";
    if (!/<(failure|error)\b/i.test(body)) {
      continue;
    }
    const classname = attr(attrs, "classname");
    const name = attr(attrs, "name");
    const testId = classname && name ? `${classname}::${name}` : name || classname;
    failures.push({
      test_id: testId || null,
      classname,
      name,
      file: attr(attrs, "file"),
    });
  }
  return failures;
}

module.exports = { parseJunit, parseJunitCounts, parseJunitFailedCases, suiteName, stripBom };


/***/ },

/***/ 670
(module, __unused_webpack_exports, __nccwpck_require__) {



const fs = __nccwpck_require__(24);
const { parseJunitFailedCases, stripBom } = __nccwpck_require__(664);

/**
 * @param {string} value
 * @returns {string}
 */
function posix(value) {
  return String(value || "").replace(/\\/g, "/");
}

/**
 * @param {string} selected
 * @returns {string}
 */
function pytestModule(selected) {
  return posix(selected)
    .replace(/\.py$/i, "")
    .replace(/\//g, ".");
}

/**
 * @param {{ test_id: string | null, classname: string, name: string, file: string }} failure
 * @param {string[]} selected
 * @returns {boolean}
 */
function pytestFailureSelected(failure, selected) {
  const file = posix(failure.file);
  const classname = String(failure.classname || "");
  const testId = String(failure.test_id || "");
  for (const item of selected) {
    const rel = posix(item);
    const moduleName = pytestModule(rel);
    if (file && (file === rel || file.endsWith(`/${rel}`) || rel.endsWith(`/${file}`))) {
      return true;
    }
    if (classname === moduleName || classname.startsWith(`${moduleName}.`)) {
      return true;
    }
    if (testId === moduleName || testId.startsWith(`${moduleName}::`) || testId.startsWith(`${moduleName}.`)) {
      return true;
    }
  }
  return false;
}

/**
 * @param {{ test_id: string | null, classname: string, name: string, file: string }} failure
 * @param {string[]} selected
 * @returns {boolean}
 */
function cargoFailureSelected(failure, selected) {
  const haystack = [failure.classname, failure.name, failure.test_id, failure.file]
    .map((item) => String(item || ""))
    .join(" ");
  for (const crate of selected) {
    const name = String(crate || "");
    if (!name) {
      continue;
    }
    const token = new RegExp(`(?:^|[^A-Za-z0-9_])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:$|[^A-Za-z0-9_]|::)`);
    if (token.test(haystack) || haystack.startsWith(`${name}::`) || haystack === name) {
      return true;
    }
  }
  return false;
}

/**
 * Score a report-mode full suite against the selection enforce would have used.
 *
 * @param {{ mode?: string, selected?: unknown, language?: string }} selection
 * @param {string} junitPath
 * @returns {{ would_have_missed: boolean | null, missed_tests: string[], junit_status: string, ran: string }}
 */
function scoreWouldHaveMissed(selection, junitPath) {
  const ran = "full";
  if (!junitPath || !fs.existsSync(junitPath)) {
    return { would_have_missed: null, missed_tests: [], junit_status: "missing", ran };
  }
  let xml = "";
  try {
    xml = stripBom(fs.readFileSync(junitPath, "utf8"));
  } catch {
    return { would_have_missed: null, missed_tests: [], junit_status: "unreadable", ran };
  }
  if (!String(xml).trim()) {
    return { would_have_missed: null, missed_tests: [], junit_status: "empty", ran };
  }
  const mode = String((selection && selection.mode) || "full");
  const selectedRaw = selection && Array.isArray(selection.selected) ? selection.selected : [];
  const selected = selectedRaw.map((item) => String(item));
  if (mode !== "subset" || selected.length === 0) {
    return { would_have_missed: false, missed_tests: [], junit_status: "counted", ran };
  }
  const language = String((selection && selection.language) || "pytest");
  const failures = parseJunitFailedCases(xml);
  /** @type {string[]} */
  const missed = [];
  for (const failure of failures) {
    const inside =
      language === "cargo" ? cargoFailureSelected(failure, selected) : pytestFailureSelected(failure, selected);
    if (!inside) {
      missed.push(failure.test_id || failure.name || failure.classname || "(unnamed failure)");
    }
  }
  return {
    would_have_missed: missed.length > 0,
    missed_tests: missed,
    junit_status: "counted",
    ran,
  };
}

/**
 * Report-mode reuse never skips. Enforce decisions stay on reuseDecision.
 *
 * @param {{ skip: boolean, outcome: string, reason: string, reused_from_run?: string }} decision
 * @returns {{ skip: boolean, outcome: string, reason: string, reused_from_run: string, would_reuse: boolean, prediction: string, reuse_mode: string }}
 */
function reportReuseLookup(decision) {
  const wouldReuse = Boolean(decision && decision.skip);
  const source = wouldReuse ? String(decision.reused_from_run || "") : "";
  return {
    skip: false,
    outcome: "ran",
    reason: wouldReuse
      ? `would reuse from run ${source || "(unknown)"}; report mode still runs the job`
      : `${decision.reason}; report mode still runs the job`,
    reused_from_run: source,
    would_reuse: wouldReuse,
    prediction: wouldReuse ? "would-reuse" : "would-run",
    reuse_mode: "report",
  };
}

/**
 * @param {{ would_reuse?: boolean, real_result?: string }} input
 * @returns {{ real_result: string, reuse_would_have_been_correct: boolean | null }}
 */
function scoreReuseMatch(input) {
  const real = String((input && input.real_result) || "").toLowerCase();
  const realResult = real === "success" ? "success" : real === "cancelled" ? "cancelled" : "failure";
  if (!input || !input.would_reuse) {
    return { real_result: realResult, reuse_would_have_been_correct: null };
  }
  return {
    real_result: realResult,
    reuse_would_have_been_correct: realResult === "success",
  };
}

module.exports = {
  scoreWouldHaveMissed,
  reportReuseLookup,
  scoreReuseMatch,
  pytestFailureSelected,
  cargoFailureSelected,
};


/***/ },

/***/ 220
(module, __unused_webpack_exports, __nccwpck_require__) {



const crypto = __nccwpck_require__(598);
const fs = __nccwpck_require__(24);
const path = __nccwpck_require__(760);
const { spawnSync } = __nccwpck_require__(421);
const { hashFiles } = __nccwpck_require__(955);

const REUSE_FORMAT_VERSION = 1;
const NEVER_ELIGIBLE = new Set(["perf", "perf-gate", "nightly", "paid", "paid-gpu", "gpu", "hardware"]);

/**
 * @param {unknown} value
 * @returns {unknown}
 */
function canonicalize(value) {
  if (Array.isArray(value)) {
    return value.map((item) => canonicalize(item));
  }
  if (value && typeof value === "object") {
    /** @type {Record<string, unknown>} */
    const out = {};
    for (const key of Object.keys(value).sort()) {
      out[key] = canonicalize(/** @type {Record<string, unknown>} */ (value)[key]);
    }
    return out;
  }
  return value;
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function sha256Canonical(value) {
  return crypto.createHash("sha256").update(JSON.stringify(canonicalize(value))).digest("hex");
}

/**
 * @param {string} filePath
 * @returns {string}
 */
function fileSha256(filePath) {
  return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

/**
 * @param {string} workdir
 * @param {string} relPath
 * @returns {string}
 */
function gitBlobId(workdir, relPath) {
  const result = spawnSync("git", ["hash-object", relPath], { cwd: workdir, encoding: "utf8" });
  if (result.status === 0 && result.stdout.trim()) {
    return result.stdout.trim();
  }
  const full = path.resolve(workdir, relPath);
  if (!fs.existsSync(full)) {
    throw new Error(`declared input is missing: ${relPath}`);
  }
  return fileSha256(full);
}

/**
 * @param {string} workdir
 * @param {string[]} inputs
 * @returns {Record<string, string>}
 */
function hashInputs(workdir, inputs) {
  const rels = inputs.map((rel) => rel.replace(/\\/g, "/"));
  try {
    return hashFiles(workdir, rels);
  } catch {
    // Outside a usable git setup, keep the per-file fallback.
    /** @type {Record<string, string>} */
    const blobs = {};
    for (const rel of rels) {
      blobs[rel] = gitBlobId(workdir, rel);
    }
    return blobs;
  }
}

/**
 * @param {{ jobId: string, command: string, args?: string[], inputs: string[], workdir: string, reuseConfigPath: string, workflowPath: string, ciWorkflowsSha: string, toolchains?: Record<string, string>, envNames?: string[], env?: NodeJS.ProcessEnv, osName?: string, arch?: string, runnerImage?: string, repository?: string, blobs?: Record<string, string> }} input
 */
function computeKey(input) {
  const blobs = input.blobs || hashInputs(input.workdir, input.inputs || []);
  const reusePath = path.resolve(input.workdir, input.reuseConfigPath);
  const workflowPath = path.resolve(input.workdir, input.workflowPath);
  const env = input.env || process.env;
  /** @type {Record<string, string>} */
  const declaredEnv = {};
  for (const name of input.envNames || []) {
    declaredEnv[name] = env[name] == null ? "" : String(env[name]);
  }
  const payload = {
    reuse_format_version: REUSE_FORMAT_VERSION,
    job_id: input.jobId,
    command: input.command,
    args: input.args || [],
    inputs: blobs,
    reuse_config_sha256: fs.existsSync(reusePath) ? fileSha256(reusePath) : "",
    workflow_sha256: fs.existsSync(workflowPath) ? fileSha256(workflowPath) : "",
    ci_workflows_sha: input.ciWorkflowsSha || "",
    toolchains: input.toolchains || {},
    os: input.osName || process.platform,
    arch: input.arch || process.arch,
    runner_image: input.runnerImage || env.ImageOS || env.RUNNER_OS || "",
    repository: input.repository || env.GITHUB_REPOSITORY || "",
    env: declaredEnv,
  };
  return { key: sha256Canonical(payload), payload };
}

/**
 * @param {string} jobId
 * @param {{ kind?: string, nondeterministic?: boolean, inputs?: string[], fork?: boolean }} job
 */
function eligibility(jobId, job) {
  const kind = String((job && job.kind) || jobId || "").toLowerCase();
  if (NEVER_ELIGIBLE.has(kind) || NEVER_ELIGIBLE.has(String(jobId || "").toLowerCase())) {
    return { eligible: false, reason: `${jobId} is never eligible for reuse` };
  }
  if (job && job.nondeterministic) {
    return { eligible: false, reason: "job is marked nondeterministic" };
  }
  if (job && job.fork) {
    return { eligible: false, reason: "fork pull requests are not eligible" };
  }
  if (!job || !Array.isArray(job.inputs) || job.inputs.length === 0) {
    return { eligible: false, reason: "job has no declared inputs" };
  }
  return { eligible: true, reason: "eligible for shadow lookup" };
}

/**
 * @param {Record<string, unknown>} record
 * @returns {string}
 */
function recordHash(record) {
  const copy = { ...record };
  delete copy.record_sha256;
  return sha256Canonical(copy);
}

/**
 * @param {string} dir
 * @param {Record<string, unknown>} record
 */
function writeRecord(dir, record) {
  if (record.result !== "success") {
    throw new Error("only successful results are recorded");
  }
  const body = { ...record, record_sha256: "" };
  body.record_sha256 = recordHash(body);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${record.key}.json`), `${JSON.stringify(body, null, 2)}\n`);
  return body;
}

/**
 * @param {string} dir
 * @param {string} key
 * @param {NodeJS.ProcessEnv} [env]
 */
function readRecord(dir, key, env) {
  const file = path.join(dir, `${key}.json`);
  if (!fs.existsSync(file)) {
    return null;
  }
  try {
    const record = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!record || record.record_sha256 !== recordHash(record)) {
      return null;
    }
    if (record.key !== key || record.result !== "success") {
      return null;
    }
    const expected = String((env || process.env).GITHUB_REPOSITORY || "");
    const stored = String(record.repository || "");
    if (!expected || !stored || stored !== expected) {
      return null;
    }
    return record;
  } catch {
    return null;
  }
}

/**
 * @param {{ eligible: boolean, reason: string, record: { run_id?: string } | null, configChanged: boolean }} input
 */
function shadowDecision(input) {
  if (!input.eligible) {
    return { prediction: "would-run", reason: input.reason, skip: false };
  }
  if (input.configChanged) {
    return { prediction: "would-run", reason: "reuse config or declared inputs changed", skip: false };
  }
  if (input.record && input.record.run_id) {
    return {
      prediction: "would-reuse",
      reason: `would reuse from run ${input.record.run_id}`,
      skip: false,
      reused_from_run: String(input.record.run_id),
    };
  }
  return { prediction: "would-run", reason: "no matching record", skip: false };
}

/**
 * @param {string} workdir
 * @param {string} baseSha
 * @param {string[]} paths
 */
function configChanged(workdir, baseSha, paths) {
  if (!baseSha) {
    return true;
  }
  const present = spawnSync("git", ["cat-file", "-e", `${baseSha}^{commit}`], { cwd: workdir });
  if (present.status !== 0) {
    return true;
  }
  if (!paths.length) {
    return false;
  }
  const result = spawnSync("git", ["diff", "--name-only", "--relative", "-z", "--no-renames", baseSha, "--"], {
    cwd: workdir,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
  if (result.status !== 0) {
    return true;
  }
  const changed = new Set(result.stdout.split("\0").filter(Boolean));
  return paths.some((rel) => changed.has(rel.replace(/\\/g, "/").replace(/^\.\//, "")));
}

/**
 * @returns {Record<string, string>}
 */
function detectToolchains() {
  /** @type {Record<string, string>} */
  const out = {};
  /**
   * @param {string} command
   * @param {string[]} args
   */
  const capture = (command, args) => {
    const result = spawnSync(command, args, { encoding: "utf8", timeout: 30000 });
    if (result.status === 0) {
      out[command] = String(result.stdout || result.stderr || "").trim();
    } else if (!result.error || /** @type {NodeJS.ErrnoException} */ (result.error).code !== "ENOENT") {
      out[command] = "probe-failed";
    }
  };
  capture("dotnet", ["--version"]);
  capture("rustc", ["-V"]);
  capture("cargo", ["-V"]);
  capture("python3", ["--version"]);
  capture("node", ["--version"]);
  capture("uv", ["--version"]);
  return out;
}

module.exports = {
  REUSE_FORMAT_VERSION,
  canonicalize,
  sha256Canonical,
  computeKey,
  eligibility,
  writeRecord,
  readRecord,
  shadowDecision,
  configChanged,
  detectToolchains,
  recordHash,
  fileSha256,
};


/***/ },

/***/ 219
(module, __unused_webpack_exports, __nccwpck_require__) {



const crypto = __nccwpck_require__(598);
const fs = __nccwpck_require__(24);
const path = __nccwpck_require__(760);
const { spawnSync } = __nccwpck_require__(421);
const { matchesAny } = __nccwpck_require__(300);
const { sha256Canonical, fileSha256 } = __nccwpck_require__(220);
const {
  CARGO_FULL_SUITE_PATHS,
  buildCargoMap,
  detectCargoEnvironment,
  selectCargoTests,
  verifyCargoMap,
} = __nccwpck_require__(389);

const MAP_FORMAT_VERSION = 1;
const DOCS_ONLY_PATHS = ["**/*.md", "docs/**", "LICENSE", "LICENSE.*", ".gitignore"];
const DEFAULT_FULL_SUITE_PATHS = [
  "pyproject.toml",
  "setup.py",
  "setup.cfg",
  "pytest.ini",
  "tox.ini",
  "uv.lock",
  "poetry.lock",
  "Pipfile",
  "Pipfile.lock",
  "requirements.txt",
  "requirements*.txt",
  "**/conftest.py",
  ".github/**",
  ".ci/**",
  "**/*.lock",
  "Makefile",
  "**/Makefile",
];

/**
 * @param {string} filePath
 * @returns {string}
 */
function sha256File(filePath) {
  return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

/**
 * @param {string} workdir
 * @param {string} rel
 * @returns {string}
 */
function posixRel(workdir, rel) {
  return path.relative(workdir, path.resolve(workdir, rel)).replace(/\\/g, "/");
}

/**
 * @param {string} dir
 * @param {(rel: string) => boolean} [keep]
 * @returns {string[]}
 */
function listRelFiles(dir, keep) {
  /** @type {string[]} */
  const out = [];
  /**
   * @param {string} current
   */
  const walk = (current) => {
    if (!fs.existsSync(current)) {
      return;
    }
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      if (entry.name === ".git" || entry.name === ".ci-workflows" || entry.name === "node_modules") {
        continue;
      }
      const full = path.join(current, entry.name);
      const rel = path.relative(dir, full).replace(/\\/g, "/");
      if (entry.isDirectory()) {
        walk(full);
      } else if (!keep || keep(rel)) {
        out.push(rel);
      }
    }
  };
  walk(dir);
  return out.sort();
}

/**
 * @param {unknown} raw
 */
function parseConfig(raw) {
  const src = raw && typeof raw === "object" ? /** @type {Record<string, unknown>} */ (raw) : {};
  const language = String(src.language || "pytest");
  const sourceRoots = Array.isArray(src.source_roots) ? src.source_roots.map(String) : ["."];
  const testRoots = Array.isArray(src.test_roots) ? src.test_roots.map(String) : ["tests"];
  const extraFull = Array.isArray(src.full_suite_paths) ? src.full_suite_paths.map(String) : [];
  const defaults = language === "cargo" ? CARGO_FULL_SUITE_PATHS : DEFAULT_FULL_SUITE_PATHS;
  return {
    version: Number(src.version || 1),
    language,
    source_roots: sourceRoots,
    test_roots: testRoots,
    full_suite_paths: [...defaults, ...extraFull],
    extra_full_suite_paths: extraFull,
    map_path: String(src.map_path || ".ci/test-select-map.json"),
    plugin: src.plugin ? String(src.plugin) : "",
  };
}

/**
 * @param {string} workdir
 * @param {string} configPath
 */
function loadConfig(workdir, configPath) {
  const full = path.resolve(workdir, configPath || ".ci/test-select.json");
  if (!fs.existsSync(full)) {
    return parseConfig({});
  }
  return parseConfig(JSON.parse(fs.readFileSync(full, "utf8")));
}

/**
 * @param {string} [language]
 * @returns {{ os: string, arch: string, python?: string, pytest?: string, rustc?: string, cargo?: string }}
 */
function detectEnvironment(language) {
  if (language === "cargo") {
    return detectCargoEnvironment();
  }
  const python = spawnSync("python3", ["--version"], { encoding: "utf8" });
  const pytest = spawnSync("python3", ["-m", "pytest", "--version"], { encoding: "utf8" });
  return {
    os: process.platform,
    arch: process.arch,
    python: String(python.stdout || python.stderr || "").trim(),
    pytest: pytest.status === 0 ? String(pytest.stdout || pytest.stderr || "").trim() : "",
  };
}

/**
 * @param {string} workdir
 * @param {string[]} files
 * @returns {Record<string, { ok: boolean, imports: string[], error?: string }>}
 */
function scanImports(workdir, files) {
  if (!files.length) {
    return {};
  }
  const scriptCandidates = [
    __nccwpck_require__.ab + "pytest_imports.py",
    __nccwpck_require__.ab + "pytest_imports1.py",
  ];
  const script = scriptCandidates.find((candidate) => fs.existsSync(candidate)) || scriptCandidates[0];
  const result = spawnSync("python3", [script, ...files.map((rel) => path.resolve(workdir, rel))], {
    encoding: "utf8",
    cwd: workdir,
    maxBuffer: 20 * 1024 * 1024,
  });
  if (result.status !== 0) {
    throw new Error(`import scan failed: ${result.stderr || result.stdout || "python3 error"}`);
  }
  const parsed = JSON.parse(result.stdout || "{}");
  /** @type {Record<string, { ok: boolean, imports: string[], error?: string }>} */
  const out = {};
  for (const rel of files) {
    const abs = path.resolve(workdir, rel);
    const row = parsed[abs] || parsed[rel];
    if (!row || row.ok !== true) {
      out[rel] = { ok: false, imports: [], error: row && row.error ? String(row.error) : "unreadable" };
    } else {
      out[rel] = { ok: true, imports: Array.isArray(row.imports) ? row.imports.map(String) : [] };
    }
  }
  return out;
}

/**
 * @param {string} rel
 * @param {string[]} roots
 */
function underRoots(rel, roots) {
  return roots.some((root) => {
    const prefix = root === "." ? "" : `${root.replace(/\\/g, "/").replace(/\/$/, "")}/`;
    return prefix === "" || rel === root.replace(/\\/g, "/") || rel.startsWith(prefix);
  });
}

/**
 * @param {string} rel
 */
function moduleAliases(rel) {
  const noExt = rel.replace(/\.py$/, "");
  const parts = noExt.split("/").filter((part) => part && part !== ".");
  /** @type {string[]} */
  const aliases = [];
  if (!parts.length) {
    return aliases;
  }
  if (parts[parts.length - 1] === "__init__") {
    parts.pop();
  }
  for (let i = 0; i < parts.length; i += 1) {
    aliases.push(parts.slice(i).join("."));
  }
  aliases.push(parts[parts.length - 1]);
  return [...new Set(aliases.filter(Boolean))];
}

/**
 * @param {string} workdir
 * @param {ReturnType<typeof parseConfig>} config
 */
function collectPythonFiles(workdir, config) {
  const files = listRelFiles(workdir, (rel) => rel.endsWith(".py"));
  const sources = files.filter(
    (rel) => underRoots(rel, config.source_roots) && !underRoots(rel, config.test_roots) && path.basename(rel) !== "conftest.py",
  );
  const tests = files.filter(
    (rel) =>
      underRoots(rel, config.test_roots) &&
      (path.basename(rel).startsWith("test_") || path.basename(rel).endsWith("_test.py")),
  );
  return { sources, tests, allPy: files };
}

/**
 * @param {Record<string, string[]>} fileImports
 * @param {string[]} sourceFiles
 */
function buildAliasIndex(fileImports, sourceFiles) {
  /** @type {Record<string, string[]>} */
  const index = {};
  for (const rel of sourceFiles) {
    for (const alias of moduleAliases(rel)) {
      index[alias] = index[alias] || [];
      if (!index[alias].includes(rel)) {
        index[alias].push(rel);
      }
    }
  }
  return index;
}

/**
 * @param {string} workdir
 * @param {ReturnType<typeof parseConfig>} config
 * @param {{ sourceRun?: string, commit?: string }} [meta]
 * @returns {Record<string, unknown>}
 */
function buildMap(workdir, config, meta) {
  if (config.language === "cargo") {
    return buildCargoMap(workdir, meta);
  }
  if (config.language !== "pytest" && !config.plugin) {
    throw new Error(`no selector for language ${config.language}`);
  }
  const { sources, tests } = collectPythonFiles(workdir, config);
  const scanned = scanImports(workdir, [...sources, ...tests]);
  for (const rel of [...sources, ...tests]) {
    if (!scanned[rel] || !scanned[rel].ok) {
      throw new Error(`cannot parse ${rel}: ${(scanned[rel] && scanned[rel].error) || "unknown"}`);
    }
  }
  /** @type {Record<string, { sha256: string, imports: string[] }>} */
  const sourceMap = {};
  for (const rel of sources) {
    sourceMap[rel] = { sha256: sha256File(path.join(workdir, rel)), imports: scanned[rel].imports };
  }
  /** @type {Record<string, { sha256: string, imports: string[] }>} */
  const testMap = {};
  for (const rel of tests) {
    testMap[rel] = { sha256: sha256File(path.join(workdir, rel)), imports: scanned[rel].imports };
  }
  const env = detectEnvironment(config.language);
  const body = {
    format_version: MAP_FORMAT_VERSION,
    language: config.language,
    environment: env,
    generated_commit: (meta && meta.commit) || "",
    source_run: (meta && meta.sourceRun) || "",
    sources: sourceMap,
    tests: testMap,
  };
  return { ...body, map_sha256: sha256Canonical(body) };
}

/**
 * @param {unknown} raw
 */
function verifyMap(raw) {
  if (!raw || typeof raw !== "object") {
    return { ok: false, reason: "selection map is missing or unreadable" };
  }
  const map = /** @type {Record<string, unknown>} */ (raw);
  if (String(map.language || "") === "cargo") {
    return verifyCargoMap(raw);
  }
  if (Number(map.format_version) !== MAP_FORMAT_VERSION) {
    return { ok: false, reason: "selection map format is unknown" };
  }
  const copy = { ...map };
  const claimed = String(copy.map_sha256 || "");
  delete copy.map_sha256;
  if (!claimed || claimed !== sha256Canonical(copy)) {
    return { ok: false, reason: "selection map hash does not match" };
  }
  return { ok: true, reason: "map hash matches", map };
}

/**
 * @param {Record<string, unknown>} map
 * @param {{ os: string, arch: string, python: string, pytest: string }} env
 */
function environmentMatches(map, env) {
  const recorded = map.environment && typeof map.environment === "object" ? /** @type {Record<string, string>} */ (map.environment) : {};
  if (recorded.os !== env.os || recorded.arch !== env.arch) {
    return false;
  }
  if (recorded.python && env.python && recorded.python !== env.python) {
    return false;
  }
  if (recorded.pytest && env.pytest && recorded.pytest !== env.pytest) {
    return false;
  }
  if (!recorded.pytest && env.pytest) {
    return false;
  }
  return true;
}

/**
 * @param {string} workdir
 * @param {string} baseSha
 * @returns {{ ok: boolean, files: string[], reason: string }}
 */
function changedFiles(workdir, baseSha) {
  if (!baseSha) {
    return { ok: false, files: [], reason: "base commit is missing" };
  }
  const present = spawnSync("git", ["cat-file", "-e", `${baseSha}^{commit}`], { cwd: workdir });
  if (present.status !== 0) {
    return { ok: false, files: [], reason: "base commit is not available" };
  }
  const diff = spawnSync("git", ["diff", "--name-only", `${baseSha}...HEAD`], { cwd: workdir, encoding: "utf8" });
  if (diff.status !== 0) {
    const fallback = spawnSync("git", ["diff", "--name-only", baseSha], { cwd: workdir, encoding: "utf8" });
    if (fallback.status !== 0) {
      return { ok: false, files: [], reason: "changed file list is unavailable" };
    }
    return {
      ok: true,
      files: String(fallback.stdout || "")
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean),
      reason: "diff against base",
    };
  }
  return {
    ok: true,
    files: String(diff.stdout || "")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean),
    reason: "diff against base",
  };
}

/**
 * @param {Record<string, { imports: string[] }>} sources
 * @param {Record<string, { imports: string[] }>} tests
 * @param {Record<string, { imports: string[] }>} [conftests]
 */
function reverseDeps(sources, tests, conftests) {
  const aliasIndex = buildAliasIndex(
    Object.fromEntries(Object.entries(sources).map(([rel, row]) => [rel, row.imports])),
    Object.keys(sources),
  );
  /** @type {Record<string, Set<string>>} */
  const importedBy = {};
  /**
   * @param {string} from
   * @param {string[]} imports
   */
  const add = (from, imports) => {
    for (const name of imports) {
      const hits = aliasIndex[name] || aliasIndex[name.split(".")[0]] || [];
      for (const target of hits) {
        importedBy[target] = importedBy[target] || new Set();
        importedBy[target].add(from);
      }
    }
  };
  for (const [rel, row] of Object.entries(sources)) {
    add(rel, row.imports || []);
  }
  for (const [rel, row] of Object.entries(tests)) {
    add(rel, row.imports || []);
  }
  for (const [rel, row] of Object.entries(conftests || {})) {
    add(rel, row.imports || []);
  }
  return importedBy;
}

/**
 * @param {string} workdir
 * @returns {string[]}
 */
function listConftestFiles(workdir) {
  return listRelFiles(workdir, (rel) => path.basename(rel) === "conftest.py");
}

/**
 * @param {string} workdir
 * @returns {boolean}
 */
function hasPytestPluginEntryPoints(workdir) {
  const files = ["pyproject.toml", "setup.cfg", "setup.py", "pytest.ini"];
  for (const rel of files) {
    const full = path.join(workdir, rel);
    if (!fs.existsSync(full)) {
      continue;
    }
    const text = fs.readFileSync(full, "utf8");
    if (/pytest11/.test(text) || /\[project\.entry-points\.pytest11\]/.test(text)) {
      return true;
    }
  }
  return false;
}

/**
 * @param {string} start
 * @param {Record<string, Set<string>>} importedBy
 * @param {Set<string>} conftests
 */
function importedByConftest(start, importedBy, conftests) {
  const queue = [start];
  const seen = new Set();
  while (queue.length) {
    const current = queue.shift();
    if (!current || seen.has(current)) {
      continue;
    }
    seen.add(current);
    if (current !== start && conftests.has(current)) {
      return true;
    }
    for (const next of importedBy[current] || []) {
      queue.push(next);
    }
  }
  return false;
}

/**
 * @param {string} start
 * @param {Record<string, Set<string>>} importedBy
 * @param {Set<string>} tests
 */
function affectedTests(start, importedBy, tests) {
  /** @type {Set<string>} */
  const found = new Set();
  const queue = [start];
  const seen = new Set();
  while (queue.length) {
    const current = queue.shift();
    if (!current || seen.has(current)) {
      continue;
    }
    seen.add(current);
    if (tests.has(current)) {
      found.add(current);
    }
    for (const next of importedBy[current] || []) {
      queue.push(next);
    }
  }
  return found;
}

/**
 * @param {{ workdir: string, config: ReturnType<typeof parseConfig>, map: Record<string, unknown> | null, eventName: string, ref: string, integrationBranch: string, baseSha: string, forceFull?: boolean }} input
 */
function selectTests(input) {
  /**
   * @param {string} reason
   */
  const full = (reason) => ({
    mode: "full",
    reason,
    selected: /** @type {string[]} */ ([]),
    args: "",
    fail_closed: true,
  });

  if (input.forceFull) {
    return { mode: "full", reason: "full suite requested", selected: [], args: "", fail_closed: false };
  }
  const eventName = String(input.eventName || "");
  const ref = String(input.ref || "");
  const branch = String(input.integrationBranch || "main");
  if (eventName === "schedule" || eventName === "workflow_dispatch") {
    return { mode: "full", reason: "nightly or manual run uses the full suite", selected: [], args: "", fail_closed: false };
  }
  if (eventName === "push" && (ref === `refs/heads/${branch}` || ref.endsWith(`/${branch}`))) {
    return { mode: "full", reason: `push to ${branch} uses the full suite`, selected: [], args: "", fail_closed: false };
  }
  if (eventName === "merge_group") {
    return { mode: "full", reason: "merge queue uses the full suite", selected: [], args: "", fail_closed: false };
  }
  if (eventName !== "pull_request") {
    return full(`event ${eventName || "(unknown)"} is not a pull request`);
  }

  if (input.config.language !== "pytest" && input.config.language !== "cargo" && !input.config.plugin) {
    return full(`no selector for language ${input.config.language}`);
  }
  if (input.config.plugin) {
    return full("custom selector plugins are not trusted in this release");
  }

  if (input.config.language === "cargo") {
    return selectCargoTests({
      workdir: input.workdir,
      extraFull: input.config.extra_full_suite_paths || [],
      map: input.map,
      mapPath: input.config.map_path,
      eventName: input.eventName,
      ref: input.ref,
      integrationBranch: input.integrationBranch,
      baseSha: input.baseSha,
      changedFiles,
    });
  }

  if (hasPytestPluginEntryPoints(input.workdir)) {
    return full("pytest plugin entry points cannot be mapped");
  }

  const verified = verifyMap(input.map);
  if (!verified.ok || !verified.map) {
    return full(verified.reason);
  }
  const map = verified.map;
  const env = /** @type {{ os: string, arch: string, python: string, pytest: string }} */ (
    detectEnvironment(input.config.language)
  );
  if (!environmentMatches(map, env)) {
    return full("selection map was built in another environment");
  }

  const diff = changedFiles(input.workdir, input.baseSha);
  if (!diff.ok) {
    return full(diff.reason);
  }
  if (!diff.files.length) {
    return full("changed file list is empty");
  }

  const sources = /** @type {Record<string, { sha256: string, imports: string[] }>} */ (map.sources || {});
  const tests = /** @type {Record<string, { sha256: string, imports: string[] }>} */ (map.tests || {});
  const known = new Set([...Object.keys(sources), ...Object.keys(tests)]);
  const mapPath = String(input.config.map_path || "").replace(/\\/g, "/");
  const changed = diff.files.map((rel) => rel.replace(/\\/g, "/")).filter((posix) => posix !== mapPath);
  const docsOnly = changed.length > 0 && changed.every((posix) => matchesAny(posix, DOCS_ONLY_PATHS));

  for (const posix of changed) {
    if (matchesAny(posix, input.config.full_suite_paths) || path.basename(posix) === "conftest.py") {
      return full(`${posix} requires the full suite`);
    }
    if (docsOnly && matchesAny(posix, DOCS_ONLY_PATHS)) {
      continue;
    }
    const fullPath = path.join(input.workdir, posix);
    if (!fs.existsSync(fullPath)) {
      return full(`${posix} was removed`);
    }
    if (!known.has(posix)) {
      return full(`${posix} is new or unmapped`);
    }
    const recorded = sources[posix] || tests[posix];
    if (!recorded || !recorded.sha256) {
      return full(`${posix} is missing from the selection map`);
    }
  }

  for (const rel of known) {
    const fullPath = path.join(input.workdir, rel);
    if (!fs.existsSync(fullPath)) {
      return full(`${rel} from the map is missing on disk`);
    }
    const current = sha256File(fullPath);
    const recorded = sources[rel] || tests[rel];
    if (recorded.sha256 !== current && !diff.files.includes(rel)) {
      return full(`selection map is stale for ${rel}`);
    }
  }

  let currentMap;
  try {
    currentMap = buildMap(input.workdir, input.config, {});
  } catch (err) {
    return full(`current tree cannot be mapped: ${err instanceof Error ? err.message : String(err)}`);
  }
  const pytestMap = /** @type {{ sources: Record<string, { imports: string[] }>, tests: Record<string, { imports: string[] }> }} */ (
    currentMap
  );
  const conftestFiles = listConftestFiles(input.workdir);
  const scannedConftest = scanImports(input.workdir, conftestFiles);
  /** @type {Record<string, { imports: string[] }>} */
  const conftests = {};
  for (const rel of conftestFiles) {
    if (!scannedConftest[rel] || !scannedConftest[rel].ok) {
      return full(`cannot parse ${rel}`);
    }
    conftests[rel] = { imports: scannedConftest[rel].imports };
  }
  const importedBy = reverseDeps(pytestMap.sources, pytestMap.tests, conftests);
  const testSet = new Set(Object.keys(pytestMap.tests));
  const conftestSet = new Set(conftestFiles);
  /** @type {Set<string>} */
  const selected = new Set();
  for (const posix of changed) {
    if (docsOnly && matchesAny(posix, DOCS_ONLY_PATHS)) {
      continue;
    }
    if (importedByConftest(posix, importedBy, conftestSet)) {
      return full(`${posix} is imported by conftest.py`);
    }
    if (testSet.has(posix)) {
      selected.add(posix);
      continue;
    }
    for (const testFile of affectedTests(posix, importedBy, testSet)) {
      selected.add(testFile);
    }
  }

  const list = [...selected].sort();
  if (!list.length) {
    return full("selector mapped no tests");
  }
  if (list.length === testSet.size) {
    return { mode: "full", reason: "selection covers the full suite", selected: list, args: "", fail_closed: false };
  }
  return {
    mode: "subset",
    reason: `selected ${list.length} of ${testSet.size} test files`,
    selected: list,
    args: list.join(" "),
    fail_closed: false,
  };
}

/**
 * @param {string} mapPath
 * @param {Record<string, unknown>} map
 */
function writeMap(mapPath, map) {
  fs.mkdirSync(path.dirname(path.resolve(mapPath)), { recursive: true });
  fs.writeFileSync(mapPath, `${JSON.stringify(map, null, 2)}\n`);
}

/**
 * @param {string} mapPath
 */
function readMap(mapPath) {
  if (!mapPath || !fs.existsSync(mapPath)) {
    return null;
  }
  try {
    return JSON.parse(fs.readFileSync(mapPath, "utf8"));
  } catch {
    return null;
  }
}

module.exports = {
  MAP_FORMAT_VERSION,
  DOCS_ONLY_PATHS,
  DEFAULT_FULL_SUITE_PATHS,
  parseConfig,
  loadConfig,
  detectEnvironment,
  buildMap,
  verifyMap,
  selectTests,
  writeMap,
  readMap,
  changedFiles,
  listRelFiles,
  posixRel,
  fileSha256,
};


/***/ },

/***/ 955
(module, __unused_webpack_exports, __nccwpck_require__) {



// Content digests over tracked files. New files enter the digest by default.

const crypto = __nccwpck_require__(598);
const fs = __nccwpck_require__(24);
const path = __nccwpck_require__(760);
const { spawnSync } = __nccwpck_require__(421);
const { InputError } = __nccwpck_require__(357);

const MAX_BUFFER = 256 * 1024 * 1024;

/**
 * @param {string} workdir
 * @param {string[]} args
 * @param {string} [input]
 * @returns {string}
 */
function git(workdir, args, input) {
  const result = spawnSync("git", args, { cwd: workdir, encoding: "utf8", input, maxBuffer: MAX_BUFFER });
  if (result.status !== 0) {
    throw new Error(`git ${args[0]} failed: ${String(result.stderr || result.error || "").trim()}`);
  }
  return result.stdout;
}

/** @param {unknown} value */
function posix(value) {
  return String(value).replace(/\\/g, "/").replace(/^\.\//, "");
}

/** @param {string} pattern */
function isGlob(pattern) {
  return /[*?[{]/.test(pattern);
}

/**
 * Strict glob: `**` spans directories, `*` and `?` stay inside one segment.
 * @param {string} pattern
 * @returns {RegExp}
 */
function strictGlob(pattern) {
  const text = posix(pattern);
  if (/[[\]{}]/.test(text)) {
    throw new InputError(`glob ${JSON.stringify(pattern)} is not supported; use *, **, and ? only`);
  }
  let out = "^";
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === "*" && text[i + 1] === "*") {
      i += 1;
      if (text[i + 1] === "/") {
        i += 1;
        out += "(?:.*/)?";
      } else {
        out += ".*";
      }
    } else if (ch === "*") {
      out += "[^/]*";
    } else if (ch === "?") {
      out += "[^/]";
    } else {
      out += ch.replace(/[.+^$()|\\]/g, "\\$&");
    }
  }
  return new RegExp(`${out}$`, "s");
}

/**
 * @typedef {{ mode: string, id: string }} TreeEntry
 */

/**
 * Tracked files under workdir, relative to it.
 * @param {string} workdir
 * @returns {Map<string, TreeEntry>}
 */
function listTracked(workdir) {
  /** @type {Map<string, TreeEntry>} */
  const files = new Map();
  for (const line of git(workdir, ["ls-files", "-s", "-z"]).split("\0")) {
    if (!line) {
      continue;
    }
    const tab = line.indexOf("\t");
    const [mode, id, stage] = line.slice(0, tab).split(" ");
    if (stage !== "0") {
      throw new Error(`unmerged path in index: ${line.slice(tab + 1)}`);
    }
    files.set(line.slice(tab + 1), { mode, id });
  }
  return files;
}

/**
 * Hash many files with one `git hash-object --stdin-paths`.
 * @param {string} workdir
 * @param {string[]} paths
 * @param {Map<string, TreeEntry>} [tracked]
 * @returns {Record<string, string>}
 */
function hashFiles(workdir, paths, tracked) {
  /** @type {Record<string, string>} */
  const out = {};
  /** @type {string[]} */
  const batch = [];
  for (const rel of paths) {
    const entry = tracked && tracked.get(rel);
    if (entry && entry.mode === "160000") {
      out[rel] = `gitlink:${entry.id}`;
      continue;
    }
    const full = path.resolve(workdir, rel);
    let stat;
    try {
      stat = fs.lstatSync(full);
    } catch {
      if (entry) {
        out[rel] = "deleted";
        continue;
      }
      throw new Error(`declared input is missing: ${rel}`);
    }
    if (stat.isSymbolicLink()) {
      out[rel] = `link:${fs.readlinkSync(full)}`;
    } else if (!stat.isFile()) {
      throw new Error(`declared input is not a file: ${rel}`);
    } else if (/[\r\n]/.test(rel) || rel.startsWith('"')) {
      out[rel] = git(workdir, ["hash-object", "--", rel]).trim();
    } else {
      batch.push(rel);
    }
  }
  if (batch.length) {
    // --stdin-paths resolves from the repository root.
    const prefix = git(workdir, ["rev-parse", "--show-prefix"]).trim();
    const input = batch.map((rel) => `${prefix}${rel}\n`).join("");
    const ids = git(workdir, ["hash-object", "--stdin-paths"], input).trim().split(/\r?\n/);
    if (ids.length !== batch.length) {
      throw new Error(`git hash-object returned ${ids.length} ids for ${batch.length} files`);
    }
    batch.forEach((rel, i) => {
      out[rel] = ids[i];
    });
  }
  if (tracked) {
    for (const rel of Object.keys(out)) {
      const entry = tracked.get(rel);
      if (entry && entry.mode === "100755") {
        out[rel] = `x:${out[rel]}`;
      }
    }
  }
  return out;
}

/**
 * Expand declared files, directories, and globs. A pattern that matches
 * nothing is an error.
 * @param {string} workdir
 * @param {unknown[]} inputs
 * @param {Map<string, TreeEntry>} tracked
 * @returns {string[]}
 */
function expandInputs(workdir, inputs, tracked) {
  /** @type {Set<string>} */
  const out = new Set();
  const all = [...tracked.keys()];
  for (const raw of inputs || []) {
    if (typeof raw !== "string" || !raw.trim()) {
      throw new InputError(`declared input must be a non-empty string; got ${JSON.stringify(raw)}`);
    }
    const rel = posix(raw);
    if (tracked.has(rel)) {
      out.add(rel);
      continue;
    }
    let matched = null;
    if (isGlob(rel)) {
      const re = strictGlob(rel);
      matched = all.filter((file) => re.test(file));
    } else {
      const full = path.resolve(workdir, rel);
      if (fs.existsSync(full) && fs.statSync(full).isDirectory()) {
        const prefix = rel === "." || rel === "./" ? "" : `${rel.replace(/\/+$/, "")}/`;
        matched = all.filter((file) => file.startsWith(prefix));
      }
    }
    if (matched === null) {
      out.add(rel);
    } else if (!matched.length) {
      throw new Error(`declared input matches no tracked files: ${rel}`);
    } else {
      matched.forEach((file) => out.add(file));
    }
  }
  return [...out].sort();
}

/**
 * Files covered by a digest: every tracked file except excluded ones, plus
 * every declared input. Declared inputs and `keep` files are never excluded.
 * @param {string} workdir
 * @param {{ inputs?: unknown[], exclude?: unknown, keep?: string[] }} spec
 * @returns {{ files: string[], tracked: Map<string, TreeEntry> }}
 */
function selectFiles(workdir, spec) {
  const exclude = spec.exclude == null ? [] : spec.exclude;
  if (!Array.isArray(exclude) || exclude.some((item) => typeof item !== "string" || !item)) {
    throw new InputError("exclude must be an array of glob strings");
  }
  const tracked = listTracked(workdir);
  const excluded = exclude.map((item) => strictGlob(item));
  const files = new Set(expandInputs(workdir, spec.inputs || [], tracked));
  for (const rel of spec.keep || []) {
    files.add(rel);
  }
  for (const rel of tracked.keys()) {
    if (rel.startsWith(".github/") || !excluded.some((re) => re.test(rel))) {
      files.add(rel);
    }
  }
  return { files: [...files].sort(), tracked };
}

/**
 * @param {Record<string, string>} blobs
 * @returns {string}
 */
function digestBlobs(blobs) {
  const hash = crypto.createHash("sha256");
  for (const rel of Object.keys(blobs).sort()) {
    hash.update(JSON.stringify([rel, blobs[rel]]));
    hash.update("\n");
  }
  return hash.digest("hex");
}

/**
 * @param {string} workdir
 * @param {{ inputs?: unknown[], exclude?: unknown, keep?: string[] }} spec
 */
function treeDigest(workdir, spec) {
  const { files, tracked } = selectFiles(workdir, spec);
  if (!files.length) {
    throw new Error("no tracked files to hash");
  }
  const blobs = hashFiles(workdir, files, tracked);
  return { digest: digestBlobs(blobs), blobs, count: files.length };
}

module.exports = { isGlob, strictGlob, listTracked, hashFiles, expandInputs, selectFiles, digestBlobs, treeDigest };


/***/ },

/***/ 844
(module, __unused_webpack_exports, __nccwpck_require__) {



const { errorMessage, InputError } = __nccwpck_require__(357);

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
      throw new InputError(`${name} is required and must be true or false`);
    }
    return Boolean(opts.defaultValue);
  }
  if (TRUE_ALIASES.includes(text)) {
    return true;
  }
  if (FALSE_ALIASES.includes(text)) {
    return false;
  }
  throw new InputError(
    `${name} must be true or false (aliases 1/yes/on and 0/no/off); got ${JSON.stringify(original)}`,
  );
}

/**
 * @param {unknown} raw
 * @param {string} name
 * @param {string[]} allowed
 * @param {string} fallback
 * @returns {string}
 */
function parseEnum(raw, name, allowed, fallback) {
  const text = textOf(raw).trim();
  if (!text) {
    return fallback;
  }
  if (!allowed.includes(text)) {
    throw new InputError(`${name} must be ${allowed.join(", ")}; got ${JSON.stringify(raw)}`);
  }
  return text;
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
    throw new InputError(`${label} must be bash or pwsh; got ${JSON.stringify(textOf(raw))}`);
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
      throw new InputError(`${label} contains an empty name`);
    }
    if (!KNOWN_TOOLCHAINS.includes(item)) {
      throw new InputError(
        `${label} contains unknown name ${JSON.stringify(item)}; allowed: ${KNOWN_TOOLCHAINS.join(",")}`,
      );
    }
    if (seen.has(item)) {
      throw new InputError(`${label} repeats ${JSON.stringify(item)}`);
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
    throw new InputError(`${label} must be a JSON array of runner labels: ${errorMessage(err)}`);
  }
  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new InputError(`${label} must be a non-empty JSON array of runner labels`);
  }
  for (const item of parsed) {
    if (typeof item !== "string" || !item.trim()) {
      throw new InputError(`${label} must be a non-empty JSON array of non-empty strings`);
    }
  }
  return parsed.map((item) => String(item).trim());
}

/**
 * @param {{ light?: boolean, lightRunsOn?: unknown, runsOn?: unknown, isPrivate?: boolean }} input
 * @returns {string}
 */
function resolveJobRunsOn(input) {
  const lightRunsOn = textOf(input.lightRunsOn).trim();
  const runsOn = textOf(input.runsOn).trim();
  if (input.light && lightRunsOn) {
    parseRunsOn(lightRunsOn, "light-runs-on");
    return lightRunsOn;
  }
  if (runsOn) {
    parseRunsOn(runsOn, "runs-on");
    return runsOn;
  }
  return input.isPrivate ? '["self-hosted"]' : '["ubuntu-latest"]';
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
  throw new InputError(`${name} must be true or false; got ${JSON.stringify(original)}`);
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
      throw new InputError(`${name} is required and must be an integer >= 0`);
    }
    return defaultValue;
  }
  if (!/^[0-9]+$/.test(original)) {
    throw new InputError(`${name} must be an integer >= 0; got ${JSON.stringify(textOf(raw))}`);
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
    throw new InputError(`${name} must be an integer >= 1; got ${JSON.stringify(textOf(raw))}`);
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
  if (Object.prototype.hasOwnProperty.call(src, "zero-work-guard") || Object.prototype.hasOwnProperty.call(src, "zeroWorkGuard")) {
    const raw = src["zero-work-guard"] != null ? src["zero-work-guard"] : src.zeroWorkGuard;
    checked.zeroWorkGuard = parseZeroWorkGuard(raw);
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
    throw new InputError(`static-check must be off, enforce, or report; got ${JSON.stringify(raw)}`);
  }
  return text;
}

/**
 * @param {unknown} raw
 * @returns {string}
 */
function parseZeroWorkGuard(raw) {
  const text = textOf(raw).trim() || "off";
  if (text !== "off" && text !== "enforce" && text !== "report") {
    throw new InputError(`zero-work-guard must be off, enforce, or report; got ${JSON.stringify(raw)}`);
  }
  return text;
}

/**
 * @param {unknown} raw
 * @returns {string}
 */
function parseTestSelect(raw) {
  const text = textOf(raw).trim() || "off";
  if (text !== "off" && text !== "enforce" && text !== "report") {
    throw new InputError(`test-select must be off, enforce, or report; got ${JSON.stringify(raw)}`);
  }
  return text;
}

/**
 * @param {unknown} raw
 * @returns {string}
 */
function parseResultReuse(raw) {
  const text = textOf(raw).trim() || "off";
  if (text !== "off" && text !== "enforce" && text !== "report") {
    throw new InputError(`result-reuse must be off, enforce, or report; got ${JSON.stringify(raw)}`);
  }
  return text;
}

/**
 * Empty keeps tool defaults. Any other value must be an integer >= 1.
 * @param {unknown} raw
 * @returns {string}
 */
function parseMaxWorkers(raw) {
  const text = textOf(raw).trim();
  if (!text) {
    return "";
  }
  if (!/^[1-9][0-9]*$/.test(text)) {
    throw new InputError(`max-workers must be empty or an integer >= 1; got ${JSON.stringify(raw)}`);
  }
  return text;
}

/**
 * Workflow `if:` expressions compare raw input values, so a value that only
 * validates after trimming would select no step at all.
 *
 * @param {unknown} raw
 * @param {string} name
 * @param {(raw: unknown) => string} parse
 * @param {{ allowEmpty?: boolean }} [options]
 * @returns {string}
 */
function parseCanonical(raw, name, parse, options) {
  const text = textOf(raw);
  const value = parse(text);
  if (text === value || (text === "" && options && options.allowEmpty)) {
    return value;
  }
  throw new InputError(
    `${name} must be written exactly as ${JSON.stringify(value)} with no surrounding whitespace; got ${JSON.stringify(text)}`,
  );
}

module.exports = {
  parseCanonical,
  TRUE_ALIASES,
  FALSE_ALIASES,
  KNOWN_TOOLCHAINS,
  KNOWN_SHELLS,
  parseBoolean,
  parseEnum,
  parseShell,
  parseToolchains,
  parseRunsOn,
  resolveJobRunsOn,
  parseTrueFalse,
  parseNonNegativeInt,
  parsePositiveInt,
  parseStaticCheck,
  parseZeroWorkGuard,
  parseTestSelect,
  parseResultReuse,
  parseMaxWorkers,
  validateProvided,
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
/******/ 	var __webpack_exports__ = __nccwpck_require__(917);
/******/ 	module.exports = __webpack_exports__;
/******/ 	
/******/ })()
;