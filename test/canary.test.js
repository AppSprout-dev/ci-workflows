"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");

describe("canary", () => {
  it("adds", () => {
    assert.equal(1 + 2, 3);
  });
});
