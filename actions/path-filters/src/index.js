"use strict";

const core = require("../../../lib/action");
const { errorMessage } = require("../../../lib/errors");

const DEFAULT_FORCE_PATHS =
  '[".github/**","**/*.lock","**/package-lock.json","**/Cargo.toml","**/package.json","**/pyproject.toml","**/*.csproj","**/*.sln"]';
const DEFAULT_DOCS_PATHS =
  '["**/*.md","docs/**","LICENSE","LICENSE.*",".gitignore"]';

/**
 * @param {unknown} raw
 * @param {string} label
 * @returns {string[]}
 */
function parseList(raw, label) {
  const text = String(raw || "").trim();
  if (!text) {
    return [];
  }
  let value;
  try {
    value = JSON.parse(text);
  } catch (err) {
    throw new Error(`${label} must be a JSON array of strings: ${errorMessage(err)}`);
  }
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new Error(`${label} must be a JSON array of strings`);
  }
  return /** @type {string[]} */ (value);
}

/**
 * @param {string[]} forcePaths
 * @param {string[]} docsPaths
 * @returns {string}
 */
function toYaml(forcePaths, docsPaths) {
  const lines = ["code:"];
  for (const pattern of forcePaths) {
    lines.push(`  - ${JSON.stringify(pattern)}`);
  }
  lines.push("docs:");
  for (const pattern of docsPaths) {
    lines.push(`  - ${JSON.stringify(pattern)}`);
  }
  // `other` is `**` plus a `!` exclusion for every docs path. dorny/paths-filter
  // must run with predicate-quantifier: some-with-excludes. The default `some`
  // treats `**` as a match for every file, so exclusions never apply.
  lines.push("other:");
  lines.push(`  - ${JSON.stringify("**")}`);
  for (const pattern of docsPaths) {
    lines.push(`  - ${JSON.stringify(`!${pattern}`)}`);
  }
  return `${lines.join("\n")}\n`;
}

async function run() {
  const forcePaths = parseList(
    core.getInput("force-full-ci-paths") || DEFAULT_FORCE_PATHS,
    "force-full-ci-paths",
  );
  const docsPaths = parseList(
    core.getInput("docs-paths") || DEFAULT_DOCS_PATHS,
    "docs-paths",
  );
  const yaml = toYaml(forcePaths, docsPaths);
  core.setOutput("filters", yaml);
  core.info(yaml);
}

if (require.main === module) {
  run().catch((err) => core.setFailed(errorMessage(err)));
}

module.exports = {
  parseList,
  toYaml,
  DEFAULT_FORCE_PATHS,
  DEFAULT_DOCS_PATHS,
};
