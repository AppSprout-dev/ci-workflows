#!/usr/bin/env node
"use strict";

// Runs the bundled engine so local and CI plans share one engine digest.
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const engine = path.resolve(__dirname, "..", "actions", "ci-evidence", "dist", "index.js");
process.on("SIGINT", () => {});
const child = spawnSync(process.execPath, [engine, "--cli", ...process.argv.slice(2)], { stdio: "inherit" });
process.exit(child.status ?? 1);
