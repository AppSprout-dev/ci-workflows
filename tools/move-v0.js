#!/usr/bin/env node
"use strict";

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
 * @returns {string}
 */
function git(args) {
  const result = spawnSync("git", args, { encoding: "utf8" });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr || result.stdout}`);
  }
  return result.stdout.trim();
}

/**
 * `v0` itself is not a semantic version. Resolve the release tag on the same commit.
 * @returns {string}
 */
function currentV0Release() {
  const sha = git(["rev-parse", "v0^{commit}"]);
  const tags = git(["tag", "--points-at", sha])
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
