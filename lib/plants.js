"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { errorMessage } = require("./errors");
const { stripBom } = require("./junit");

const CATALOG_KEYS = new Set(["format_version", "gate", "plants"]);
const GATE_KEYS = new Set(["command", "shell", "summary_path", "timeout_minutes"]);
const DEFAULT_PLANT_TIMEOUT_MINUTES = 10;
const PLANT_KEYS = new Set(["id", "what", "change", "expect", "targets", "source"]);
const CHANGE_KEYS = {
  replace: new Set(["type", "file", "find", "replace", "expect_matches"]),
  delete: new Set(["type", "path"]),
  rename: new Set(["type", "from", "to"]),
  write: new Set(["type", "file", "contents"]),
  patch: new Set(["type", "file"]),
};
const EXPECT_KEYS = new Set(["gate", "signal"]);
const SIGNAL_KEYS = new Set(["rule", "test_id_contains", "job", "message_contains", "static_check_rule"]);
const PLANT_ID = /^[A-Za-z0-9._-]{1,64}$/;
const MATRIX_JOB_CAP = 256;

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
 * @param {string} filePath
 * @returns {unknown}
 */
function readJson(filePath) {
  return JSON.parse(stripBom(fs.readFileSync(filePath, "utf8")));
}

/**
 * @param {unknown} raw
 * @param {string} [catalogDir]
 */
function parseCatalog(raw, catalogDir) {
  const parsed = typeof raw === "string" ? JSON.parse(stripBom(raw)) : raw;
  assertKnownKeys(parsed, "plant catalog", CATALOG_KEYS);
  const doc = /** @type {{ format_version?: unknown, gate?: unknown, plants?: unknown }} */ (parsed);
  if (doc.format_version !== 1) {
    throw new Error("plant catalog format_version must be 1");
  }
  assertKnownKeys(doc.gate, "plant catalog gate", GATE_KEYS);
  const gate = /** @type {{ command?: unknown, shell?: unknown, summary_path?: unknown, timeout_minutes?: unknown }} */ (
    doc.gate
  );
  const command = String(gate.command || "").trim();
  if (!command) {
    throw new Error("plant catalog gate.command is required");
  }
  const shell = String(gate.shell || "bash").trim() || "bash";
  if (shell !== "bash" && shell !== "pwsh") {
    throw new Error(`plant catalog gate.shell must be bash or pwsh; got ${JSON.stringify(gate.shell)}`);
  }
  let timeoutMinutes = DEFAULT_PLANT_TIMEOUT_MINUTES;
  if (gate.timeout_minutes != null && String(gate.timeout_minutes).trim() !== "") {
    timeoutMinutes = Number(gate.timeout_minutes);
    if (!Number.isFinite(timeoutMinutes) || timeoutMinutes <= 0) {
      throw new Error("plant catalog gate.timeout_minutes must be a positive number");
    }
  }
  if (!Array.isArray(doc.plants) || doc.plants.length === 0) {
    throw new Error("plant catalog plants must be a non-empty array");
  }
  const ids = new Set();
  const plants = doc.plants.map((rawPlant, index) => parsePlant(rawPlant, index, catalogDir, ids));
  return {
    format_version: 1,
    gate: {
      command,
      shell,
      summary_path: String(gate.summary_path || "ci-summary.json"),
      timeout_minutes: timeoutMinutes,
    },
    plants,
  };
}

/**
 * @param {unknown} rawPlant
 * @param {number} index
 * @param {string | undefined} catalogDir
 * @param {Set<string>} ids
 */
function parsePlant(rawPlant, index, catalogDir, ids) {
  assertKnownKeys(rawPlant, `plants[${index}]`, PLANT_KEYS);
  const plant = /** @type {{ id?: unknown, what?: unknown, change?: unknown, expect?: unknown, targets?: unknown, source?: unknown }} */ (
    rawPlant
  );
  const id = String(plant.id || "").trim();
  if (!id) {
    throw new Error(`plants[${index}] is missing id`);
  }
  if (!PLANT_ID.test(id) || id === "." || id === "..") {
    throw new Error(
      `plants[${index}] id must be 1-64 characters from [A-Za-z0-9._-]; got ${JSON.stringify(plant.id)}`,
    );
  }
  if (ids.has(id)) {
    throw new Error(`plants[${index}] repeats id ${JSON.stringify(id)}`);
  }
  ids.add(id);
  const change = parseChange(plant.change, index, catalogDir);
  assertKnownKeys(plant.expect, `plants[${index}].expect`, EXPECT_KEYS);
  const expect = /** @type {{ gate?: unknown, signal?: unknown }} */ (plant.expect);
  const gate = String(expect.gate || "").trim();
  if (gate !== "red" && gate !== "green") {
    throw new Error(`plants[${index}].expect.gate must be red or green`);
  }
  /** @type {Record<string, string>} */
  const signal = {};
  if (expect.signal != null) {
    assertKnownKeys(expect.signal, `plants[${index}].expect.signal`, SIGNAL_KEYS);
    for (const [key, value] of Object.entries(/** @type {Record<string, unknown>} */ (expect.signal))) {
      signal[key] = String(value);
    }
  }
  if (gate === "red" && !Object.keys(signal).length) {
    throw new Error(`plants[${index}] needs an expected signal`);
  }
  return {
    id,
    what: String(plant.what || ""),
    change,
    expect: { gate, signal },
    targets: String(plant.targets || ""),
    source: String(plant.source || ""),
  };
}

/**
 * @param {unknown} raw
 * @param {number} index
 * @param {string | undefined} catalogDir
 */
function parseChange(raw, index, catalogDir) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(`plants[${index}].change must be an object`);
  }
  const type = String(/** @type {{ type?: unknown }} */ (raw).type || "").trim();
  const allowed = CHANGE_KEYS[/** @type {keyof typeof CHANGE_KEYS} */ (type)];
  if (!allowed) {
    throw new Error(`plants[${index}].change.type must be replace, delete, rename, write, or patch`);
  }
  assertKnownKeys(raw, `plants[${index}].change`, allowed);
  const change = /** @type {Record<string, unknown>} */ (raw);
  if (type === "replace") {
    if (!change.file || change.find == null || change.replace == null) {
      throw new Error(`plants[${index}].change replace needs file, find, and replace`);
    }
    if (!Number.isInteger(change.expect_matches) || Number(change.expect_matches) < 1) {
      throw new Error(`plants[${index}].change replace needs expect_matches >= 1`);
    }
  }
  if (type === "delete" && !change.path) {
    throw new Error(`plants[${index}].change delete needs path`);
  }
  if (type === "rename" && (!change.from || !change.to)) {
    throw new Error(`plants[${index}].change rename needs from and to`);
  }
  if (type === "write" && (!change.file || change.contents == null)) {
    throw new Error(`plants[${index}].change write needs file and contents`);
  }
  if (type === "patch") {
    if (!change.file) {
      throw new Error(`plants[${index}].change patch needs file`);
    }
    if (catalogDir && !fs.existsSync(path.join(catalogDir, String(change.file)))) {
      throw new Error(`plants[${index}].change patch file is missing: ${change.file}`);
    }
  }
  return change;
}

/**
 * @param {string} cwd
 * @param {string[]} args
 */
function git(cwd, args) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr || result.stdout}`);
  }
  return result.stdout;
}

/**
 * A GitHub checkout is shallow and tagless by default. The scratch copy drops
 * remotes, so the gate cannot fetch earlier releases later. Restore history
 * and tags on the source while a remote is still present.
 * @param {string} sourceRepo
 */
function ensureHistory(sourceRepo) {
  const shallow = git(sourceRepo, ["rev-parse", "--is-shallow-repository"]).trim() === "true";
  if (!shallow) {
    return;
  }
  const remotes = git(sourceRepo, ["remote"])
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const remote = remotes.includes("origin") ? "origin" : remotes[0];
  if (!remote) {
    throw new Error("scratch copy source is shallow and has no remote to fetch history");
  }
  git(sourceRepo, ["fetch", "--unshallow", "--tags", remote]);
  if (git(sourceRepo, ["rev-parse", "--is-shallow-repository"]).trim() === "true") {
    throw new Error("scratch copy source is still shallow after fetching history");
  }
}

/**
 * @param {string} sourceRepo
 * @param {string} dest
 */
function makeScratchCopy(sourceRepo, dest) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  ensureHistory(sourceRepo);
  git(sourceRepo, ["clone", "--local", "--no-hardlinks", sourceRepo, dest]);
  const remotes = git(dest, ["remote"]).trim();
  for (const remote of remotes.split(/\s+/).filter(Boolean)) {
    git(dest, ["remote", "remove", remote]);
  }
  const left = git(dest, ["remote"]).trim();
  if (left) {
    throw new Error(`scratch copy still has remotes: ${left}`);
  }
  return dest;
}

/**
 * @param {string} root
 * @returns {string}
 */
function treeFingerprint(root) {
  const result = spawnSync("git", ["status", "--porcelain=v1", "-uall"], { cwd: root, encoding: "utf8" });
  const diff = spawnSync("git", ["diff", "--binary"], { cwd: root, encoding: "utf8" });
  return `${result.stdout}\n${diff.stdout}`;
}

/**
 * @param {string} root
 * @param {Record<string, unknown>} change
 * @param {string} catalogDir
 * @returns {{ changed: boolean, detail: string }}
 */
function applyChange(root, change, catalogDir) {
  const type = String(change.type);
  if (type === "replace") {
    const file = path.join(root, String(change.file));
    const before = fs.readFileSync(file, "utf8");
    const find = String(change.find);
    const parts = before.split(find);
    const matches = parts.length - 1;
    if (matches !== Number(change.expect_matches)) {
      throw new Error(
        `replace expected ${change.expect_matches} match(es) of ${JSON.stringify(find)} in ${change.file}, found ${matches}`,
      );
    }
    const after = parts.join(String(change.replace));
    fs.writeFileSync(file, after, "utf8");
    return { changed: after !== before, detail: `replaced ${matches} match(es) in ${change.file}` };
  }
  if (type === "delete") {
    const target = path.join(root, String(change.path));
    if (!fs.existsSync(target)) {
      throw new Error(`delete path is missing: ${change.path}`);
    }
    fs.rmSync(target, { recursive: true, force: true });
    return { changed: !fs.existsSync(target), detail: `deleted ${change.path}` };
  }
  if (type === "rename") {
    const from = path.join(root, String(change.from));
    const to = path.join(root, String(change.to));
    if (!fs.existsSync(from)) {
      throw new Error(`rename source is missing: ${change.from}`);
    }
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.renameSync(from, to);
    return { changed: !fs.existsSync(from) && fs.existsSync(to), detail: `renamed ${change.from} to ${change.to}` };
  }
  if (type === "write") {
    const file = path.join(root, String(change.file));
    const before = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, String(change.contents), "utf8");
    const after = fs.readFileSync(file, "utf8");
    return { changed: before !== after, detail: `wrote ${change.file}` };
  }
  if (type === "patch") {
    const patchFile = path.join(catalogDir, String(change.file));
    const result = spawnSync("git", ["apply", "--whitespace=nowarn", patchFile], { cwd: root, encoding: "utf8" });
    if (result.status !== 0) {
      throw new Error(`patch failed: ${result.stderr || result.stdout}`);
    }
    return { changed: true, detail: `applied ${change.file}` };
  }
  throw new Error(`unknown change type ${type}`);
}

/**
 * @param {string} text
 * @param {Record<string, string>} signal
 * @param {string} summaryPath
 * @param {string} cwd
 */
function signalFound(text, signal, summaryPath, cwd) {
  const haystack = String(text || "");
  /** @type {Record<string, unknown> | null} */
  let summary = null;
  const fullSummary = path.join(cwd, summaryPath);
  if (fs.existsSync(fullSummary)) {
    try {
      summary = JSON.parse(fs.readFileSync(fullSummary, "utf8"));
    } catch {
      summary = null;
    }
  }
  if (signal.rule) {
    const failed = summary && Array.isArray(summary.failed_jobs) ? summary.failed_jobs : [];
    const hit =
      haystack.includes(signal.rule) ||
      failed.some((item) => item && typeof item === "object" && String(/** @type {{ rule?: unknown }} */ (item).rule || "") === signal.rule);
    if (!hit) {
      return false;
    }
  }
  if (signal.test_id_contains) {
    const failed = summary && Array.isArray(summary.failed_jobs) ? summary.failed_jobs : [];
    const hit =
      haystack.includes(signal.test_id_contains) ||
      failed.some(
        (item) =>
          item &&
          typeof item === "object" &&
          String(/** @type {{ test_id?: unknown }} */ (item).test_id || "").includes(signal.test_id_contains),
      );
    if (!hit) {
      return false;
    }
  }
  if (signal.job && !haystack.includes(signal.job)) {
    const failed = summary && Array.isArray(summary.failed_jobs) ? summary.failed_jobs : [];
    const hit = failed.some(
      (item) => item && typeof item === "object" && String(/** @type {{ job?: unknown }} */ (item).job || "") === signal.job,
    );
    if (!hit) {
      return false;
    }
  }
  if (signal.message_contains && !haystack.includes(signal.message_contains)) {
    const failed = summary && Array.isArray(summary.failed_jobs) ? summary.failed_jobs : [];
    const hit = failed.some(
      (item) =>
        item &&
        typeof item === "object" &&
        String(/** @type {{ message?: unknown }} */ (item).message || "").includes(signal.message_contains),
    );
    if (!hit) {
      return false;
    }
  }
  if (signal.static_check_rule && !haystack.includes(signal.static_check_rule)) {
    return false;
  }
  return true;
}

/**
 * @param {string} shell
 * @param {string} command
 * @returns {{ bin: string, args: string[] }}
 */
function gateInvocation(shell, command) {
  if (shell === "pwsh") {
    return { bin: "pwsh", args: ["-NoProfile", "-Command", command] };
  }
  return { bin: "bash", args: ["--noprofile", "--norc", "-eo", "pipefail", "-c", command] };
}

/**
 * @param {string} cwd
 * @param {{ command: string, shell: string, timeout_minutes?: number }} gate
 */
function runGate(cwd, gate) {
  const invocation = gateInvocation(gate.shell, gate.command);
  const timeoutMinutes =
    gate.timeout_minutes && gate.timeout_minutes > 0 ? gate.timeout_minutes : DEFAULT_PLANT_TIMEOUT_MINUTES;
  const timeout = Math.max(1, Math.round(timeoutMinutes * 60 * 1000));
  const result = spawnSync(invocation.bin, invocation.args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    timeout,
    killSignal: "SIGKILL",
  });
  const timedOut = Boolean(result.error && /** @type {NodeJS.ErrnoException} */ (result.error).code === "ETIMEDOUT");
  const output = `${result.stdout || ""}${result.stderr || ""}${
    timedOut ? `\ngate timed out after ${timeout}ms\n` : result.error ? `\n${result.error.message}\n` : ""
  }`;
  return {
    status: timedOut || result.status == null ? 1 : result.status,
    output,
  };
}

/**
 * @param {{
 *   repo: string,
 *   catalogPath: string,
 *   workRoot?: string,
 *   keepCopies?: boolean,
 *   onlyPlant?: string,
 *   shard?: string,
 *   controlOnly?: boolean,
 *   skipControl?: boolean
 * }} input
 */
function runPlantedFailures(input) {
  const catalogPath = path.resolve(input.catalogPath);
  const catalogDir = path.dirname(catalogPath);
  const catalog = parseCatalog(readJson(catalogPath), catalogDir);
  const workRoot = input.workRoot || fs.mkdtempSync(path.join(os.tmpdir(), "planted-"));
  fs.mkdirSync(workRoot, { recursive: true });

  /** @type {{ id: string, expected: string, observed: string, result: string }[]} */
  const plants = [];
  if (!input.skipControl) {
    const controlDir = path.join(workRoot, "control");
    makeScratchCopy(input.repo, controlDir);
    const control = runGate(controlDir, catalog.gate);
    if (!input.keepCopies) {
      fs.rmSync(controlDir, { recursive: true, force: true });
    }

    if (control.status !== 0) {
      return {
        format_version: 1,
        control: "red",
        result: "inconclusive",
        plants,
        output: control.output,
      };
    }
  }

  if (input.controlOnly) {
    return {
      format_version: 1,
      control: "green",
      result: "pass",
      plants,
    };
  }

  let selected = input.onlyPlant
    ? catalog.plants.filter((plant) => plant.id === input.onlyPlant)
    : catalog.plants;
  if (input.shard) {
    const ids = new Set(shardMembers(catalog.plants.map((plant) => plant.id), input.shard));
    selected = catalog.plants.filter((plant) => ids.has(plant.id));
  }
  if (input.onlyPlant && selected.length !== 1) {
    throw new Error(`catalog has no plant ${JSON.stringify(input.onlyPlant)}`);
  }

  let missed = false;
  let errored = false;
  for (const plant of selected) {
    const expected = `${plant.expect.gate}${
      Object.keys(plant.expect.signal).length ? `, ${JSON.stringify(plant.expect.signal)}` : ""
    }`;
    const copy = path.join(workRoot, plant.id);
    try {
      makeScratchCopy(input.repo, copy);
      const before = treeFingerprint(copy);
      const applied = applyChange(copy, plant.change, catalogDir);
      const after = treeFingerprint(copy);
      if (!applied.changed || before === after) {
        plants.push({
          id: plant.id,
          expected,
          observed: "plant changed nothing",
          result: "error",
        });
        errored = true;
        continue;
      }
      const gate = runGate(copy, catalog.gate);
      const red = gate.status !== 0;
      if (plant.expect.gate === "green") {
        const ok = !red;
        plants.push({
          id: plant.id,
          expected,
          observed: red ? `red, exit ${gate.status}` : "green",
          result: ok ? "caught" : "missed",
        });
        if (!ok) {
          missed = true;
        }
        continue;
      }
      if (!red) {
        plants.push({
          id: plant.id,
          expected,
          observed: "green",
          result: "missed",
        });
        missed = true;
        continue;
      }
      const matched = signalFound(gate.output, plant.expect.signal, catalog.gate.summary_path, copy);
      plants.push({
        id: plant.id,
        expected,
        observed: matched ? `red, ${gate.output.split(/\r?\n/).filter(Boolean).slice(-3).join(" | ")}` : `red, unrelated: exit ${gate.status}`,
        result: matched ? "caught" : "error",
      });
      if (!matched) {
        errored = true;
      }
    } catch (err) {
      plants.push({
        id: plant.id,
        expected,
        observed: errorMessage(err),
        result: "error",
      });
      errored = true;
    } finally {
      if (!input.keepCopies) {
        fs.rmSync(copy, { recursive: true, force: true });
      }
    }
  }

  return {
    format_version: 1,
    control: input.skipControl ? "skipped" : "green",
    result: missed ? "fail" : errored ? "error" : "pass",
    plants,
  };
}

/**
 * @param {string} catalogPath
 * @returns {string[]}
 */
function listPlantIds(catalogPath) {
  const resolved = path.resolve(catalogPath);
  const catalog = parseCatalog(readJson(resolved), path.dirname(resolved));
  if (catalog.plants.length > MATRIX_JOB_CAP) {
    throw new Error(`plant catalog has ${catalog.plants.length} plants; the GitHub matrix cap is ${MATRIX_JOB_CAP}`);
  }
  return catalog.plants.map((plant) => plant.id);
}

/**
 * @param {string[]} ids
 * @param {string} shard `shard-<i>-of-<n>`, 1-based
 */
function shardMembers(ids, shard) {
  const m = /^shard-(\d+)-of-(\d+)$/.exec(shard);
  const index = m ? Number(m[1]) : 0;
  const count = m ? Number(m[2]) : 0;
  if (index < 1 || index > count) {
    throw new Error(`invalid plant shard ${JSON.stringify(shard)}`);
  }
  return ids.filter((_, i) => i % count === index - 1);
}

/**
 * Matrix entries for a parallel run. Zero shards keeps one job per plant.
 * @param {string[]} ids
 * @param {number} shards
 */
function planShards(ids, shards) {
  if (!Number.isInteger(shards) || shards < 0) {
    throw new Error(`shards must be a non-negative integer, got ${shards}`);
  }
  if (shards === 0) {
    return ids;
  }
  const count = Math.min(shards, ids.length);
  return Array.from({ length: count }, (_, i) => `shard-${i + 1}-of-${count}`);
}

module.exports = {
  shardMembers,
  planShards,
  parseCatalog,
  makeScratchCopy,
  ensureHistory,
  applyChange,
  runPlantedFailures,
  listPlantIds,
  runGate,
  gateInvocation,
  signalFound,
  PLANT_ID,
  MATRIX_JOB_CAP,
};
