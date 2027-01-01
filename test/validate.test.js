"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const {
  parseBoolean,
  parseShell,
  parseToolchains,
  parseRunsOn,
  parseTrueFalse,
  parseNonNegativeInt,
  parsePositiveInt,
  parseZeroWorkGuard,
  parseTestSelect,
  parseResultReuse,
} = require("../lib/validate");

describe("input validation", () => {
  it("accepts documented booleans and aliases", () => {
    for (const value of ["true", "TRUE", "1", "yes", "on", " true "]) {
      assert.equal(parseBoolean(value, "fail-closed"), true);
    }
    for (const value of ["false", "FALSE", "0", "no", "off", ""]) {
      assert.equal(parseBoolean(value, "fail-closed", { defaultValue: false }), false);
    }
  });

  it("rejects a misspelled boolean instead of treating it as false", () => {
    assert.throws(() => parseBoolean("ture", "fail-closed"), /fail-closed must be true or false/);
    assert.throws(() => parseBoolean("ture", "rust"), /rust must be true or false/);
  });

  it("accepts bash and pwsh and rejects every other shell", () => {
    assert.equal(parseShell("bash"), "bash");
    assert.equal(parseShell("pwsh"), "pwsh");
    assert.equal(parseShell(""), "bash");
    assert.throws(() => parseShell("powershell"), /shell must be bash or pwsh/);
    assert.throws(() => parseShell("Pwsh"), /shell must be bash or pwsh/);
  });

  it("parses toolchains exactly and rejects unknown or substring names", () => {
    assert.deepEqual(parseToolchains(""), []);
    assert.deepEqual(parseToolchains("rust,python-uv"), ["rust", "python-uv"]);
    assert.throws(() => parseToolchains("python"), /unknown name "python"/);
    assert.throws(() => parseToolchains("trust"), /unknown name "trust"/);
    assert.throws(() => parseToolchains("Rust"), /unknown name "Rust"/);
  });

  it("requires runs-on to be a non-empty array of non-empty strings when set", () => {
    assert.equal(parseRunsOn(""), null);
    assert.deepEqual(parseRunsOn('["ubuntu-latest"]'), ["ubuntu-latest"]);
    assert.throws(() => parseRunsOn("ubuntu-latest"), /JSON array/);
    assert.throws(() => parseRunsOn("[]"), /non-empty JSON array/);
    assert.throws(() => parseRunsOn('[""]'), /non-empty strings/);
    assert.throws(() => parseRunsOn("[1]"), /non-empty strings/);
    assert.equal(parseRunsOn("", "light-runs-on"), null);
    assert.deepEqual(parseRunsOn('["ubuntu-latest"]', "light-runs-on"), ["ubuntu-latest"]);
    assert.throws(() => parseRunsOn("[]", "light-runs-on"), /light-runs-on must be a non-empty JSON array/);
  });

  it("accepts only true or false for path-decide flags", () => {
    assert.equal(parseTrueFalse("true", "code-changed"), true);
    assert.equal(parseTrueFalse("false", "docs-changed"), false);
    assert.equal(parseTrueFalse("", "other-changed"), false);
    assert.throws(() => parseTrueFalse("TRUE", "code-changed"), /code-changed must be true or false/);
    assert.throws(() => parseTrueFalse("yes", "docs-changed"), /docs-changed must be true or false/);
  });

  it("requires warmup to be an integer of 0 or more", () => {
    assert.equal(parseNonNegativeInt("0", "warmup", 12), 0);
    assert.equal(parseNonNegativeInt("12", "warmup", 12), 12);
    assert.equal(parseNonNegativeInt("", "warmup", 12), 12);
    assert.throws(() => parseNonNegativeInt("nope", "warmup", 12), /warmup must be an integer >= 0/);
    assert.throws(() => parseNonNegativeInt("-1", "warmup", 12), /warmup must be an integer >= 0/);
    assert.throws(() => parseNonNegativeInt("1.5", "warmup", 12), /warmup must be an integer >= 0/);
  });

  it("accepts only off, report, or enforce for zero-work-guard", () => {
    assert.equal(parseZeroWorkGuard(""), "off");
    assert.equal(parseZeroWorkGuard("report"), "report");
    assert.equal(parseZeroWorkGuard("enforce"), "enforce");
    assert.throws(() => parseZeroWorkGuard("on"), /zero-work-guard must be off, enforce, or report/);
  });

  it("accepts only off, report, or enforce for test-select and result-reuse", () => {
    assert.equal(parseTestSelect(""), "off");
    assert.equal(parseTestSelect("report"), "report");
    assert.equal(parseTestSelect("enforce"), "enforce");
    assert.throws(() => parseTestSelect("on"), /test-select must be off, enforce, or report/);
    assert.equal(parseResultReuse(""), "off");
    assert.equal(parseResultReuse("report"), "report");
    assert.equal(parseResultReuse("enforce"), "enforce");
    assert.throws(() => parseResultReuse("shadow"), /result-reuse must be off, enforce, or report/);
  });

  it("keeps repeats as an integer of 1 or more", () => {
    assert.equal(parsePositiveInt("200", "repeats", 200), 200);
    assert.throws(() => parsePositiveInt("0", "repeats", 200), /repeats must be an integer >= 1/);
  });
});
