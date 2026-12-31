"use strict";

const token = process.env.GITHUB_TOKEN || "";
const repo = process.env.GITHUB_REPOSITORY || "";
const runId = process.env.GITHUB_RUN_ID || "";
const api = process.env.GITHUB_API_URL || "https://api.github.com";

const required = [
  "fast-gate-self-test / lint",
  "fast-gate-self-test / test",
  "fast-gate-self-test / build",
  "fast-gate-self-test / ci-gate",
];

async function main() {
  if (!token || !repo || !runId) {
    throw new Error("GITHUB_TOKEN, GITHUB_REPOSITORY, and GITHUB_RUN_ID are required");
  }
  const url = `${api}/repos/${repo}/actions/runs/${runId}/jobs?per_page=100`;
  const response = await fetch(url, {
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
  const jobs = new Map((body.jobs || []).map((job) => [job.name, job]));
  let failed = false;
  for (const name of required) {
    const job = jobs.get(name);
    const conclusion = job ? job.conclusion : "missing";
    console.log(`${name}: ${conclusion}`);
    if (conclusion !== "success") {
      failed = true;
    }
  }
  if (failed) {
    throw new Error("mixed self-test must run lint, test, and build, and ci-gate must pass");
  }
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
