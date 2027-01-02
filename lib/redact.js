"use strict";

const SECRET_RE =
  /(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|Bearer\s+[A-Za-z0-9._\-]+|x-access-token:[^@\s]+)/gi;

const MAX_LINE_LEN = 240;
const MAX_EXCERPT_LINES = 8;

/**
 * @param {unknown} text
 * @returns {string}
 */
function redact(text) {
  return String(text || "").replace(SECRET_RE, "[redacted]");
}

/**
 * @param {unknown} text
 * @returns {string}
 */
function clipLine(text) {
  const cleaned = redact(String(text || "").replace(/\r?\n$/, ""));
  if (cleaned.length > MAX_LINE_LEN) {
    return `${cleaned.slice(0, MAX_LINE_LEN - 3)}...`;
  }
  return cleaned;
}

/**
 * @param {unknown[] | null | undefined} lines
 * @returns {string[]}
 */
function clipExcerpt(lines) {
  return (lines || []).slice(0, MAX_EXCERPT_LINES).map(clipLine);
}

module.exports = { redact, clipLine, clipExcerpt, MAX_EXCERPT_LINES };
