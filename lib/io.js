"use strict";

const fs = require("node:fs");
const path = require("node:path");

/**
 * @param {string} filePath
 * @param {unknown} fallback
 * @returns {unknown}
 */
function readJson(filePath, fallback) {
  if (!filePath || !fs.existsSync(filePath)) {
    return fallback;
  }
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

/**
 * @param {string} filePath
 * @param {unknown} value
 */
function writeJson(filePath, value) {
  fs.mkdirSync(path.dirname(path.resolve(filePath)), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

/**
 * @param {string} dir
 * @param {(full: string) => boolean} [predicate]
 * @returns {string[]}
 */
function walkFiles(dir, predicate) {
  /** @type {string[]} */
  const out = [];
  if (!dir || !fs.existsSync(dir)) {
    return out;
  }
  /**
   * @param {string} current
   */
  const walk = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (!predicate || predicate(full)) {
        out.push(full);
      }
    }
  };
  walk(dir);
  return out.sort();
}

module.exports = { readJson, writeJson, walkFiles };
