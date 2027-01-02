"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");
const { evaluate } = require("../actions/ci-gate/src/index");
const { parseNumber } = require("../actions/perf-gate/src/index");
const { parseCanonical, parseTestSelect, parseShell } = require("../lib/validate");
const { isInputError } = require("../lib/errors");

const ROOT = path.resolve(__dirname, "..");
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "v050-closed-"));

function runAction(name, inputs) {
  const dir = tmp();
  const out = path.join(dir, "out");
  fs.writeFileSync(out, "");
  const env = { PATH: process.env.PATH, HOME: dir, GITHUB_OUTPUT: out, RUNNER_TEMP: dir, GITHUB_STEP_SUMMARY: path.join(dir, "sum") };
  for (const [key, value] of Object.entries(inputs)) {
    env[`INPUT_${key.replace(/ /g, "_").toUpperCase()}`] = value;
  }
  const ran = spawnSync(process.execPath, [path.join(ROOT, "actions", name, "src/index.js")], { cwd: dir, env, encoding: "utf8" });
  return { status: ran.status, dir, log: ran.stdout + ran.stderr };
}

describe("fail-closed inputs", () => {
  it("rejects padded and empty mode values", () => {
    assert.equal(parseCanonical("enforce", "test-select", parseTestSelect), "enforce");
    for (const raw of [" enforce", "enforce ", ""]) {
      assert.throws(() => parseCanonical(raw, "test-select", parseTestSelect), isInputError);
    }
    assert.equal(parseCanonical("", "shell", (raw) => parseShell(raw, "shell"), { allowEmpty: true }), "bash");
    assert.notEqual(runAction("validate-inputs", { "test-select": " enforce" }).status, 0);
    assert.equal(runAction("validate-inputs", { "test-select": "enforce" }).status, 0);
  });

  it("standalone result-reuse treats off as off and defaults to report", () => {
    const off = runAction("result-reuse", { "job-id": "test", "reuse-mode": "off", mode: "record" });
    assert.equal(off.status, 0, off.log);
    const report = JSON.parse(fs.readFileSync(path.join(off.dir, "result-reuse.json"), "utf8"));
    assert.equal(report.reuse_mode, "off");
    assert.equal(report.recorded, false);
    const fallback = runAction("result-reuse", { "job-id": "test" });
    assert.equal(JSON.parse(fs.readFileSync(path.join(fallback.dir, "result-reuse.json"), "utf8")).reuse_mode, "report");
    assert.notEqual(runAction("result-reuse", { "job-id": "test", "reuse-mode": "sometimes" }).status, 0);
  });

  it("standalone test-select off runs the full suite", () => {
    const off = runAction("test-select", { "select-mode": "off" });
    assert.equal(off.status, 0, off.log);
    assert.equal(JSON.parse(fs.readFileSync(path.join(off.dir, "test-select.json"), "utf8")).ran, "full");
    assert.notEqual(runAction("test-select", { "select-mode": "sometimes" }).status, 0);
  });

  it("perf-gate rejects non-finite samples", () => {
    assert.equal(parseNumber('{"median_ms": 12.5}'), 12.5);
    assert.equal(parseNumber("1e3"), 1000);
    for (const sample of ['{"median_ms": "NaN"}', '{"median_ms": ""}', '{"value": true}', "NaN", "Infinity", "0x10"]) {
      assert.throws(() => parseNumber(sample), /could not parse/);
    }
  });

  it("the default gate requires unknown jobs to succeed", () => {
    const needs = { changes: { result: "success", outputs: { run_heavy: "true", docs_only: "false" } }, docs: { result: "success" }, test: { result: "success" } };
    assert.equal(evaluate({ ...needs, custom: { result: "success" } }, { test: "t" }).ok, true);
    for (const result of ["failure", "cancelled", "skipped"]) {
      assert.equal(evaluate({ ...needs, custom: { result } }, { test: "t" }).ok, false);
    }
  });
});

const twins = {
  bash: {
    run: (script, ...args) => spawnSync("bash", ["-c", `. "${path.join(ROOT, "actions/runner-env/local-cache.sh")}"; ${script}`, "t", ...args], { encoding: "utf8", env: { ...process.env, GITHUB_RUN_ID: "" } }),
    claim: 'claim_target_slot "$1"',
    release: 'release_target_slot "$1" "$2" "$3"',
    unlocked: 'release_target_slot_unlocked "$1" "$2" "$3"',
    live: 'owner_is_live "$1"',
  },
  pwsh: {
    run: (script, ...args) => {
      const env = { ...process.env, GITHUB_RUN_ID: "" };
      args.forEach((arg, i) => { env[`T${i + 1}`] = arg; });
      // The holder inherits stdout on Linux, so capture through a file.
      const log = path.join(tmp(), "log");
      const fd = fs.openSync(log, "w");
      const ran = spawnSync("pwsh", ["-NoProfile", "-Command", `$ErrorActionPreference='Stop'; . '${path.join(ROOT, "actions/runner-env/local-cache.ps1")}'; ${script}`], { env, stdio: ["ignore", fd, fd], timeout: 30000 });
      fs.closeSync(fd);
      return { status: ran.status, stdout: fs.readFileSync(log, "utf8") };
    },
    claim: "Claim-TargetSlot -CacheRoot $env:T1",
    release: "Release-TargetSlot -CacheRoot $env:T1 -Slot $env:T2 -Token $env:T3",
    unlocked: "Release-TargetSlotUnlocked -CacheRoot $env:T1 -Slot $env:T2 -Token $env:T3",
    live: "if (Test-OwnerLive -OwnerFile $env:T1) { exit 0 } else { exit 1 }",
  },
};

for (const [name, twin] of Object.entries(twins)) {
  describe(`cache claims (${name})`, () => {
    const claimDir = (root, slot) => path.join(root, "target-claims", `slot-${slot}`);
    const tokenOf = (root, slot) => fs.readFileSync(path.join(claimDir(root, slot), "token"), "utf8").trim();

    it("only the owning token releases a slot", () => {
      const root = tmp();
      const slot = twin.run(twin.claim, root).stdout.trim();
      assert.equal(slot, "0");
      const token = tokenOf(root, slot);
      twin.run(twin.release, root, slot, "someone-else");
      assert.ok(fs.existsSync(claimDir(root, slot)));
      twin.run(twin.unlocked, root, slot, "someone-else");
      assert.equal(twin.run(twin.live, path.join(claimDir(root, slot), "owner")).status, 0);
      twin.run(twin.release, root, slot, token);
      assert.ok(!fs.existsSync(claimDir(root, slot)));
    });

    it("an unlocked release frees the slot for the next claim", () => {
      const root = tmp();
      const slot = twin.run(twin.claim, root).stdout.trim();
      twin.run(twin.unlocked, root, slot, tokenOf(root, slot));
      assert.equal(twin.run(twin.claim, root).stdout.trim(), "0");
      twin.run(twin.release, root, "0", tokenOf(root, "0"));
    });

    it("never signals a reused holder pid", () => {
      const root = tmp();
      const dir = claimDir(root, "0");
      fs.mkdirSync(dir, { recursive: true });
      const bystander = spawn("sleep", ["60"], { stdio: "ignore" });
      try {
        fs.writeFileSync(path.join(dir, "owner"), `r j ${Math.floor(Date.now() / 1000)} ${bystander.pid} 1\n`);
        fs.writeFileSync(path.join(dir, "holder"), `${bystander.pid}\n`);
        fs.writeFileSync(path.join(dir, "holder-start"), "1\n");
        assert.equal(twin.run(twin.live, path.join(dir, "owner")).status, 1);
        assert.equal(twin.run(twin.release, root, "0", "").status, 0);
        assert.ok(!fs.existsSync(dir));
        const state = fs.readFileSync(`/proc/${bystander.pid}/stat`, "utf8").split(") ")[1][0];
        assert.notEqual(state, "Z");
      } finally {
        bystander.kill();
      }
    });

    it("expires old claims without a start time and claims from another boot", () => {
      const root = tmp();
      const dir = claimDir(root, "0");
      fs.mkdirSync(dir, { recursive: true });
      const owner = path.join(dir, "owner");
      const now = Math.floor(Date.now() / 1000);
      fs.writeFileSync(owner, `r j ${now - 90000} ${process.pid} 0\n`);
      assert.equal(twin.run(twin.live, owner).status, 1);
      fs.writeFileSync(owner, `r j ${now} ${process.pid} 0\n`);
      assert.equal(twin.run(twin.live, owner).status, 0);
      fs.writeFileSync(path.join(dir, "boot"), "another-boot\n");
      assert.equal(twin.run(twin.live, owner).status, 1);
    });
  });
}
