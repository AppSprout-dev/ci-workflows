"use strict";

const fs = require("node:fs");
const core = require("../../../lib/action");
const { errorMessage } = require("../../../lib/errors");
const { parseBoolean } = require("../../../lib/validate");
const {
  CONFIG_VAR_NAME,
  MISSING_CONFIG_MESSAGE,
  MISSING_TOKEN_MESSAGE,
  loadWorkstreamMapFile,
  parseSkipList,
  parseWorkstreamMapText,
  syncFleetBoard,
} = require("../../../lib/fleet-board-sync");

/**
 * @param {unknown} value
 * @returns {string}
 */
function textOf(value) {
  return value == null ? "" : String(value).trim();
}

/**
 * @param {string[]} argv
 * @returns {Record<string, string>}
 */
function parseArgs(argv) {
  /** @type {Record<string, string>} */
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      out.help = "true";
      continue;
    }
    if (arg === "--dry-run") {
      out["dry-run"] = "true";
      continue;
    }
    if (arg === "--auto-add") {
      out["auto-add"] = "true";
      continue;
    }
    if (!arg.startsWith("--")) {
      throw new Error(`unexpected argument ${arg}`);
    }
    const key = arg.slice(2);
    const value = argv[i + 1];
    if (!value || value.startsWith("--")) {
      throw new Error(`missing value for --${key}`);
    }
    out[key] = value;
    i += 1;
  }
  return out;
}

/**
 * @param {string} eventPath
 * @returns {{ owner: string, repo: string, number: number, action: string } | null}
 */
function targetFromEvent(eventPath) {
  if (!eventPath || !fs.existsSync(eventPath)) {
    return null;
  }
  const payload = JSON.parse(fs.readFileSync(eventPath, "utf8"));
  const repository = payload.repository || {};
  const fullName = textOf(repository.full_name);
  const [ownerFromRepo, repoFromRepo] = fullName.split("/");
  const owner = textOf(repository.owner && repository.owner.login) || ownerFromRepo;
  const repo = textOf(repository.name) || repoFromRepo;
  const issueNumber = payload.issue && payload.issue.number;
  const pullNumber = payload.pull_request && payload.pull_request.number;
  const number = Number(issueNumber || pullNumber || 0);
  if (!owner || !repo || !number) {
    return null;
  }
  return { owner, repo, number, action: textOf(payload.action) };
}

/**
 * @param {string} raw
 * @returns {Record<string, string> | undefined}
 */
function resolveWorkstreamMap(raw) {
  const text = textOf(raw);
  if (!text) {
    return undefined;
  }
  if (fs.existsSync(text)) {
    return loadWorkstreamMapFile(text);
  }
  if (text.startsWith("{") || text.includes(":")) {
    return parseWorkstreamMapText(text);
  }
  throw new Error(`fleet-board-sync: workstream map not found: ${text}`);
}

/**
 * @param {string} raw
 * @returns {string}
 */
function resolveConfigText(raw) {
  const text = textOf(raw);
  if (!text) {
    return "";
  }
  if (fs.existsSync(text)) {
    return fs.readFileSync(text, "utf8");
  }
  return text;
}

/**
 * @param {Record<string, string>} [cli]
 */
async function run(cli = {}) {
  if (cli.help) {
    process.stdout.write(
      "Usage: fleet-board-sync [--dry-run] [--auto-add] [--event-action opened] --config JSON_OR_PATH --owner OWNER --repo REPO --number N [--workstream-map PATH_OR_JSON]\n",
    );
    return;
  }

  const token =
    textOf(cli.token) ||
    textOf(core.getInput("token")) ||
    textOf(process.env.FLEET_PROJECT_TOKEN);
  if (!token) {
    throw new Error(MISSING_TOKEN_MESSAGE);
  }

  const config = resolveConfigText(
    textOf(cli.config) ||
      textOf(core.getInput("config")) ||
      textOf(process.env[CONFIG_VAR_NAME]),
  );
  if (!config) {
    throw new Error(MISSING_CONFIG_MESSAGE);
  }

  const eventTarget = targetFromEvent(process.env.GITHUB_EVENT_PATH || "");
  const owner = textOf(cli.owner) || textOf(core.getInput("owner")) || (eventTarget && eventTarget.owner) || "";
  const repo = textOf(cli.repo) || textOf(core.getInput("repo")) || (eventTarget && eventTarget.repo) || "";
  const number = Number(
    textOf(cli.number) || textOf(core.getInput("number")) || (eventTarget && eventTarget.number) || 0,
  );
  const organization = textOf(cli.organization) || textOf(core.getInput("organization"));
  const projectNumberText = textOf(cli["project-number"]) || textOf(core.getInput("project-number"));
  const dryRun = parseBoolean(
    textOf(cli["dry-run"]) || textOf(core.getInput("dry-run")) || "false",
    "dry-run",
    { defaultValue: false },
  );
  const autoAdd = parseBoolean(
    textOf(cli["auto-add"]) || textOf(core.getInput("auto-add")) || "false",
    "auto-add",
    { defaultValue: false },
  );
  const autoAddSkipText = textOf(cli["auto-add-skip"]) || textOf(core.getInput("auto-add-skip"));
  const eventAction =
    textOf(cli["event-action"]) ||
    textOf(core.getInput("event-action")) ||
    (eventTarget && eventTarget.action) ||
    textOf(process.env.GITHUB_EVENT_ACTION);
  const workstreamMap = resolveWorkstreamMap(
    textOf(cli["workstream-map"]) || textOf(core.getInput("workstream-map")),
  );

  const result = await syncFleetBoard({
    token,
    config,
    organization: organization || undefined,
    projectNumber: projectNumberText ? Number(projectNumberText) : undefined,
    owner,
    repo,
    number,
    workstreamMap,
    dryRun,
    autoAdd,
    autoAddSkip: autoAddSkipText ? parseSkipList(autoAddSkipText) : undefined,
    eventAction,
    log: (message) => core.info(message),
  });
  core.setOutput("dry-run", dryRun ? "true" : "false");
  core.setOutput("intent-count", String(result.intents.length));
  core.setOutput("item-id", result.itemId || "");
}

if (require.main === module) {
  const argv = process.argv.slice(2);
  const startedAsCli = argv.length > 0;
  const cli = startedAsCli ? parseArgs(argv) : {};
  run(cli).catch((err) => {
    const message = errorMessage(err);
    if (startedAsCli) {
      process.stderr.write(`${message}\n`);
      process.exitCode = 1;
      return;
    }
    core.setFailed(message);
  });
}

module.exports = { parseArgs, resolveConfigText, resolveWorkstreamMap, run, targetFromEvent };
