"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const {
  parseNumber,
  median,
  requireLimits,
} = require("../actions/perf-gate/src/index");
const { parseNonNegativeInt, parseShell } = require("../lib/validate");

describe("perf-gate", () => {
  it("parses a trailing number or JSON median", () => {
    assert.equal(parseNumber("warmup\n12.5\n"), 12.5);
    assert.equal(parseNumber('{"median_ms": 9.25}'), 9.25);
  });

  it("computes a median", () => {
    assert.equal(median([3, 1, 2]), 2);
    assert.equal(median([4, 1, 2, 3]), 2.5);
  });

  it("fails closed when neither limit is set", () => {
    assert.throws(
      () => requireLimits("", ""),
      /set max-median-ms or max-ratio/,
    );
  });

  it("fails closed when a limit is not a number", () => {
    assert.throws(
      () => requireLimits("fast", ""),
      /max-median-ms is not a finite number: fast/,
    );
    assert.throws(
      () => requireLimits("10", "nope"),
      /max-ratio is not a finite number: nope/,
    );
  });

  it("accepts a single finite limit", () => {
    assert.deepEqual(requireLimits("12.5", ""), { maxMedian: 12.5, maxRatio: null });
    assert.deepEqual(requireLimits("", "1.25"), { maxMedian: null, maxRatio: 1.25 });
  });

  it("rejects a non-integer warmup and an unknown shell", () => {
    assert.throws(() => parseNonNegativeInt("fast", "warmup", 12), /warmup must be an integer >= 0/);
    assert.throws(() => parseShell("Pwsh"), /shell must be bash or pwsh/);
  });
});
