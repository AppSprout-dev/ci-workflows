"use strict";

/**
 * Minimal glob: ** matches across directories, * matches within a segment.
 * @param {string} pattern
 * @returns {RegExp}
 */
function globToRegExp(pattern) {
  const normalized = String(pattern || "").replace(/\\/g, "/");
  let out = "^";
  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized[i];
    if (ch === "*" && normalized[i + 1] === "*") {
      out += ".*";
      i += 1;
      if (normalized[i + 1] === "/") {
        i += 1;
      }
    } else if (ch === "*") {
      out += "[^/]*";
    } else if (ch === "?") {
      out += "[^/]";
    } else if ("+.^${}()|[]\\".includes(ch)) {
      out += `\\${ch}`;
    } else {
      out += ch;
    }
  }
  out += "$";
  return new RegExp(out);
}

/**
 * @param {string} relPath
 * @param {string[]} patterns
 * @returns {boolean}
 */
function matchesAny(relPath, patterns) {
  const value = String(relPath || "").replace(/\\/g, "/");
  return (patterns || []).some((pattern) => globToRegExp(pattern).test(value));
}

module.exports = { globToRegExp, matchesAny };
