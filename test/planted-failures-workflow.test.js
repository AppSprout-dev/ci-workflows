"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const workflow = fs.readFileSync(path.join(ROOT, ".github/workflows/planted-failures.yml"), "utf8");
const ci = fs.readFileSync(path.join(ROOT, ".github/workflows/ci.yml"), "utf8");
const nightly = fs.readFileSync(path.join(ROOT, ".github/workflows/planted-failures-nightly.yml"), "utf8");
const example = fs.readFileSync(path.join(ROOT, "examples/planted-failures.yml"), "utf8");
const readme = fs.readFileSync(path.join(ROOT, "README.md"), "utf8");

describe("planted-failures workflow", () => {
  it("defaults callers to one job and keeps the matrix opt-in", () => {
    assert.match(workflow, /parallel:[\s\S]*default: false/);
    assert.match(workflow, /planted-failures-serial:[\s\S]*if: inputs\.parallel != true/);
    assert.match(workflow, /catalog:[\s\S]*if: inputs\.parallel == true/);
    assert.match(workflow, /matrix:[\s\S]*plant: \$\{\{ fromJSON\(needs\.catalog\.outputs\.plants\) \}\}/);
    assert.match(ci, /parallel: true/);
    assert.match(nightly, /parallel: true/);
    assert.doesNotMatch(example, /^\s+parallel:\s*true/m);
  });

  it("documents the plant id charset and the 256-job matrix cap", () => {
    assert.match(readme, /\[A-Za-z0-9\._-\]/);
    assert.match(readme, /256/);
    assert.match(workflow, /256 plants/);
  });
});
