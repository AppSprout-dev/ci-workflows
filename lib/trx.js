"use strict";

const { stripBom } = require("./junit");

/**
 * @param {string} tag
 * @param {string} name
 * @returns {string}
 */
function attr(tag, name) {
  const match = tag.match(new RegExp(`(?:^|\\s)${name}\\s*=\\s*"([^"]*)"`, "i"));
  if (match) {
    return match[1];
  }
  const single = tag.match(new RegExp(`(?:^|\\s)${name}\\s*=\\s*'([^']*)'`, "i"));
  return single ? single[1] : "";
}

/**
 * @param {unknown} value
 * @returns {number | null}
 */
function parseCount(value) {
  const text = String(value || "").trim();
  if (!text || !/^[0-9]+$/.test(text)) {
    return null;
  }
  return Number(text);
}

/**
 * @param {unknown} xml
 * @returns {{ status: "counted" | "error", executed: number | null, skipped: number | null, failed: number | null, message: string }}
 */
function parseTrxCounts(xml) {
  const text = stripBom(xml);
  if (!String(text).trim()) {
    return { status: "error", executed: null, skipped: null, failed: null, message: "TRX file is empty" };
  }
  const counters = text.match(/<Counters\b([^>]*)\/?>/i);
  if (!counters) {
    return { status: "error", executed: null, skipped: null, failed: null, message: "TRX file has no Counters element" };
  }
  const total = parseCount(attr(counters[1], "total"));
  const executedAttr = parseCount(attr(counters[1], "executed"));
  const passed = parseCount(attr(counters[1], "passed")) || 0;
  const failed = ["failed", "error", "timeout", "aborted"].reduce(
    (sum, name) => sum + (parseCount(attr(counters[1], name)) || 0),
    0,
  );
  const notExecuted = parseCount(attr(counters[1], "notExecuted")) || 0;
  if (total == null && executedAttr == null) {
    return { status: "error", executed: null, skipped: null, failed: null, message: "TRX Counters are missing total and executed" };
  }
  const executed = executedAttr != null ? executedAttr : passed + failed;
  const skipped = notExecuted;
  if (total != null && executed > total) {
    return {
      status: "error",
      executed: null,
      skipped: null,
      failed: null,
      message: "TRX executed count is larger than total",
    };
  }
  return {
    status: "counted",
    executed,
    skipped,
    failed,
    message: "trx Counters",
  };
}

module.exports = { parseTrxCounts };
