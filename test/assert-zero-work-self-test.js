"use strict";

const { listRunJobs } = require("./list-run-jobs");

const token = process.env.GITHUB_TOKEN || "";
const repo = process.env.GITHUB_REPOSITORY || "";
const runId = process.env.GITHUB_RUN_ID || "";
const api = process.env.GITHUB_API_URL || "https://api.github.com";
const mode = process.argv[2] || "";

async function jobs() {
  return new Map((await listRunJobs({ api, repo, runId, token })).map((job) => [job.name, job]));
}

/**
 * @param {Map<string, { conclusion?: string }>} map
 * @param {string} name
 */
function conclusion(map, name) {
  const job = map.get(name);
  return job ? job.conclusion : "missing";
}

async function main() {
  if (!token || !repo || !runId) {
    throw new Error("GITHUB_TOKEN, GITHUB_REPOSITORY, and GITHUB_RUN_ID are required");
  }
  const map = await jobs();
  if (mode === "enforce") {
    const job = conclusion(map, "zero-work-enforce-self-test");
    console.log(`enforce job=${job}`);
    if (job !== "success") {
      throw new Error("enforce self-test must prove ci-gate fails a zero-test job");
    }
    return;
  }
  if (mode === "report") {
    const gate = conclusion(map, "zero-work-report-self-test / ci-gate");
    console.log(`report ci-gate=${gate}`);
    if (gate !== "success") {
      throw new Error("report mode must leave ci-gate green");
    }
    return;
  }
  if (mode === "off") {
    const gate = conclusion(map, "zero-work-off-self-test / ci-gate");
    console.log(`off ci-gate=${gate}`);
    if (gate !== "success") {
      throw new Error("off must keep v0.2.0 behavior for a zero-test command");
    }
    return;
  }
  if (mode === "allow") {
    const job = conclusion(map, "zero-work-allow-self-test");
    console.log(`allow job=${job}`);
    if (job !== "success") {
      throw new Error("an allowlisted zero-test job must pass ci-gate and appear in the summary");
    }
    return;
  }
  throw new Error(`unknown mode ${mode}`);
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
