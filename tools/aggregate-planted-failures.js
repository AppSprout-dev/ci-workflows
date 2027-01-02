#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { listPlantIds } = require("../lib/plants");
const { writeJson } = require("../lib/io");
const { errorMessage } = require("../lib/errors");

/**
 * @param {string[]} argv
 */
function parseArgs(argv) {
  /** @type {Record<string, string>} */
  const out = {
    catalog: ".ci/plants/catalog.json",
    control: "control/planted-failures.json",
    plants: "plants",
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

/**
 * @param {string} filePath
 */
function readReport(filePath) {
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const ids = listPlantIds(path.resolve(args.catalog));
  const control = readReport(args.control);
  /** @type {{ id: string, expected: string, observed: string, result: string }[]} */
  const plants = [];
  let missed = false;
  let errored = false;
  // A shard report holds several plants under the shard's own directory.
  /** @type {Map<string, any>} */
  const byId = new Map();
  const dirs = fs.existsSync(args.plants) ? fs.readdirSync(args.plants) : [];
  for (const dir of dirs) {
    const file = path.join(args.plants, dir, "planted-failures.json");
    if (!ids.includes(dir) && /^shard-\d+-of-\d+$/.test(dir) && fs.existsSync(file)) {
      const report = readReport(file);
      for (const entry of Array.isArray(report.plants) ? report.plants : []) {
        byId.set(entry.id, byId.has(entry.id) ? { ...entry, observed: "plant reported twice", result: "error" } : entry);
      }
    }
  }
  for (const id of ids) {
    const reportPath = path.join(args.plants, id, "planted-failures.json");
    const fromShard = byId.get(id);
    if (!fromShard && !fs.existsSync(reportPath)) {
      plants.push({
        id,
        expected: "red",
        observed: "plant report missing",
        result: "error",
      });
      errored = true;
      continue;
    }
    const report = fromShard ? { plants: [fromShard] } : readReport(reportPath);
    /** @type {{ id: string, expected: string, observed: string, result: string }[]} */
    const reported = Array.isArray(report.plants) ? report.plants : [];
    const plant = reported.find((entry) => entry.id === id);
    if (!plant) {
      plants.push({
        id,
        expected: "red",
        observed: "plant result missing",
        result: "error",
      });
      errored = true;
      continue;
    }
    plants.push(plant);
    if (plant.result === "missed") {
      missed = true;
    } else if (plant.result !== "caught") {
      errored = true;
    }
  }

  const controlGreen = control.control === "green" && control.result === "pass";
  const payload = {
    format_version: 1,
    repo: process.env.GITHUB_REPOSITORY || "",
    sha: process.env.GITHUB_SHA || "",
    run_id: process.env.GITHUB_RUN_ID || "",
    control: controlGreen ? "green" : control.control || "red",
    result: !controlGreen ? "inconclusive" : missed ? "fail" : errored ? "error" : "pass",
    plants,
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
    lines.push(`| ${plant.id} | ${plant.expected} | ${String(plant.observed).replace(/\|/g, "/")} | ${plant.result} |`);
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
