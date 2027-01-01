"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { parseJunit, parseJunitCounts } = require("../lib/junit");
const { parseTrxCounts } = require("../lib/trx");
const { parseCargoCounts, parsePytestCounts } = require("../lib/runner-output");
const { readWorkCount, parseCallerFile, parseWorkCountFile } = require("../lib/counts");

const FIXTURES = path.join(__dirname, "fixtures", "counts");

/**
 * @param {string} name
 * @returns {string}
 */
function fixture(name) {
  return fs.readFileSync(path.join(FIXTURES, name), "utf8");
}

describe("count readers", () => {
  it("reads JUnit tests minus skipped as executed", () => {
    const counts = parseJunitCounts(fixture("junit-pass.xml"));
    assert.equal(counts.status, "counted");
    assert.equal(counts.executed, 4);
    assert.equal(counts.skipped, 1);
    assert.equal(counts.failed, 0);
  });

  it("treats a zero-test JUnit file as counted zero work", () => {
    const counts = parseJunitCounts(fixture("junit-zero.xml"));
    assert.equal(counts.status, "counted");
    assert.equal(counts.executed, 0);
  });

  it("treats an all-skipped JUnit run as zero executed", () => {
    const counts = parseJunitCounts(fixture("junit-all-skipped.xml"));
    assert.equal(counts.status, "counted");
    assert.equal(counts.executed, 0);
    assert.equal(counts.skipped, 2);
  });

  it("fails closed on malformed JUnit", () => {
    const counts = parseJunitCounts(fixture("junit-malformed.xml"));
    assert.equal(counts.status, "error");
    assert.equal(counts.executed, null);
  });

  it("reads UTF-8 BOM JUnit counts", () => {
    const counts = parseJunitCounts(fixture("junit-bom.xml"));
    assert.equal(counts.status, "counted");
    assert.equal(counts.executed, 3);
    assert.equal(counts.failed, 1);
  });

  it("sums nested JUnit suites without using a missing testsuites total", () => {
    const counts = parseJunitCounts(fixture("junit-nested.xml"));
    assert.equal(counts.status, "counted");
    assert.equal(counts.executed, 2);
    assert.equal(counts.skipped, 1);
  });

  it("keeps existing JUnit failure parsing unchanged", () => {
    const xml = `<?xml version="1.0"?>
      <testsuite>
        <testcase classname="tests.test_hello" name="test_adds">
          <failure message="AssertionError: 3 != 4" expected="4" actual="3">AssertionError: 3 != 4</failure>
        </testcase>
      </testsuite>`;
    const failures = parseJunit(xml);
    assert.equal(failures.length, 1);
    assert.equal(failures[0].test_id, "tests.test_hello::test_adds");
    assert.equal(failures[0].expected, "4");
    assert.equal(failures[0].actual, "3");
  });

  it("reads TRX executed and notExecuted counts", () => {
    const counts = parseTrxCounts(fixture("trx-pass.trx"));
    assert.equal(counts.status, "counted");
    assert.equal(counts.executed, 3);
    assert.equal(counts.skipped, 1);
  });

  it("treats a zero-test TRX file as counted zero work", () => {
    const counts = parseTrxCounts(fixture("trx-zero.trx"));
    assert.equal(counts.status, "counted");
    assert.equal(counts.executed, 0);
  });

  it("fails closed on malformed TRX", () => {
    const counts = parseTrxCounts(fixture("trx-malformed.trx"));
    assert.equal(counts.status, "error");
  });

  it("fails closed when TRX executed is larger than total", () => {
    const counts = parseTrxCounts(
      '<TestRun><ResultSummary><Counters total="1" executed="2" passed="2" failed="0" notExecuted="0" /></ResultSummary></TestRun>',
    );
    assert.equal(counts.status, "error");
    assert.match(counts.message, /larger than total/);
  });

  it("sums cargo test result lines and treats ignored as skipped", () => {
    const counts = parseCargoCounts(fixture("cargo-pass.txt"));
    assert.equal(counts.status, "counted");
    assert.equal(counts.executed, 3);
    assert.equal(counts.skipped, 1);
  });

  it("treats cargo zero tests as counted zero work", () => {
    const counts = parseCargoCounts(fixture("cargo-zero.txt"));
    assert.equal(counts.status, "counted");
    assert.equal(counts.executed, 0);
  });

  it("does not treat cargo --list output as executed tests", () => {
    const counts = parseCargoCounts(fixture("cargo-list.txt"));
    assert.equal(counts.status, "no-report");
  });

  it("sums cargo libtest summaries across binaries and counts a failed run", () => {
    const counts = parseCargoCounts(fixture("cargo-failed.txt"));
    assert.equal(counts.status, "counted");
    assert.equal(counts.executed, 2);
    assert.equal(counts.failed, 1);
  });

  it("reads cargo-nextest JUnit as executed tests", () => {
    const counts = parseJunitCounts(fixture("nextest-pass.xml"));
    assert.equal(counts.status, "counted");
    assert.equal(counts.executed, 3);
    assert.equal(counts.failed, 1);
  });

  it("treats a zero-test cargo-nextest JUnit file as counted zero work", () => {
    const counts = parseJunitCounts(fixture("nextest-zero.xml"));
    assert.equal(counts.status, "counted");
    assert.equal(counts.executed, 0);
  });

  it("counts cargo runner output when JUnit is absent", () => {
    const counts = readWorkCount({
      job: "test",
      junitPath: path.join(FIXTURES, "missing.xml"),
      runnerOutputPath: path.join(FIXTURES, "cargo-pass.txt"),
    });
    assert.equal(counts.source, "runner-output");
    assert.equal(counts.status, "counted");
    assert.equal(counts.executed, 3);
  });

  it("prefers cargo-nextest JUnit over cargo libtest output", () => {
    const counts = readWorkCount({
      job: "test",
      junitPath: path.join(FIXTURES, "nextest-pass.xml"),
      runnerOutputPath: path.join(FIXTURES, "cargo-zero.txt"),
    });
    assert.equal(counts.source, "junit");
    assert.equal(counts.executed, 3);
  });

  it("treats pytest collecting nothing as zero executed", () => {
    const counts = parsePytestCounts(fixture("pytest-zero.txt"));
    assert.equal(counts.status, "counted");
    assert.equal(counts.executed, 0);
  });

  it("reads a caller file executed count", () => {
    const counts = parseCallerFile(fixture("caller-executed.json"), "custom");
    assert.equal(counts.status, "counted");
    assert.equal(counts.source, "caller-file");
    assert.equal(counts.executed, 7);
  });

  it("fails closed on a malformed caller file", () => {
    const counts = parseCallerFile(fixture("caller-malformed.json"), "custom");
    assert.equal(counts.status, "error");
  });

  it("reports no-report when every source file is missing", () => {
    const counts = readWorkCount({
      job: "test",
      junitPath: path.join(FIXTURES, "missing.xml"),
      trxPath: path.join(FIXTURES, "missing.trx"),
      runnerOutputPath: path.join(FIXTURES, "missing.txt"),
      callerPath: path.join(FIXTURES, "missing.json"),
    });
    assert.equal(counts.status, "no-report");
    assert.equal(counts.source, "none");
  });

  it("prefers JUnit over a caller file", () => {
    const counts = readWorkCount({
      job: "test",
      junitPath: path.join(FIXTURES, "junit-pass.xml"),
      callerPath: path.join(FIXTURES, "caller-executed.json"),
    });
    assert.equal(counts.source, "junit");
    assert.equal(counts.executed, 4);
  });

  it("fails closed on a malformed work-count artifact", () => {
    const counts = parseWorkCountFile("{", "test");
    assert.equal(counts.status, "error");
  });
});
