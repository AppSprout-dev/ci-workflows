"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const toolsManifest = require("../defaults/tools.json");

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
