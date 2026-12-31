"use strict";

// Mirrors dorny/paths-filter at ceb8a2b8f2d89434be7ff52d3de7ec3738c5cc9d (v4.0.3).
// That commit bundles picomatch 2.3.1 and compiles every pattern with { dot: true }.
const picomatch = require("picomatch");

const MATCH_OPTIONS = { dot: true };
const SOME = "some";
const SOME_WITH_EXCLUDES = "some-with-excludes";

function compile(pattern) {
  return picomatch(pattern, MATCH_OPTIONS, true);
}

function matchFilter(filename, patterns, quantifier) {
  const matchers = patterns.map(compile);
  if (quantifier === SOME_WITH_EXCLUDES) {
    const includes = matchers.filter((matcher) => !matcher.state.negated);
    const excludes = matchers.filter((matcher) => matcher.state.negated);
    if (excludes.some((matcher) => !matcher(filename))) {
      return false;
    }
    return includes.some((matcher) => matcher(filename));
  }
  if (quantifier === SOME) {
    return matchers.some((matcher) => matcher(filename));
  }
  throw new Error(`unsupported predicate quantifier: ${quantifier}`);
}

function parseFilterYaml(yaml) {
  const filters = {};
  let current = null;
  for (const line of String(yaml).split("\n")) {
    if (!line.trim()) {
      continue;
    }
    const header = line.match(/^([A-Za-z0-9_-]+):$/);
    if (header) {
      current = header[1];
      filters[current] = [];
      continue;
    }
    const item = line.match(/^  - (".*")$/);
    if (!current || !item) {
      throw new Error(`unsupported filter YAML line: ${line}`);
    }
    filters[current].push(JSON.parse(item[1]));
  }
  return filters;
}

function classifyFiles(files, filters, quantifier = SOME_WITH_EXCLUDES) {
  const changed = Array.isArray(files) ? files.filter(Boolean) : [];
  const matched = (name) =>
    changed.some((file) => matchFilter(file, filters[name] || [], quantifier));
  return {
    codeChanged: matched("code"),
    docsChanged: matched("docs"),
    otherChanged: matched("other"),
  };
}

module.exports = {
  MATCH_OPTIONS,
  SOME,
  SOME_WITH_EXCLUDES,
  matchFilter,
  parseFilterYaml,
  classifyFiles,
};
