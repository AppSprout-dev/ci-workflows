"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const {
  mainBroke,
  pullNumbersFromQueueRef,
  recordFromInput,
  summaryMarkdown,
} = require("../tools/record-main-merge");

describe("record-main-merge", () => {
  it("skips events that are not a push to main", () => {
    const record = recordFromInput({
      eventName: "pull_request",
      ref: "refs/pull/1/merge",
      needs: { lint: { result: "success" } },
    });
    assert.equal(record.recorded, false);
  });

  it("records a clean main push and the associated pull requests", () => {
    const record = recordFromInput({
      eventName: "push",
      ref: "refs/heads/main",
      sha: "abc",
      runId: "9",
      needs: { lint: { result: "success" }, "ci-gate": { result: "success" } },
      pulls: [{ number: 12 }, { number: 13 }],
    });
    assert.equal(record.recorded, true);
    assert.equal(record.main_broke, false);
    assert.equal(record.batch_size, 2);
    assert.deepEqual(record.pull_numbers, [12, 13]);
    assert.match(summaryMarkdown(record), /result: clean/);
  });

  it("records that main broke when any needed job is not success", () => {
    assert.equal(mainBroke({ lint: { result: "failure" } }), true);
    assert.equal(mainBroke({ lint: { result: "skipped" } }), true);
    assert.equal(mainBroke({}), true);
    const record = recordFromInput({
      eventName: "push",
      ref: "refs/heads/main",
      needs: { lint: { result: "failure" } },
      pulls: [{ number: 4 }],
    });
    assert.equal(record.main_broke, true);
    assert.equal(record.result, "broke");
  });

  it("is idempotent for the same inputs", () => {
    const input = {
      eventName: "push",
      ref: "refs/heads/main",
      sha: "def",
      runId: "3",
      needs: { lint: { result: "success" } },
      pulls: [{ number: 8 }],
    };
    assert.deepEqual(recordFromInput(input), recordFromInput(input));
  });

  it("reads pull request numbers from a merge-queue ref", () => {
    assert.deepEqual(
      pullNumbersFromQueueRef("refs/heads/gh-readonly-queue/main/pr-12-abcdef"),
      [12],
    );
  });
});
