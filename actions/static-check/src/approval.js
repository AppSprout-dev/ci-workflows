"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

/**
 * @param {string} text
 * @returns {{ pattern: string, owners: string[] }[]}
 */
function parseCodeowners(text) {
  /** @type {{ pattern: string, owners: string[] }[]} */
  const rows = [];
  for (const raw of String(text || "").split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, "").trim();
    if (!line) {
      continue;
    }
    const parts = line.split(/\s+/);
    const pattern = parts.shift();
    if (!pattern) {
      continue;
    }
    rows.push({
      pattern,
      owners: parts.map((item) => item.replace(/^@/, "").toLowerCase()),
    });
  }
  return rows;
}

/**
 * @param {string} filePath
 * @param {string} pattern
 * @returns {boolean}
 */
function matchOwnerPattern(filePath, pattern) {
  const normalized = filePath.replace(/\\/g, "/");
  const pat = pattern.replace(/\\/g, "/").replace(/^\//, "");
  if (pat === "*" || pat === "**") {
    return true;
  }
  if (pat.endsWith("/")) {
    return normalized.startsWith(pat) || normalized.includes(`/${pat}`);
  }
  if (!pat.includes("*")) {
    return normalized === pat || normalized.endsWith(`/${pat}`);
  }
  const escaped = pat.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*\*/g, ".*").replace(/\*/g, "[^/]*");
  return new RegExp(`^${escaped}$`).test(normalized) || new RegExp(`(?:^|/)${escaped}$`).test(normalized);
}

/**
 * Approvers in GitHub's lookup order. With a base commit, the file is read
 * from that commit so a pull request cannot nominate its own approver.
 * @param {string} workdir
 * @param {string} overrideRel
 * @param {string} [baseSha]
 * @returns {string[]}
 */
function codeOwnersFor(workdir, overrideRel, baseSha) {
  for (const rel of [".github/CODEOWNERS", "CODEOWNERS", "docs/CODEOWNERS"]) {
    let text;
    if (baseSha) {
      const shown = spawnSync("git", ["show", `${baseSha}:${rel}`], { cwd: workdir, encoding: "utf8" });
      if (shown.status !== 0) {
        continue;
      }
      text = shown.stdout;
    } else {
      const file = path.join(workdir, rel);
      if (!fs.existsSync(file)) {
        continue;
      }
      text = fs.readFileSync(file, "utf8");
    }
    const rows = parseCodeowners(text);
    /** @type {string[]} */
    let owners = [];
    for (const row of rows) {
      if (matchOwnerPattern(overrideRel, row.pattern)) {
        owners = row.owners;
      }
    }
    return owners;
  }
  return [];
}

/**
 * @param {{ token?: string, repo?: string, pullNumber?: string, headSha?: string, owner?: string, overrideRel: string, workdir: string, baseSha?: string, apiUrl?: string, fetchImpl?: typeof fetch }} input
 * @returns {Promise<{ approved: boolean, reason: string }>}
 */
async function verifyApproval(input) {
  if (!input.token || !input.repo || !input.pullNumber || !input.headSha) {
    return { approved: false, reason: "approval cannot be verified without a pull request token, repo, number, and head SHA" };
  }
  const fetchFn = input.fetchImpl || globalThis.fetch;
  if (typeof fetchFn !== "function") {
    return { approved: false, reason: "approval cannot be verified because fetch is unavailable" };
  }
  const base = String(input.apiUrl || "https://api.github.com").replace(/\/$/, "");
  const url = `${base}/repos/${input.repo}/pulls/${input.pullNumber}/reviews?per_page=100`;
  const response = await fetchFn(url, {
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${input.token}`,
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "AppSprout-dev-static-check",
    },
  });
  if (!response.ok) {
    return { approved: false, reason: `approval API returned ${response.status}` };
  }
  const reviews = await response.json();
  if (!Array.isArray(reviews)) {
    return { approved: false, reason: "approval API did not return a review list" };
  }
  const allowed = new Set(codeOwnersFor(input.workdir, input.overrideRel, input.baseSha));
  if (input.owner) {
    allowed.add(String(input.owner).toLowerCase());
  }
  if (!allowed.size) {
    return { approved: false, reason: "no repository owner or CODEOWNERS entry is available to approve the override" };
  }
  /** @type {Map<string, { state: string, commit: string }>} */
  const latest = new Map();
  for (const review of reviews) {
    const login = String(((review && review.user) || {}).login || "").toLowerCase();
    const state = String((review && review.state) || "");
    const commit = String((review && review.commit_id) || "");
    if (!login || state === "COMMENTED" || state === "PENDING") {
      continue;
    }
    latest.set(login, { state, commit });
  }
  for (const [login, review] of latest) {
    if (review.state === "APPROVED" && review.commit === input.headSha && allowed.has(login)) {
      return { approved: true, reason: `${login} approved ${input.headSha}` };
    }
  }
  return { approved: false, reason: "no owner or code-owner approval of the current head commit" };
}

module.exports = { parseCodeowners, codeOwnersFor, verifyApproval, matchOwnerPattern };
