"use strict";

// Minimal YAML reader for this repository's workflow and action files.
// Anything outside the supported subset throws.

/**
 * @param {string} text
 * @returns {any}
 */
function scalar(text) {
  const raw = text.trim();
  if (raw.startsWith("'")) {
    const m = /^'((?:[^']|'')*)'\s*(?:#.*)?$/.exec(raw);
    if (!m) throw new Error(`unsupported YAML scalar: ${raw}`);
    return m[1].replace(/''/g, "'");
  }
  if (raw.startsWith('"')) {
    const m = /^("(?:[^"\\]|\\.)*")\s*(?:#.*)?$/.exec(raw);
    if (!m) throw new Error(`unsupported YAML scalar: ${raw}`);
    return JSON.parse(m[1]);
  }
  const value = raw.replace(/\s+#.*$/, "").trim();
  if (value.startsWith("[")) {
    if (!value.endsWith("]")) throw new Error(`unsupported YAML list: ${raw}`);
    const inner = value.slice(1, -1).trim();
    return inner ? inner.split(",").map(scalar) : [];
  }
  if (/^[{&*!|>]/.test(value)) throw new Error(`unsupported YAML scalar: ${raw}`);
  if (value === "true") return true;
  if (value === "false") return false;
  if (/^-?\d+$/.test(value)) return Number(value);
  return value;
}

/** @param {string} source */
function parseYaml(source) {
  const lines = source.split(/\r?\n/);
  let i = 0;
  const indentOf = (/** @type {string} */ line) => line.length - line.trimStart().length;
  const skip = () => {
    while (i < lines.length && (!lines[i].trim() || lines[i].trim().startsWith("#"))) i += 1;
  };

  /** @param {string} header @param {number} parent */
  function block(header, parent) {
    /** @type {string[]} */
    const body = [];
    let indent = -1;
    while (i < lines.length) {
      const line = lines[i];
      if (line.trim()) {
        const n = indentOf(line);
        if (n <= parent) break;
        if (indent < 0) indent = n;
        body.push(line.slice(indent));
      } else {
        body.push("");
      }
      i += 1;
    }
    while (body.length && !body[body.length - 1]) body.pop();
    const text = header.startsWith(">") ? body.join(" ") : body.join("\n");
    return header.includes("-") ? text : `${text}\n`;
  }

  /** @param {string} rest @param {number} indent */
  function value(rest, indent) {
    const v = rest.trim();
    if (/^[|>]-?$/.test(v)) return block(v, indent);
    if (v && !v.startsWith("#")) return scalar(v);
    skip();
    if (i < lines.length && indentOf(lines[i]) > indent) return node(indentOf(lines[i]));
    return "";
  }

  /** @param {Record<string, any>} out @param {string} content @param {number} indent */
  function entry(out, content, indent) {
    const m = /^([^\s:'"][^:]*?):(?:\s+(.*))?$/.exec(content);
    if (!m) throw new Error(`unsupported YAML line ${i}: ${content}`);
    if (Object.prototype.hasOwnProperty.call(out, m[1])) throw new Error(`duplicate YAML key ${m[1]}`);
    out[m[1]] = value(m[2] || "", indent);
  }

  /** @param {number} indent @returns {any} */
  function node(indent) {
    skip();
    if (lines[i].trimStart().startsWith("- ")) {
      /** @type {any[]} */
      const list = [];
      for (skip(); i < lines.length && indentOf(lines[i]) === indent && lines[i].trimStart().startsWith("- "); skip()) {
        const content = lines[i].trim().slice(2);
        i += 1;
        if (/^[A-Za-z_][\w-]*:(\s|$)/.test(content)) {
          /** @type {Record<string, any>} */
          const item = {};
          entry(item, content, indent + 2);
          for (skip(); i < lines.length && indentOf(lines[i]) === indent + 2; skip()) {
            entry(item, lines[i++].trim(), indent + 2);
          }
          list.push(item);
        } else {
          list.push(scalar(content));
        }
      }
      return list;
    }
    /** @type {Record<string, any>} */
    const map = {};
    for (skip(); i < lines.length && indentOf(lines[i]) === indent; skip()) {
      entry(map, lines[i++].trim(), indent);
    }
    return map;
  }

  const doc = node(0);
  skip();
  if (i < lines.length) throw new Error(`unsupported YAML at line ${i + 1}: ${lines[i]}`);
  return doc;
}

module.exports = { parseYaml };
