"use strict";

const path = require("node:path");
const { errorMessage } = require("../../../lib/errors");
const { runStaticCheck, writeErrorReport } = require("./run");

/**
 * @param {string[]} argv
 */
function parseArgs(argv) {
  /** @type {Record<string, string>} */
  const out = {
    config: ".ci/static-check.json",
    mode: "enforce",
    scope: "",
    stage: "auto",
    base: "",
    "working-directory": ".",
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      out.help = "true";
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

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    process.stdout.write(
      "static-check [--base origin/main] [--config .ci/static-check.json] [--mode enforce|report] [--scope all|changed] [--stage auto|fast|build|all] [--working-directory .]\n",
    );
    return;
  }
  const workdir = path.resolve(args["working-directory"] || ".");
  const reportPath = path.resolve(workdir, "static-check.json");
  try {
    const outcome = await runStaticCheck({
      workdir,
      configPath: args.config,
      mode: args.mode,
      scope: args.scope,
      stage: args.stage,
      baseSha: args.base,
      local: true,
      reportPath,
    });
    process.stdout.write(`${JSON.stringify(outcome.report, null, 2)}\n`);
    if (outcome.growth.pendingApproval) {
      process.stderr.write(`${outcome.growth.message}\n`);
    }
    if (outcome.enforceFail) {
      process.exitCode = 1;
    }
  } catch (err) {
    writeErrorReport(err, reportPath);
    process.stderr.write(`${errorMessage(err)}\n`);
    process.exitCode = 1;
  }
}

if (require.main === module) {
  main();
}

module.exports = { parseArgs, main };
