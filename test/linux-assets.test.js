"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const path = require("node:path");
const tools = require("../actions/static-check/defaults/tools.json");
const { platformKeyFor } = require("../actions/static-check/src/tools");
const { actionlintAsset, shellcheckAsset, linuxReleaseArch } = require("../lib/linux-assets");

const ROOT = path.resolve(__dirname, "..");

describe("linux arm64 binary selection", () => {
  it("selects linux-arm64 pinned tools and fails closed on an unknown arch", () => {
    assert.equal(platformKeyFor("linux", "arm64"), "linux-arm64");
    assert.equal(platformKeyFor("linux", "x64"), "linux-x64");
    assert.throws(() => platformKeyFor("linux", "ia32"), /unsupported architecture/);
    for (const name of ["ty", "ruff", "ast-grep"]) {
      const asset = tools[name].assets["linux-arm64"];
      assert.ok(asset, `${name} is missing linux-arm64`);
      assert.match(asset.url, /aarch64/);
      assert.equal(Boolean(tools[name].assets["linux-x64"]), true);
    }
  });

  it("selects actionlint and shellcheck arm64 assets and fails closed otherwise", () => {
    assert.equal(linuxReleaseArch("aarch64"), "arm64");
    assert.equal(linuxReleaseArch("x86_64"), "amd64");
    assert.match(actionlintAsset("aarch64").url, /linux_arm64\.tar\.gz$/);
    assert.match(actionlintAsset("x86_64").url, /linux_amd64\.tar\.gz$/);
    assert.match(shellcheckAsset("arm64").url, /linux\.aarch64\.tar\.xz$/);
    assert.match(shellcheckAsset("amd64").url, /linux\.x86_64\.tar\.xz$/);
    assert.throws(() => actionlintAsset("ppc64le"), /unsupported Linux architecture/);
    const failed = spawnSync(process.execPath, [path.join(ROOT, "tools/linux-release-url.js"), "actionlint", "s390x"], {
      encoding: "utf8",
    });
    assert.notEqual(failed.status, 0);
    assert.match(failed.stderr, /unsupported Linux architecture/);
  });
});
