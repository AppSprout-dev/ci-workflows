"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { checkConfirm } = require("../actions/paid-guard/src/index");

describe("paid-guard", () => {
  it("denies the default and any value other than APPROVED", () => {
    assert.equal(checkConfirm("DENIED"), false);
    assert.equal(checkConfirm(""), false);
    assert.equal(checkConfirm("approved"), false);
    assert.equal(checkConfirm("APPROVED "), false);
  });

  it("allows only the exact APPROVED token", () => {
    assert.equal(checkConfirm("APPROVED"), true);
  });
});
