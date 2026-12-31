"use strict";

const token = process.env.GITHUB_TOKEN || "";
const repo = process.env.GITHUB_REPOSITORY || "";
const runId = process.env.GITHUB_RUN_ID || "";
const api = process.env.GITHUB_API_URL || "https://api.github.com";

async function jobs() {
  const response = await fetch(`${api}/repos/${repo}/actions/runs/${runId}/jobs?per_page=100`, {
    headers: {
      authorization: `Bearer ${token}`,
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
    },
  });
  if (!response.ok) {
    throw new Error(`listing workflow jobs failed: ${response.status}`);
  }
  const body = await response.json();
  return new Map((body.jobs || []).map((job) => [job.name, job]));
}

/**
 * @param {string} jobId
 */
async function jobLog(jobId) {
  const response = await fetch(`${api}/repos/${repo}/actions/jobs/${jobId}/logs`, {
    headers: {
      authorization: `Bearer ${token}`,
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
    },
  });
  if (!response.ok) {
    throw new Error(`reading job log failed: ${response.status}`);
  }
  return response.text();
}

/**
 * The repository checkout is the first checkout in the job. A later checkout of
 * the workflow repository uses depth 1 on purpose and must not fail this check.
 * @param {string} log
 * @param {string} name
 */
function assertRepositoryCheckoutIsFull(log, name) {
  const depth = log.match(/fetch-depth: (\d+)/);
  if (!depth || depth[1] !== "0") {
    throw new Error(`${name} repository checkout did not use fetch-depth 0`);
  }
  if (!log.includes('rev-parse --is-shallow-repository') || !log.includes('= false')) {
    throw new Error(`${name} did not assert that the repository is not shallow`);
  }
}

async function main() {
  const map = await jobs();
  for (const name of [
    "history-self-test / changes",
    "history-self-test / lint",
    "history-self-test / test",
    "history-self-test / build",
    "history-self-test / ci-gate",
    "existing-baseline-self-test",
  ]) {
    const job = map.get(name);
    const conclusion = job ? job.conclusion : "missing";
    console.log(`${name}: ${conclusion}`);
    if (conclusion !== "success") {
      throw new Error(`${name} should succeed when static-check and shadow-reuse are on`);
    }
  }

  const changes = map.get("history-self-test / changes");
  if (!changes) {
    throw new Error("changes job is missing");
  }
  const changesLog = await jobLog(String(changes.id));
  const changesDepth = changesLog.match(/fetch-depth: (\d+)/);
  if (!changesDepth || changesDepth[1] !== "0") {
    throw new Error("changes repository checkout did not use fetch-depth 0");
  }
  if (/cannot read base commit/.test(changesLog)) {
    throw new Error("static-check failed closed because the base commit was missing");
  }

  let prediction = false;
  for (const name of ["history-self-test / lint", "history-self-test / test", "history-self-test / build"]) {
    const job = map.get(name);
    if (!job) {
      throw new Error(`${name} is missing`);
    }
    const log = await jobLog(String(job.id));
    assertRepositoryCheckoutIsFull(log, name);
    if (/shadow-reuse: would-(run|reuse)/.test(log)) {
      prediction = true;
    }
  }
  if (!prediction) {
    throw new Error("no shadow reuse prediction was recorded");
  }
  console.log("history self-test kept a full checkout and recorded a prediction");
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
