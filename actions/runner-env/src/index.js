"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const core = require("../../../lib/action");
const { errorMessage } = require("../../../lib/errors");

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

if (require.main === module) {
  try {
    runSetup();
  } catch (err) {
    core.setFailed(errorMessage(err));
  }
}

module.exports = { aliasInputs, applyForkFlag, readOutputFile, setupCommand, actionRoot };
