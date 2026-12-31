#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { runPlantedFailures } = require("../lib/plants");
const { writeJson } = require("../lib/io");
const { errorMessage } = require("../lib/errors");

/**
 * @param {string[]} argv
 */
function parseArgs(argv) {
  /** @type {Record<string, string>} */
  const out = {
    repo: process.cwd(),
    catalog: ".ci/plants/catalog.json",
    output: "planted-failures.json",
    summary: "planted-failures-summary.md",
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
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

function main() {
  const args = parseArgs(process.argv.slice(2));
  const report = runPlantedFailures({
    repo: path.resolve(args.repo),
    catalogPath: path.resolve(args.catalog),
    workRoot: process.env.RUNNER_TEMP
      ? path.join(process.env.RUNNER_TEMP, "planted-failures")
      : undefined,
  });
  const payload = {
    format_version: 1,
    repo: process.env.GITHUB_REPOSITORY || "",
    sha: process.env.GITHUB_SHA || "",
    run_id: process.env.GITHUB_RUN_ID || "",
    control: report.control,
    result: report.result,
    plants: report.plants,
  };
  writeJson(args.output, payload);
  const lines = [
    `# Planted failures`,
    "",
    `control: ${payload.control}`,
    `result: ${payload.result}`,
    "",
    "| plant | expected | observed | result |",
    "| --- | --- | --- | --- |",
  ];
  for (const plant of payload.plants) {
    lines.push(`| ${plant.id} | ${plant.expected} | ${plant.observed.replace(/\|/g, "/")} | ${plant.result} |`);
  }
  fs.writeFileSync(args.summary, `${lines.join("\n")}\n`, "utf8");
  process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
  if (payload.result !== "pass") {
    process.exitCode = 1;
  }
}

try {
  main();
} catch (err) {
  console.error(errorMessage(err));
  process.exit(1);
}
