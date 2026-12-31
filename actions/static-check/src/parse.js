"use strict";

const path = require("node:path");

/**
 * @typedef {{ tool: string, rule: string, severity: string, file: string, line: number, column: number, message: string, baseline: boolean, kind: "type" | "lint" | "rule" }} Finding
 */

/**
 * @param {string} workdir
 * @param {string} filePath
 * @returns {string}
 */
function relativeFile(workdir, filePath) {
  const resolved = path.resolve(workdir, filePath);
  const rel = path.relative(workdir, resolved);
  return (rel || filePath).replace(/\\/g, "/");
}

/**
 * @param {string} text
 * @returns {unknown}
 */
function parseJson(text) {
  const trimmed = String(text || "").trim();
  if (!trimmed) {
    return [];
  }
  return JSON.parse(trimmed);
}

/**
 * @param {string} stdout
 * @param {string} workdir
 * @returns {Finding[]}
 */
function parseTy(stdout, workdir) {
  const rows = parseJson(stdout);
  if (!Array.isArray(rows)) {
    throw new Error("ty output is not a JSON array");
  }
  return rows.map((row) => {
    const item = /** @type {{ check_name?: string, description?: string, severity?: string, location?: { path?: string, positions?: { begin?: { line?: number, column?: number } } } }} */ (
      row
    );
    const begin = (((item.location || {}).positions || {}).begin) || {};
    return {
      tool: "ty",
      rule: String(item.check_name || "ty"),
      severity: "error",
      file: relativeFile(workdir, String((item.location || {}).path || "")),
      line: Number(begin.line || 1),
      column: Number(begin.column || 1),
      message: String(item.description || item.check_name || "ty finding"),
      baseline: false,
      kind: "type",
    };
  });
}

/**
 * @param {string} stdout
 * @param {string} workdir
 * @returns {Finding[]}
 */
function parseRuff(stdout, workdir) {
  const rows = parseJson(stdout);
  if (!Array.isArray(rows)) {
    throw new Error("ruff output is not a JSON array");
  }
  return rows.map((row) => {
    const item = /** @type {{ code?: string, name?: string, message?: string, filename?: string, location?: { row?: number, column?: number }, severity?: string }} */ (
      row
    );
    return {
      tool: "ruff",
      rule: String(item.code || item.name || "ruff"),
      severity: String(item.severity || "error"),
      file: relativeFile(workdir, String(item.filename || "")),
      line: Number((item.location || {}).row || 1),
      column: Number((item.location || {}).column || 1),
      message: String(item.message || item.name || "ruff finding"),
      baseline: false,
      kind: "lint",
    };
  });
}

/**
 * @param {string} stdout
 * @param {string} workdir
 * @returns {Finding[]}
 */
function parseAstGrep(stdout, workdir) {
  const rows = parseJson(stdout);
  if (!Array.isArray(rows)) {
    throw new Error("ast-grep output is not a JSON array");
  }
  return rows.map((row) => {
    const item = /** @type {{ ruleId?: string, message?: string, severity?: string, file?: string, range?: { start?: { line?: number, column?: number } } }} */ (
      row
    );
    const start = (item.range || {}).start || {};
    return {
      tool: "ast-grep",
      rule: String(item.ruleId || "ast-grep"),
      severity: String(item.severity || "error"),
      file: relativeFile(workdir, String(item.file || "")),
      line: Number(start.line || 0) + 1,
      column: Number(start.column || 0) + 1,
      message: String(item.message || item.ruleId || "ast-grep finding"),
      baseline: false,
      kind: "rule",
    };
  });
}

/**
 * @param {string} stdout
 * @param {string} stderr
 * @param {string} workdir
 * @returns {Finding[]}
 */
function parseTsc(stdout, stderr, workdir) {
  const text = `${stdout || ""}\n${stderr || ""}`;
  /** @type {Finding[]} */
  const findings = [];
  const pattern = /^(.+)\((\d+),(\d+)\):\s+(error|warning)\s+(TS\d+):\s+(.*)$/;
  for (const line of text.split(/\r?\n/)) {
    const match = pattern.exec(line.trim());
    if (!match) {
      continue;
    }
    findings.push({
      tool: "tsc",
      rule: match[5],
      severity: match[4] === "warning" ? "warning" : "error",
      file: relativeFile(workdir, match[1]),
      line: Number(match[2]),
      column: Number(match[3]),
      message: match[6],
      baseline: false,
      kind: "type",
    });
  }
  return findings;
}

module.exports = { parseTy, parseRuff, parseAstGrep, parseTsc, relativeFile };
