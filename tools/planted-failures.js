#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { listPlantIds, planShards, runPlantedFailures } = require("../lib/plants");
const { writeJson } = require("../lib/io");
const { errorMessage } = require("../lib/errors");

/**
 * @param {string[]} argv
 */
function parseArgs(argv) {
  /** @type {Record<string, string | boolean>} */
  const out = {
    repo: process.cwd(),
    catalog: ".ci/plants/catalog.json",
    output: "planted-failures.json",
    summary: "planted-failures-summary.md",
    plant: "",
    shards: "0",
    "control-only": false,
    "skip-control": false,
    "list-plants": false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith("--")) {
      throw new Error(`unexpected argument ${arg}`);
    }
    const key = arg.slice(2);
    if (key === "control-only" || key === "skip-control" || key === "list-plants") {
      out[key] = true;
      continue;
    }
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
 * @param {{
 *   control: string,
 *   result: string,
 *   plants: { id: string, expected: string, observed: string, result: string }[]
 * }} payload
 * @param {string} summaryPath
 */
function writeSummary(payload, summaryPath) {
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
  fs.writeFileSync(summaryPath, `${lines.join("\n")}\n`, "utf8");
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const catalogPath = path.resolve(String(args.catalog));
  if (args["list-plants"]) {
    process.stdout.write(`${JSON.stringify(planShards(listPlantIds(catalogPath), Number(args.shards)))}\n`);
    return;
  }
  const sharded = Number(args.shards) > 0;
  if (sharded && !args.plant) {
    throw new Error("--shards needs --plant <shard>");
  }
  const report = runPlantedFailures({
    repo: path.resolve(String(args.repo)),
    catalogPath,
    workRoot: process.env.RUNNER_TEMP
      ? path.join(process.env.RUNNER_TEMP, "planted-failures")
      : undefined,
    onlyPlant: args.plant && !sharded ? String(args.plant) : undefined,
    shard: sharded ? String(args.plant) : undefined,
    controlOnly: Boolean(args["control-only"]),
    skipControl: Boolean(args["skip-control"]),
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
  writeJson(String(args.output), payload);
  writeSummary(payload, String(args.summary));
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
