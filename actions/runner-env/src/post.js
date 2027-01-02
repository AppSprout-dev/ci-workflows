"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const core = require("../../../lib/action");
const { errorMessage } = require("../../../lib/errors");

/**
 * @returns {string}
 */
function actionRoot() {
  const candidates = [
    process.env.GITHUB_ACTION_PATH || "",
    path.resolve(__dirname, ".."),
    __dirname,
  ];
  for (const dir of candidates) {
    if (
      dir &&
      fs.existsSync(path.join(dir, "release-cache.sh")) &&
      fs.existsSync(path.join(dir, "local-cache.sh"))
    ) {
      return dir;
    }
  }
  return path.resolve(__dirname, "..");
}

const ACTION_ROOT = actionRoot();

function runRelease() {
  const cacheRoot = core.getState("cache_root") || process.env.CI_RUNNER_CACHE_ROOT || "";
  const slot = core.getState("cache_slot") || process.env.CI_CACHE_SLOT || "";
  const maxGb = process.env.CI_CACHE_MAX_GB || core.getState("cache_max_gb") || "30";
  if (!cacheRoot) {
    core.info("runner-env: no isolated cache root; nothing to release");
    return;
  }
  const env = {
    ...process.env,
    CI_RUNNER_CACHE_ROOT: cacheRoot,
    CI_CACHE_SLOT: slot,
    CI_CACHE_CLAIM_TOKEN: core.getState("cache_slot")
      ? core.getState("cache_claim_token")
      : process.env.CI_CACHE_CLAIM_TOKEN || "",
    CI_CACHE_MAX_GB: maxGb,
  };
  /** @type {{ command: string, args: string[] }} */
  let invocation;
  if (process.platform === "win32") {
    const script = path.join(ACTION_ROOT, "release-cache.ps1");
    const pwsh = spawnSync("pwsh", ["-NoProfile", "-Command", "exit 0"], { encoding: "utf8" });
    if (pwsh.status === 0) {
      invocation = { command: "pwsh", args: ["-NoProfile", "-File", script] };
    } else {
      invocation = { command: "powershell.exe", args: ["-NoProfile", "-File", script] };
    }
  } else {
    invocation = { command: "bash", args: [path.join(ACTION_ROOT, "release-cache.sh")] };
  }
  const result = spawnSync(invocation.command, invocation.args, {
    stdio: "inherit",
    env,
  });
  if (result.status !== 0) {
    process.exit(result.status == null ? 1 : result.status);
  }
}

if (require.main === module) {
  try {
    runRelease();
  } catch (err) {
    core.setFailed(errorMessage(err));
  }
}

module.exports = { runRelease };
