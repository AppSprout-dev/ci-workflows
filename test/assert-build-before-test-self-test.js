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
  return body.jobs || [];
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

async function main() {
  const list = await jobs();
  const map = new Map(list.map((job) => [job.name, job]));
  const required = [
    ["build-before-test-self-test / lint", "success"],
    ["build-before-test-self-test / build", "success"],
    ["build-before-test-self-test / test-after-build", "success"],
    ["build-before-test-self-test / ci-gate", "success"],
    ["build-before-test-self-test / test", "skipped"],
  ];
  for (const [name, expected] of required) {
    const job = map.get(name);
    const conclusion = job ? job.conclusion : "missing";
    console.log(`${name}: ${conclusion}`);
    if (conclusion !== expected) {
      throw new Error(`${name} should be ${expected}`);
    }
  }
  const build = map.get("build-before-test-self-test / build");
  if (!build) {
    throw new Error("build job is missing");
  }
  const log = await jobLog(String(build.id));
  if (!/shadow-reuse: would-(run|reuse)/.test(log)) {
    throw new Error("build job did not record a shadow reuse prediction");
  }
  console.log("shadow reuse prediction recorded");
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
