#!/usr/bin/env node
"use strict";

const fs = require("node:fs");

/**
 * @param {unknown} needs
 * @returns {boolean}
 */
function mainBroke(needs) {
  if (!needs || typeof needs !== "object") {
    return true;
  }
  const jobs = Object.values(/** @type {Record<string, { result?: string }>} */ (needs));
  if (!jobs.length) {
    return true;
  }
  return jobs.some((job) => String((job && job.result) || "") !== "success");
}

/**
 * @param {string} ref
 * @returns {number[]}
 */
function pullNumbersFromQueueRef(ref) {
  const matches = String(ref || "").matchAll(/(?:^|\/)pr-(\d+)(?:-|$)/g);
  return [...matches].map((match) => Number(match[1])).filter((n) => Number.isInteger(n) && n > 0);
}

/**
 * @param {{
 *   eventName?: string,
 *   ref?: string,
 *   sha?: string,
 *   runId?: string,
 *   needs?: unknown,
 *   pulls?: { number?: number, merge_commit_sha?: string }[],
 * }} input
 */
function recordFromInput(input) {
  const eventName = String(input.eventName || "");
  const ref = String(input.ref || "");
  if (eventName !== "push" || ref !== "refs/heads/main") {
    return {
      recorded: false,
      reason: "not a push to main",
    };
  }
  const pulls = Array.isArray(input.pulls) ? input.pulls : [];
  const pullNumbers = pulls
    .map((item) => Number(item && item.number))
    .filter((n) => Number.isInteger(n) && n > 0);
  const broke = mainBroke(input.needs);
  return {
    recorded: true,
    sha: String(input.sha || ""),
    run_id: String(input.runId || ""),
    pull_numbers: pullNumbers,
    batch_size: pullNumbers.length,
    main_broke: broke,
    result: broke ? "broke" : "clean",
  };
}

/**
 * @param {string} repo
 * @param {string} sha
 * @param {string} token
 * @param {string} api
 * @param {typeof fetch} fetchImpl
 */
async function pullsForCommit(repo, sha, token, api, fetchImpl) {
  if (!repo || !sha || !token) {
    return [];
  }
  const response = await fetchImpl(`${api}/repos/${repo}/commits/${sha}/pulls`, {
    headers: {
      authorization: `Bearer ${token}`,
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
    },
  });
  if (!response.ok) {
    return [];
  }
  const body = await response.json();
  return Array.isArray(body) ? body : [];
}

/**
 * @param {Record<string, unknown>} record
 */
function summaryMarkdown(record) {
  if (!record.recorded) {
    return `## Main merge record\n\nSkipped: ${record.reason}\n`;
  }
  const pulls = Array.isArray(record.pull_numbers) && record.pull_numbers.length
    ? record.pull_numbers.map((n) => `#${n}`).join(", ")
    : "(none associated)";
  return [
    "## Main merge record",
    "",
    `- sha: \`${record.sha}\``,
    `- run_id: ${record.run_id}`,
    `- pull requests: ${pulls}`,
    `- batch_size: ${record.batch_size}`,
    `- main_broke: ${record.main_broke}`,
    `- result: ${record.result}`,
    "",
  ].join("\n");
}

async function run() {
  const eventName = process.env.GITHUB_EVENT_NAME || "";
  const ref = process.env.GITHUB_REF || "";
  let needs = {};
  try {
    needs = JSON.parse(process.env.INPUT_NEEDS_JSON || process.env["INPUT_NEEDS-JSON"] || "{}");
  } catch {
    needs = {};
  }
  const pulls = await pullsForCommit(
    process.env.GITHUB_REPOSITORY || "",
    process.env.GITHUB_SHA || "",
    process.env.GITHUB_TOKEN || "",
    process.env.GITHUB_API_URL || "https://api.github.com",
    globalThis.fetch,
  );
  // A reused run counts as clean only when the coverage gate itself passed.
  const { verified, ...rest } = /** @type {Record<string, any>} */ (needs);
  if (verified) {
    const reused = verified.result === "success" && verified.outputs && verified.outputs.reuse === "true";
    needs = reused ? { verified, "ci-gate": { result: process.env.GATE_RESULT || "failure" } } : needs;
    if (!reused && !Object.keys(rest).length) needs = {};
  }
  const record = recordFromInput({
    eventName,
    ref,
    sha: process.env.GITHUB_SHA || "",
    runId: process.env.GITHUB_RUN_ID || "",
    needs,
    pulls,
  });
  const markdown = summaryMarkdown(record);
  process.stdout.write(markdown);
  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  if (summaryPath) {
    fs.appendFileSync(summaryPath, markdown);
  }
}

if (require.main === module) {
  run().catch((err) => {
    console.error(err && err.message ? err.message : err);
    process.exit(1);
  });
}

module.exports = {
  mainBroke,
  pullNumbersFromQueueRef,
  recordFromInput,
  summaryMarkdown,
};
