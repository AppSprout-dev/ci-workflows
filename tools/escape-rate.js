#!/usr/bin/env node
"use strict";

// Usage: node tools/escape-rate.js [--max-escape-rate 0.05] <file-or-dir>...
// Aggregates scored test-select.json, ci-summary.json, and ledger files.

const { aggregate, collectReports, describe } = require("../lib/escape-ledger");

const args = process.argv.slice(2);
/** @type {number | null} */
let limit = null;
if (args[0] === "--max-escape-rate") {
  limit = Number(args[1]);
  args.splice(0, 2);
  if (!(limit > 0 && limit < 1)) {
    process.stderr.write("--max-escape-rate must be between 0 and 1\n");
    process.exit(2);
  }
}
if (!args.length) {
  process.stderr.write("usage: escape-rate.js [--max-escape-rate <rate>] <file-or-dir>...\n");
  process.exit(2);
}
const result = aggregate(collectReports(args), limit);
process.stderr.write(`${describe(result)}\n`);
process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
if (result.within_limit === false) {
  process.exitCode = 1;
}
