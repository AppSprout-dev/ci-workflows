"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { runPlantedFailures } = require("../lib/plants");

function main() {
  const reportPath = process.argv[2] || "planted-failures.json";
  if (fs.existsSync(reportPath)) {
    const report = JSON.parse(fs.readFileSync(reportPath, "utf8"));
    if (report.control !== "green") {
      throw new Error(`negative control was ${report.control}, not green`);
    }
    if (report.result !== "pass") {
      throw new Error(`planted-failures result is ${report.result}`);
    }
    const caught = (report.plants || []).filter((plant) => plant.result === "caught");
    if (caught.length < 3) {
      throw new Error(`expected at least 3 caught plants, got ${caught.length}`);
    }
    console.log(`control green; ${caught.length} plants caught`);
    return;
  }

  const root = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "broken-gate-"));
  const repo = path.join(root, "repo");
  fs.mkdirSync(repo);
  fs.writeFileSync(path.join(repo, "gate.js"), "process.exit(0);\n");
  fs.writeFileSync(path.join(repo, "marker.txt"), "ok\n");
  spawnSync("git", ["init"], { cwd: repo });
  spawnSync("git", ["config", "user.email", "dev@example.com"], { cwd: repo });
  spawnSync("git", ["config", "user.name", "dev"], { cwd: repo });
  const catalog = path.join(repo, "catalog.json");
  fs.writeFileSync(
    catalog,
    JSON.stringify({
      format_version: 1,
      gate: { command: "node gate.js", shell: "bash" },
      plants: [
        {
          id: "break-marker",
          what: "change the marker",
          change: { type: "write", file: "marker.txt", contents: "broken\n" },
          expect: { gate: "red", signal: { message_contains: "broken" } },
          targets: "broken gate",
          source: "self-test",
        },
      ],
    }),
  );
  spawnSync("git", ["add", "."], { cwd: repo });
  spawnSync("git", ["commit", "-m", "init"], { cwd: repo });
  const report = runPlantedFailures({ repo, catalogPath: catalog, workRoot: path.join(root, "work") });
  if (report.result !== "fail") {
    throw new Error(`broken gate fixture must make the run fail, got ${report.result}`);
  }
  console.log("broken gate fixture correctly failed the planted-failures run");
}

try {
  main();
} catch (err) {
  console.error(err.message || err);
  process.exit(1);
}
