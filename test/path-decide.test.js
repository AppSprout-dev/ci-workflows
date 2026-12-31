"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { decide } = require("../actions/path-decide/src/index");
const { parseTrueFalse } = require("../lib/validate");
const {
  parseList,
  toYaml,
  DEFAULT_FORCE_PATHS,
  DEFAULT_DOCS_PATHS,
} = require("../actions/path-filters/src/index");
const {
  SOME,
  SOME_WITH_EXCLUDES,
  classifyFiles,
  parseFilterYaml,
} = require("./dorny-match");

const defaultFilters = parseFilterYaml(
  toYaml(
    parseList(DEFAULT_FORCE_PATHS, "force"),
    parseList(DEFAULT_DOCS_PATHS, "docs"),
  ),
);

function decideFiles(files, quantifier = SOME_WITH_EXCLUDES) {
  return decide({
    eventName: "pull_request",
    labels: [],
    ...classifyFiles(files, defaultFilters, quantifier),
  });
}

describe("path-decide", () => {
  it("runs full CI on push", () => {
    const result = decide({
      eventName: "push",
      codeChanged: false,
      docsChanged: true,
      otherChanged: false,
      labels: [],
    });
    assert.equal(result.runHeavy, true);
    assert.equal(result.docsOnly, false);
  });

  it("honors docs-only on a merge_group the same way as a pull request", () => {
    const result = decide({
      eventName: "merge_group",
      codeChanged: false,
      docsChanged: true,
      otherChanged: false,
      labels: [],
    });
    assert.equal(result.runHeavy, false);
    assert.equal(result.docsOnly, true);
  });

  it("honors docs-only when every changed file matches docs-paths", () => {
    const result = decide({
      eventName: "pull_request",
      codeChanged: false,
      docsChanged: true,
      otherChanged: false,
      labels: [],
    });
    assert.equal(result.runHeavy, false);
    assert.equal(result.docsOnly, true);
  });

  it("does not let a docs-only label skip checks", () => {
    const result = decide({
      eventName: "pull_request",
      codeChanged: false,
      docsChanged: false,
      otherChanged: true,
      labels: ["docs-only"],
    });
    assert.equal(result.runHeavy, true);
    assert.equal(result.docsOnly, false);
  });

  it("lets force-full-ci win over a docs-only change list", () => {
    const result = decide({
      eventName: "pull_request",
      codeChanged: false,
      docsChanged: true,
      otherChanged: false,
      labels: ["force-full-ci"],
    });
    assert.equal(result.runHeavy, true);
  });

  it("rejects a non-boolean path-filter flag instead of classifying docs-only", () => {
    assert.throws(() => parseTrueFalse("TRUE", "code-changed"), /code-changed must be true or false/);
    assert.throws(() => parseTrueFalse("yes", "other-changed"), /other-changed must be true or false/);
  });

  it("fails closed on an empty or unknown change list", () => {
    const result = decide({
      eventName: "pull_request",
      codeChanged: false,
      docsChanged: false,
      otherChanged: false,
      labels: [],
    });
    assert.equal(result.runHeavy, true);
    assert.equal(result.docsOnly, false);
  });
});

describe("dorny path matching", () => {
  it("treats README.md alone as docs-only with the default filters", () => {
    const result = decideFiles(["README.md"]);
    assert.equal(result.runHeavy, false);
    assert.equal(result.docsOnly, true);
  });

  it("treats CHANGELOG.md alone as docs-only with the default filters", () => {
    const result = decideFiles(["CHANGELOG.md"]);
    assert.equal(result.runHeavy, false);
    assert.equal(result.docsOnly, true);
  });

  it("treats docs/** alone as docs-only with the default filters", () => {
    const result = decideFiles(["docs/guide.md"]);
    assert.equal(result.runHeavy, false);
    assert.equal(result.docsOnly, true);
  });

  it("runs full CI for source plus README.md with the default filters", () => {
    const result = decideFiles(["src/lib.rs", "README.md"]);
    assert.equal(result.runHeavy, true);
    assert.equal(result.docsOnly, false);
  });

  it("runs full CI for source plus docs/** with the default filters", () => {
    const result = decideFiles(["src/lib.rs", "docs/guide.md"]);
    assert.equal(result.runHeavy, true);
    assert.equal(result.docsOnly, false);
  });

  it("runs full CI for an empty change list", () => {
    const result = decideFiles([]);
    assert.equal(result.runHeavy, true);
    assert.equal(result.docsOnly, false);
  });

  it("shows why the default some quantifier never skips a README-only change", () => {
    const broken = classifyFiles(["README.md"], defaultFilters, SOME);
    assert.equal(broken.docsChanged, true);
    assert.equal(broken.otherChanged, true);
    const fixed = classifyFiles(["README.md"], defaultFilters, SOME_WITH_EXCLUDES);
    assert.equal(fixed.docsChanged, true);
    assert.equal(fixed.otherChanged, false);
  });
});

describe("path-filters", () => {
  it("builds paths-filter YAML including a non-docs exclusion filter", () => {
    const yaml = toYaml(parseList('["src/**"]', "force"), parseList('["**/*.md"]', "docs"));
    assert.match(yaml, /code:/);
    assert.match(yaml, /"src\/\*\*"/);
    assert.match(yaml, /docs:/);
    assert.match(yaml, /other:/);
    assert.match(yaml, /"\*\*"/);
    assert.match(yaml, /"!\*\*\/\*\.md"/);
  });
});
