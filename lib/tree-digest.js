"use strict";

// Content digests over tracked files. New files enter the digest by default.

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { InputError } = require("./errors");

const MAX_BUFFER = 256 * 1024 * 1024;

/**
 * @param {string} workdir
 * @param {string[]} args
 * @param {string} [input]
 * @returns {string}
 */
function git(workdir, args, input) {
  const result = spawnSync("git", args, { cwd: workdir, encoding: "utf8", input, maxBuffer: MAX_BUFFER });
  if (result.status !== 0) {
    throw new Error(`git ${args[0]} failed: ${String(result.stderr || result.error || "").trim()}`);
  }
  return result.stdout;
}

/** @param {unknown} value */
function posix(value) {
  return String(value).replace(/\\/g, "/").replace(/^\.\//, "");
}

/** @param {string} pattern */
function isGlob(pattern) {
  return /[*?[{]/.test(pattern);
}

/**
 * Strict glob: `**` spans directories, `*` and `?` stay inside one segment.
 * @param {string} pattern
 * @returns {RegExp}
 */
function strictGlob(pattern) {
  const text = posix(pattern);
  if (/[[\]{}]/.test(text)) {
    throw new InputError(`glob ${JSON.stringify(pattern)} is not supported; use *, **, and ? only`);
  }
  let out = "^";
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === "*" && text[i + 1] === "*") {
      i += 1;
      if (text[i + 1] === "/") {
        i += 1;
        out += "(?:.*/)?";
      } else {
        out += ".*";
      }
    } else if (ch === "*") {
      out += "[^/]*";
    } else if (ch === "?") {
      out += "[^/]";
    } else {
      out += ch.replace(/[.+^$()|\\]/g, "\\$&");
    }
  }
  return new RegExp(`${out}$`, "s");
}

/**
 * @typedef {{ mode: string, id: string }} TreeEntry
 */

/**
 * Tracked files under workdir, relative to it.
 * @param {string} workdir
 * @returns {Map<string, TreeEntry>}
 */
function listTracked(workdir) {
  /** @type {Map<string, TreeEntry>} */
  const files = new Map();
  for (const line of git(workdir, ["ls-files", "-s", "-z"]).split("\0")) {
    if (!line) {
      continue;
    }
    const tab = line.indexOf("\t");
    const [mode, id, stage] = line.slice(0, tab).split(" ");
    if (stage !== "0") {
      throw new Error(`unmerged path in index: ${line.slice(tab + 1)}`);
    }
    files.set(line.slice(tab + 1), { mode, id });
  }
  return files;
}

/**
 * Hash many files with one `git hash-object --stdin-paths`.
 * @param {string} workdir
 * @param {string[]} paths
 * @param {Map<string, TreeEntry>} [tracked]
 * @returns {Record<string, string>}
 */
function hashFiles(workdir, paths, tracked) {
  /** @type {Record<string, string>} */
  const out = {};
  /** @type {string[]} */
  const batch = [];
  for (const rel of paths) {
    const entry = tracked && tracked.get(rel);
    if (entry && entry.mode === "160000") {
      out[rel] = `gitlink:${entry.id}`;
      continue;
    }
    const full = path.resolve(workdir, rel);
    let stat;
    try {
      stat = fs.lstatSync(full);
    } catch {
      if (entry) {
        out[rel] = "deleted";
        continue;
      }
      throw new Error(`declared input is missing: ${rel}`);
    }
    if (stat.isSymbolicLink()) {
      out[rel] = `link:${fs.readlinkSync(full)}`;
    } else if (!stat.isFile()) {
      throw new Error(`declared input is not a file: ${rel}`);
    } else if (/[\r\n]/.test(rel) || rel.startsWith('"')) {
      out[rel] = git(workdir, ["hash-object", "--", rel]).trim();
    } else {
      batch.push(rel);
    }
  }
  if (batch.length) {
    // --stdin-paths resolves from the repository root.
    const prefix = git(workdir, ["rev-parse", "--show-prefix"]).trim();
    const input = batch.map((rel) => `${prefix}${rel}\n`).join("");
    const ids = git(workdir, ["hash-object", "--stdin-paths"], input).trim().split(/\r?\n/);
    if (ids.length !== batch.length) {
      throw new Error(`git hash-object returned ${ids.length} ids for ${batch.length} files`);
    }
    batch.forEach((rel, i) => {
      out[rel] = ids[i];
    });
  }
  if (tracked) {
    for (const rel of Object.keys(out)) {
      const entry = tracked.get(rel);
      if (entry && entry.mode === "100755") {
        out[rel] = `x:${out[rel]}`;
      }
    }
  }
  return out;
}

/**
 * Expand declared files, directories, and globs. A pattern that matches
 * nothing is an error.
 * @param {string} workdir
 * @param {unknown[]} inputs
 * @param {Map<string, TreeEntry>} tracked
 * @returns {string[]}
 */
function expandInputs(workdir, inputs, tracked) {
  /** @type {Set<string>} */
  const out = new Set();
  const all = [...tracked.keys()];
  for (const raw of inputs || []) {
    if (typeof raw !== "string" || !raw.trim()) {
      throw new InputError(`declared input must be a non-empty string; got ${JSON.stringify(raw)}`);
    }
    const rel = posix(raw);
    if (tracked.has(rel)) {
      out.add(rel);
      continue;
    }
    let matched = null;
    if (isGlob(rel)) {
      const re = strictGlob(rel);
      matched = all.filter((file) => re.test(file));
    } else {
      const full = path.resolve(workdir, rel);
      if (fs.existsSync(full) && fs.statSync(full).isDirectory()) {
        const prefix = rel === "." || rel === "./" ? "" : `${rel.replace(/\/+$/, "")}/`;
        matched = all.filter((file) => file.startsWith(prefix));
      }
    }
    if (matched === null) {
      out.add(rel);
    } else if (!matched.length) {
      throw new Error(`declared input matches no tracked files: ${rel}`);
    } else {
      matched.forEach((file) => out.add(file));
    }
  }
  return [...out].sort();
}

/**
 * Files covered by a digest: every tracked file except excluded ones, plus
 * every declared input. Declared inputs and `keep` files are never excluded.
 * @param {string} workdir
 * @param {{ inputs?: unknown[], exclude?: unknown, keep?: string[] }} spec
 * @returns {{ files: string[], tracked: Map<string, TreeEntry> }}
 */
function selectFiles(workdir, spec) {
  const exclude = spec.exclude == null ? [] : spec.exclude;
  if (!Array.isArray(exclude) || exclude.some((item) => typeof item !== "string" || !item)) {
    throw new InputError("exclude must be an array of glob strings");
  }
  const tracked = listTracked(workdir);
  const excluded = exclude.map((item) => strictGlob(item));
  const files = new Set(expandInputs(workdir, spec.inputs || [], tracked));
  for (const rel of spec.keep || []) {
    files.add(rel);
  }
  for (const rel of tracked.keys()) {
    if (rel.startsWith(".github/") || !excluded.some((re) => re.test(rel))) {
      files.add(rel);
    }
  }
  return { files: [...files].sort(), tracked };
}

/**
 * @param {Record<string, string>} blobs
 * @returns {string}
 */
function digestBlobs(blobs) {
  const hash = crypto.createHash("sha256");
  for (const rel of Object.keys(blobs).sort()) {
    hash.update(JSON.stringify([rel, blobs[rel]]));
    hash.update("\n");
  }
  return hash.digest("hex");
}

/**
 * @param {string} workdir
 * @param {{ inputs?: unknown[], exclude?: unknown, keep?: string[] }} spec
 */
function treeDigest(workdir, spec) {
  const { files, tracked } = selectFiles(workdir, spec);
  if (!files.length) {
    throw new Error("no tracked files to hash");
  }
  const blobs = hashFiles(workdir, files, tracked);
  return { digest: digestBlobs(blobs), blobs, count: files.length };
}

module.exports = { isGlob, strictGlob, listTracked, hashFiles, expandInputs, selectFiles, digestBlobs, treeDigest };
