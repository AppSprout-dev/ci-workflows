"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { matchesAny } = require("./glob");
const { sha256Canonical } = require("./reuse");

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
 * Add edges for files one crate reads from another: include macros,
 * `#[path]`, and relative path literals. Throws when an include target
 * cannot be resolved.
 * @param {string} workdir
 * @param {Record<string, { root: string, dependencies: string[] }>} packages
 * @param {Record<string, { package: string }>} files
 * @returns {Record<string, string[]>}
 */
function reverseWithFileRefs(workdir, packages, files) {
  /** @type {Record<string, { dependencies: string[] }>} */
  const graph = {};
  for (const [name, row] of Object.entries(packages)) {
    graph[name] = { dependencies: [...row.dependencies] };
  }
  /**
   * @param {string} from
   * @param {string} target
   */
  const link = (from, target) => {
    const owners = new Set([packageForPath(target, packages)]);
    for (const [name, row] of Object.entries(packages)) {
      if (target === "." || target === "" || row.root.startsWith(`${target}/`)) {
        owners.add(name);
      }
    }
    for (const owner of owners) {
      if (owner && owner !== from && !graph[from].dependencies.includes(owner)) {
        graph[from].dependencies.push(owner);
      }
    }
  };
  for (const [rel, { package: from }] of Object.entries(files)) {
    if (!rel.endsWith(".rs")) {
      continue;
    }
    const text = fs.readFileSync(path.join(workdir, rel), "utf8");
    const dir = path.posix.dirname(rel);
    const root = packages[from].root;
    for (const match of text.matchAll(/\binclude(?:_str|_bytes)?!\s*[([{]\s*/g)) {
      const start = (match.index || 0) + match[0].length;
      const arg = text.slice(start, start + 1000);
      const literal = /^"([^"\\]+)"\s*,?\s*[)\]}]/.exec(arg);
      const joined = /^concat!\s*\(\s*env!\s*\(\s*"(CARGO_MANIFEST_DIR|OUT_DIR)"\s*\)\s*,\s*"([^"\\]+)"\s*,?\s*\)\s*,?\s*[)\]}]/.exec(arg);
      if (literal) {
        link(from, path.posix.join(dir, literal[1]));
      } else if (joined) {
        if (joined[1] === "CARGO_MANIFEST_DIR") {
          link(from, path.posix.join(root, joined[2]));
        }
      } else {
        throw new Error(`cannot resolve include target in ${rel}`);
      }
    }
    for (const match of text.matchAll(/#\[\s*path\s*=\s*"([^"]+)"/g)) {
      link(from, path.posix.join(dir, match[1]));
    }
    for (const match of text.matchAll(/"([^"\n]*\.\.\/[^"\n]*)"/g)) {
      const ref = match[1].replace(/^\/+/, "");
      const fixed = ref.split(/[{$]/)[0].replace(/\/+$/, "");
      link(from, path.posix.join(dir, fixed).replace(/\/+$/, ""));
      link(from, path.posix.join(root, fixed).replace(/\/+$/, ""));
    }
  }
  return reverseDependents(graph);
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

  let reverse;
  try {
    reverse = reverseWithFileRefs(input.workdir, currentMap.packages, currentMap.files);
  } catch (err) {
    return full(err instanceof Error ? err.message : String(err));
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
    for (const name of affectedPackages(pkg, reverse)) {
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
