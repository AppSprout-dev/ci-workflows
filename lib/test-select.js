"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { matchesAny } = require("./glob");
const { sha256Canonical, fileSha256 } = require("./reuse");
const {
  CARGO_FULL_SUITE_PATHS,
  buildCargoMap,
  detectCargoEnvironment,
  selectCargoTests,
  verifyCargoMap,
} = require("./cargo-select");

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
    path.join(__dirname, "pytest_imports.py"),
    path.join(__dirname, "..", "actions", "test-select", "dist", "pytest_imports.py"),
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
