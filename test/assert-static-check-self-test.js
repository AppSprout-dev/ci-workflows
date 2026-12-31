"use strict";

const token = process.env.GITHUB_TOKEN || "";
const repo = process.env.GITHUB_REPOSITORY || "";
const runId = process.env.GITHUB_RUN_ID || "";
const api = process.env.GITHUB_API_URL || "https://api.github.com";
const mode = process.argv[2] || "";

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
 * @param {Map<string, { conclusion?: string, steps?: { name?: string, conclusion?: string }[] }>} map
 * @param {string} name
 */
function conclusion(map, name) {
  const job = map.get(name);
  return job ? job.conclusion : "missing";
}

async function main() {
  const map = await jobs();
  if (mode === "off") {
    const changes = map.get("fast-gate-self-test / changes");
    const steps = (changes && changes.steps) || [];
    const ran = steps.find((step) => step.name === "Run static-check");
    if (ran && ran.conclusion !== "skipped") {
      throw new Error("static-check ran even though the input is off");
    }
    console.log("static-check off: changes job did not run the check");
    return;
  }
  if (mode === "pass") {
    for (const name of [
      "static-check-pass-self-test / changes",
      "static-check-pass-self-test / lint",
      "static-check-pass-self-test / test",
      "static-check-pass-self-test / build",
      "static-check-pass-self-test / ci-gate",
    ]) {
      const value = conclusion(map, name);
      console.log(`${name}: ${value}`);
      if (value !== "success") {
        throw new Error(`${name} should succeed when static-check passes`);
      }
    }
    return;
  }
  throw new Error(`unknown mode ${mode}`);
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
