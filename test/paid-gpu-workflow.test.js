"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

describe("paid-gpu workflow", () => {
  it("exits before caller checkout unless confirm_paid_run is APPROVED", () => {
    const text = fs.readFileSync(
      path.join(__dirname, "..", ".github", "workflows", "paid-gpu.yml"),
      "utf8",
    );
    const guardUnix = text.indexOf("Fail closed unless confirm_paid_run is APPROVED (Unix)");
    const guardWin = text.indexOf("Fail closed unless confirm_paid_run is APPROVED (Windows)");
    const callerCheckout = text.indexOf("persist-credentials: false");
    assert.ok(guardUnix > 0);
    assert.ok(guardWin > 0);
    assert.ok(callerCheckout > guardUnix);
    assert.ok(callerCheckout > guardWin);
    assert.match(text, /default: DENIED/);
    assert.match(text, /CONFIRM_PAID_RUN.*APPROVED/s);
    const validate = text.indexOf("Validate inputs");
    assert.ok(validate > callerCheckout);
  });
});
