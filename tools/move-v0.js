#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

/**
 * @param {string} value
 * @returns {{ major: number, minor: number, patch: number, raw: string }}
 */
function parseRelease(value) {
  const text = String(value || "").trim().replace(/^v/, "");
  const match = text.match(/^(\d+)\.(\d+)\.(\d+)$/);
  if (!match) {
    throw new Error(`release must be a vMAJOR.MINOR.PATCH tag; got ${JSON.stringify(value)}`);
  }
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    raw: `v${match[1]}.${match[2]}.${match[3]}`,
  };
}

/**
 * @param {{ major: number, minor: number, patch: number }} left
 * @param {{ major: number, minor: number, patch: number }} right
 * @returns {number}
 */
function compareRelease(left, right) {
  if (left.major !== right.major) {
    return left.major - right.major;
  }
  if (left.minor !== right.minor) {
    return left.minor - right.minor;
  }
  return left.patch - right.patch;
}

/**
 * @param {string} current
 * @param {string} next
 */
function assertForwardMove(current, next) {
  const from = parseRelease(current);
  const to = parseRelease(next);
  if (compareRelease(to, from) < 0) {
    throw new Error(`refusing to move v0 from ${from.raw} to lower release ${to.raw}`);
  }
  return { from: from.raw, to: to.raw };
}

/**
 * @param {string[]} args
 * @param {string} [cwd]
 * @returns {string}
 */
function git(args, cwd) {
  const result = spawnSync("git", args, { encoding: "utf8", cwd });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr || result.stdout}`);
  }
  return result.stdout.trim();
}

/**
 * @param {string} cwd
 * @returns {boolean}
 */
function hasV0(cwd) {
  const result = spawnSync("git", ["rev-parse", "--verify", "v0^{commit}"], { encoding: "utf8", cwd });
  return result.status === 0;
}

/**
 * @param {string} cwd
 * @returns {string}
 */
function originRemote(cwd) {
  const remotes = git(["remote"], cwd)
    .split(/\s+/)
    .filter(Boolean);
  if (remotes.includes("origin")) {
    return "origin";
  }
  return remotes[0] || "";
}

/**
 * @param {string} url
 * @returns {string}
 */
function localRepoPath(url) {
  const text = String(url || "").trim().replace(/^file:\/\//, "");
  if (!text || !path.isAbsolute(text)) {
    return "";
  }
  if (fs.existsSync(path.join(text, ".git"))) {
    return text;
  }
  return "";
}

/**
 * A default checkout is shallow and tagless, so `v0` is often absent.
 * Fetch tags from origin, and if origin is itself a tagless checkout, from that checkout's origin.
 * Fail closed when `v0` still cannot be resolved.
 * @param {string} cwd
 */
function ensureV0Tag(cwd) {
  if (hasV0(cwd)) {
    return;
  }
  const remote = originRemote(cwd);
  if (!remote) {
    throw new Error("v0 is not in the working tree and there is no remote to fetch it");
  }
  git(["fetch", "--tags", remote], cwd);
  if (hasV0(cwd)) {
    return;
  }
  const originUrl = git(["remote", "get-url", remote], cwd);
  const localOrigin = localRepoPath(originUrl);
  if (localOrigin) {
    const upstreamRemote = originRemote(localOrigin);
    if (upstreamRemote) {
      const upstreamUrl = git(["remote", "get-url", upstreamRemote], localOrigin);
      const fetched = spawnSync("git", ["fetch", "--tags", upstreamUrl], { encoding: "utf8", cwd });
      if (fetched.status !== 0) {
        throw new Error(`git fetch --tags failed: ${fetched.stderr || fetched.stdout}`);
      }
    }
  }
  if (!hasV0(cwd)) {
    throw new Error("v0 is not in the working tree after fetching tags");
  }
}

/**
 * `v0` itself is not a semantic version. Resolve the release tag on the same commit.
 * @param {string} [cwd]
 * @returns {string}
 */
function currentV0Release(cwd = process.cwd()) {
  ensureV0Tag(cwd);
  const sha = git(["rev-parse", "v0^{commit}"], cwd);
  const tags = git(["tag", "--points-at", sha], cwd)
    .split(/\r?\n/)
    .map((tag) => tag.trim())
    .filter((tag) => /^v\d+\.\d+\.\d+$/.test(tag));
  if (!tags.length) {
    throw new Error(`v0 at ${sha} does not name a vMAJOR.MINOR.PATCH release`);
  }
  tags.sort((left, right) => compareRelease(parseRelease(left), parseRelease(right)));
  return tags[tags.length - 1];
}

function main() {
  const next = process.argv[2];
  if (!next) {
    throw new Error("usage: node tools/move-v0.js v0.4.3");
  }
  const current = process.env.CURRENT_V0_RELEASE || currentV0Release();
  const move = assertForwardMove(current, next);
  process.stdout.write(`v0 may move from ${move.from} to ${move.to}\n`);
}

if (require.main === module) {
  try {
    main();
  } catch (err) {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  }
}

module.exports = { parseRelease, compareRelease, assertForwardMove, currentV0Release };
