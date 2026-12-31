"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

/**
 * @param {string | Buffer} text
 * @returns {string}
 */
function sha256(text) {
  return crypto.createHash("sha256").update(text).digest("hex");
}

/**
 * @param {string} line
 * @returns {string}
 */
function normalizeLine(line) {
  return String(line || "").trim().replace(/\s+/g, " ");
}

/**
 * @param {{ file: string, line: number }} finding
 * @param {string} workdir
 * @returns {string}
 */
function lineHash(finding, workdir) {
  const filePath = path.resolve(workdir, finding.file);
  let line = "";
  if (fs.existsSync(filePath)) {
    const lines = fs.readFileSync(filePath, "utf8").split(/\r?\n/);
    line = lines[Math.max(0, finding.line - 1)] || "";
  }
  return sha256(normalizeLine(line));
}

/**
 * @param {string} rule
 * @param {string} file
 * @param {string} hash
 * @returns {string}
 */
function fingerprintId(rule, file, hash) {
  return `${rule}:${file.replace(/\\/g, "/")}:${hash}`;
}

/**
 * @param {string} filePath
 */
function readBaseline(filePath) {
  if (!filePath || !fs.existsSync(filePath)) {
    return { version: 1, entries: [] };
  }
  const raw = JSON.parse(fs.readFileSync(filePath, "utf8"));
  if (!raw || raw.version !== 1 || !Array.isArray(raw.entries)) {
    throw new Error(`baseline ${filePath} must have version 1 and an entries array`);
  }
  for (const entry of raw.entries) {
    if (!entry || typeof entry.rule !== "string" || typeof entry.path !== "string" || typeof entry.hash !== "string") {
      throw new Error(`baseline ${filePath} entries need rule, path, and hash`);
    }
  }
  return raw;
}

/**
 * @param {{ rule: string, path: string, hash: string, count?: number }[]} entries
 * @returns {Map<string, number>}
 */
function countMap(entries) {
  /** @type {Map<string, number>} */
  const map = new Map();
  for (const entry of entries || []) {
    const key = `${entry.rule}\0${entry.path}\0${entry.hash}`;
    map.set(key, (map.get(key) || 0) + (entry.count || 1));
  }
  return map;
}

/**
 * @param {string} workdir
 * @param {string} relPath
 * @param {string} baseSha
 * @returns {string | null}
 */
function readGitFile(workdir, relPath, baseSha) {
  if (!baseSha) {
    return null;
  }
  const result = spawnSync("git", ["show", `${baseSha}:${relPath.replace(/\\/g, "/")}`], {
    cwd: workdir,
    encoding: "utf8",
  });
  if (result.status !== 0) {
    return null;
  }
  return result.stdout;
}

/**
 * @param {string} workdir
 * @param {string} sha
 * @returns {boolean}
 */
function commitExists(workdir, sha) {
  if (!sha) {
    return false;
  }
  const result = spawnSync("git", ["cat-file", "-e", `${sha}^{commit}`], {
    cwd: workdir,
    encoding: "utf8",
  });
  return result.status === 0;
}

/**
 * @param {string} workdir
 * @param {string} baseSha
 * @returns {string[]}
 */
function changedFiles(workdir, baseSha) {
  if (!baseSha) {
    return [];
  }
  const result = spawnSync("git", ["diff", "--name-only", `${baseSha}...HEAD`], {
    cwd: workdir,
    encoding: "utf8",
  });
  const text = result.status === 0 ? result.stdout : "";
  if (result.status !== 0) {
    const fallback = spawnSync("git", ["diff", "--name-only", baseSha], {
      cwd: workdir,
      encoding: "utf8",
    });
    if (fallback.status !== 0) {
      return [];
    }
    return fallback.stdout.split(/\r?\n/).filter(Boolean).map((item) => item.replace(/\\/g, "/"));
  }
  return text.split(/\r?\n/).filter(Boolean).map((item) => item.replace(/\\/g, "/"));
}

/**
 * @param {string} workdir
 * @param {string} baseSha
 * @returns {string}
 */
function mergeBase(workdir, baseSha) {
  if (!baseSha) {
    return "";
  }
  const result = spawnSync("git", ["merge-base", baseSha, "HEAD"], {
    cwd: workdir,
    encoding: "utf8",
  });
  if (result.status === 0 && result.stdout.trim()) {
    return result.stdout.trim();
  }
  return baseSha;
}

module.exports = {
  sha256,
  lineHash,
  fingerprintId,
  readBaseline,
  countMap,
  readGitFile,
  commitExists,
  changedFiles,
  mergeBase,
};
