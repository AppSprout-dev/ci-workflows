"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");

const ROOT = path.resolve(__dirname, "..");
const FIXTURE = path.join(ROOT, "fixtures", "cargo-workspace");

/**
 * @param {number} ms
 */
function sleepMs(ms) {
  spawnSync("sleep", [String(ms / 1000)]);
}

/**
 * @param {string} file
 * @param {number} timeoutMs
 */
function waitForFile(file, timeoutMs) {
  const started = Date.now();
  while (!fs.existsSync(file) && Date.now() - started < timeoutMs) {
    sleepMs(50);
  }
  assert.equal(fs.existsSync(file), true, `timed out waiting for ${file}`);
}

/**
 * @param {string} cacheRoot
 * @param {string} readyFile
 */
function holdCacheLock(cacheRoot, readyFile) {
  fs.mkdirSync(cacheRoot, { recursive: true });
  const lockPath = path.join(cacheRoot, ".setup.lock").replace(/'/g, "''");
  const ready = readyFile.replace(/'/g, "''");
  return spawn(
    "pwsh",
    [
      "-NoProfile",
      "-Command",
      `
      $ErrorActionPreference = 'Stop'
      $lock = [System.IO.File]::Open('${lockPath}', 'OpenOrCreate', 'ReadWrite', 'None')
      Set-Content -LiteralPath '${ready}' -Value 'ready'
      Start-Sleep -Seconds 2
      $lock.Dispose()
      `,
    ],
    { stdio: "ignore" },
  );
}

describe("persistent local cache", () => {
  it("keeps cargo target and registry on the runner and skips a GitHub cache restore", () => {
    const work = fs.mkdtempSync(path.join(os.tmpdir(), "local-cache-"));
    const cache = path.join(work, "cache");
    const envFile = path.join(work, "github.env");
    const outFile = path.join(work, "github.output");
    fs.writeFileSync(envFile, "");
    fs.writeFileSync(outFile, "");
    const setup = spawnSync("bash", [path.join(ROOT, "actions/runner-env/setup.sh")], {
      encoding: "utf8",
      env: {
        ...process.env,
        RUNNER_NAME: "linux-cache-runner",
        RUNNER_ENVIRONMENT: "self-hosted",
        RUNNER_TEMP: work,
        GITHUB_ENV: envFile,
        GITHUB_PATH: path.join(work, "github.path"),
        GITHUB_OUTPUT: outFile,
        GITHUB_WORKSPACE: FIXTURE,
        INPUT_RUST: "false",
        INPUT_PYTHON_UV: "false",
        INPUT_NODE: "false",
        INPUT_DOTNET: "false",
        INPUT_FORCE_ISOLATION: "true",
        INPUT_CACHE_ROOT: cache,
        INPUT_PYTHON_VERSION: "3.12",
        INPUT_RUST_COMPONENTS: "",
        INPUT_MAX_WORKERS: "",
        INPUT_CACHE_MAX_GB: "30",
        CI_FORK_PR: "false",
      },
    });
    assert.equal(setup.status, 0, setup.stderr || setup.stdout);
    const output = fs.readFileSync(outFile, "utf8");
    assert.match(output, /isolated=true/);
    assert.match(output, /local_cache=true/);
    assert.match(output, /github_cache=false/);
    const envText = fs.readFileSync(envFile, "utf8");
    assert.match(envText, /CARGO_TARGET_DIR=/);
    assert.match(envText, /CARGO_HOME=/);
    assert.match(envText, /UV_CACHE_DIR=/);
    assert.match(envText, /PIP_CACHE_DIR=/);
    assert.doesNotMatch(envText, /CARGO_BUILD_JOBS=/);

    const target = envText
      .split(/\n/)
      .find((line) => line.startsWith("CARGO_TARGET_DIR="))
      .slice("CARGO_TARGET_DIR=".length);
    const cargoHome = envText
      .split(/\n/)
      .find((line) => line.startsWith("CARGO_HOME="))
      .slice("CARGO_HOME=".length);
    const first = spawnSync("cargo", ["test", "--workspace"], {
      cwd: FIXTURE,
      encoding: "utf8",
      env: { ...process.env, CARGO_TARGET_DIR: target, CARGO_HOME: cargoHome },
    });
    assert.equal(first.status, 0, first.stderr || first.stdout);
    assert.equal(fs.existsSync(path.join(target, "debug")), true);

    const second = spawnSync("cargo", ["test", "--workspace"], {
      cwd: FIXTURE,
      encoding: "utf8",
      env: { ...process.env, CARGO_TARGET_DIR: target, CARGO_HOME: cargoHome },
    });
    assert.equal(second.status, 0, second.stderr || second.stdout);
    assert.match(second.stdout + second.stderr, /Finished|running/);

    const slot = (output.match(/cache_slot=(.*)/) || [])[1] || "0";
    const release = spawnSync("bash", [path.join(ROOT, "actions/runner-env/release-cache.sh")], {
      encoding: "utf8",
      env: {
        ...process.env,
        CI_RUNNER_CACHE_ROOT: path.join(cache, "linux-cache-runner"),
        CI_CACHE_SLOT: slot.trim(),
        CI_CACHE_MAX_GB: "30",
      },
    });
    assert.equal(release.status, 0, release.stderr || release.stdout);
    fs.rmSync(work, { recursive: true, force: true });
  });

  it("gives a concurrent job a different target slot", () => {
    const work = fs.mkdtempSync(path.join(os.tmpdir(), "local-cache-slot-"));
    const cache = path.join(work, "cache");
    /**
     * @param {string} name
     */
    const runSetup = (name) => {
      const outFile = path.join(work, `${name}.output`);
      fs.writeFileSync(outFile, "");
      const setup = spawnSync("bash", [path.join(ROOT, "actions/runner-env/setup.sh")], {
        encoding: "utf8",
        env: {
          ...process.env,
          RUNNER_NAME: "shared-runner",
          RUNNER_ENVIRONMENT: "self-hosted",
          GITHUB_ENV: path.join(work, `${name}.env`),
          GITHUB_PATH: path.join(work, `${name}.path`),
          GITHUB_OUTPUT: outFile,
          GITHUB_RUN_ID: name,
          GITHUB_JOB: "test",
          INPUT_RUST: "false",
          INPUT_PYTHON_UV: "false",
          INPUT_NODE: "false",
          INPUT_DOTNET: "false",
          INPUT_FORCE_ISOLATION: "true",
          INPUT_CACHE_ROOT: cache,
          INPUT_CACHE_MAX_GB: "30",
        },
      });
      assert.equal(setup.status, 0, setup.stderr || setup.stdout);
      return fs.readFileSync(outFile, "utf8");
    };
    fs.writeFileSync(path.join(work, "a.env"), "");
    fs.writeFileSync(path.join(work, "a.path"), "");
    fs.writeFileSync(path.join(work, "b.env"), "");
    fs.writeFileSync(path.join(work, "b.path"), "");
    const first = runSetup("a");
    const second = runSetup("b");
    const slotA = (first.match(/cache_slot=(.*)/) || [])[1];
    const slotB = (second.match(/cache_slot=(.*)/) || [])[1];
    assert.equal(slotA.trim(), "0");
    assert.notEqual(slotB.trim(), slotA.trim());
    fs.rmSync(work, { recursive: true, force: true });
  });

  it("keeps a fork pull request off the trusted runner cache", () => {
    const work = fs.mkdtempSync(path.join(os.tmpdir(), "local-cache-fork-"));
    const cache = path.join(work, "cache");
    const envFile = path.join(work, "github.env");
    const outFile = path.join(work, "github.output");
    fs.writeFileSync(envFile, "");
    fs.writeFileSync(outFile, "");
    const setup = spawnSync("bash", [path.join(ROOT, "actions/runner-env/setup.sh")], {
      encoding: "utf8",
      env: {
        ...process.env,
        RUNNER_NAME: "fork-runner",
        RUNNER_ENVIRONMENT: "self-hosted",
        GITHUB_ENV: envFile,
        GITHUB_PATH: path.join(work, "github.path"),
        GITHUB_OUTPUT: outFile,
        GITHUB_RUN_ID: "99",
        GITHUB_JOB: "test",
        INPUT_FORCE_ISOLATION: "true",
        INPUT_CACHE_ROOT: cache,
        GITHUB_EVENT_NAME: "pull_request",
        CI_FORK_PR: "true",
      },
    });
    assert.equal(setup.status, 0, setup.stderr || setup.stdout);
    const envText = fs.readFileSync(envFile, "utf8");
    assert.match(envText, /untrusted\/99-test/);
    assert.doesNotMatch(envText, /CI_CACHE_SLOT=[0-3]/);
    assert.match(envText, /CI_CACHE_SLOT=fork/);
    const trustedRoot = path.join(cache, "fork-runner");
    assert.doesNotMatch(envText, new RegExp(`CI_RUNNER_CACHE_ROOT=${trustedRoot}$`, "m"));
    assert.match(envText, /CI_RUNNER_CACHE_ROOT=.*untrusted\/99-test/);
    const trustedTarget = path.join(trustedRoot, "target");
    assert.equal(fs.existsSync(trustedTarget), false);
    const scratch = envText
      .split(/\n/)
      .find((line) => line.startsWith("CI_RUNNER_CACHE_ROOT="))
      .slice("CI_RUNNER_CACHE_ROOT=".length);
    fs.mkdirSync(path.join(trustedRoot, "target-slot-1"), { recursive: true });
    fs.writeFileSync(path.join(trustedRoot, "target-slot-1", "keep.txt"), "claimed\n");
    fs.mkdirSync(path.join(trustedRoot, "target-claims", "slot-1"), { recursive: true });
    const release = spawnSync("bash", [path.join(ROOT, "actions/runner-env/release-cache.sh")], {
      encoding: "utf8",
      env: {
        ...process.env,
        CI_RUNNER_CACHE_ROOT: scratch,
        CI_CACHE_SLOT: "fork",
        CI_CACHE_MAX_GB: "1",
      },
    });
    assert.equal(release.status, 0, release.stderr || release.stdout);
    assert.equal(fs.existsSync(scratch), false);
    assert.equal(fs.existsSync(path.join(trustedRoot, "target-slot-1", "keep.txt")), true);
    fs.rmSync(work, { recursive: true, force: true });
  });

  it("does not treat a push as a fork pull request when CI_FORK_PR is true", () => {
    const work = fs.mkdtempSync(path.join(os.tmpdir(), "local-cache-push-"));
    const cache = path.join(work, "cache");
    const envFile = path.join(work, "github.env");
    const outFile = path.join(work, "github.output");
    fs.writeFileSync(envFile, "");
    fs.writeFileSync(outFile, "");
    const setup = spawnSync("bash", [path.join(ROOT, "actions/runner-env/setup.sh")], {
      encoding: "utf8",
      env: {
        ...process.env,
        RUNNER_NAME: "push-runner",
        RUNNER_ENVIRONMENT: "self-hosted",
        GITHUB_ENV: envFile,
        GITHUB_PATH: path.join(work, "github.path"),
        GITHUB_OUTPUT: outFile,
        GITHUB_EVENT_NAME: "push",
        INPUT_FORCE_ISOLATION: "true",
        INPUT_CACHE_ROOT: cache,
        CI_FORK_PR: "true",
      },
    });
    assert.equal(setup.status, 0, setup.stderr || setup.stdout);
    const envText = fs.readFileSync(envFile, "utf8");
    assert.doesNotMatch(envText, /untrusted\//);
    assert.match(envText, /CI_CACHE_SLOT=0/);
    assert.match(envText, new RegExp(`CI_RUNNER_CACHE_ROOT=${path.join(cache, "push-runner")}$`, "m"));
    fs.rmSync(work, { recursive: true, force: true });
  });

  it("skips claimed target slots and active overflow dirs during maintenance", () => {
    const work = fs.mkdtempSync(path.join(os.tmpdir(), "local-cache-maintain-"));
    const cacheRoot = path.join(work, "cache");
    fs.mkdirSync(path.join(cacheRoot, "target-claims", "slot-1"), { recursive: true });
    fs.writeFileSync(
      path.join(cacheRoot, "target-claims", "slot-1", "owner"),
      `a test ${Math.floor(Date.now() / 1000)} ${process.pid} 0\n`,
    );
    fs.mkdirSync(path.join(cacheRoot, "target-claims", "overflow-b-test"), { recursive: true });
    fs.writeFileSync(
      path.join(cacheRoot, "target-claims", "overflow-b-test", "owner"),
      `b test ${Math.floor(Date.now() / 1000)}\n`,
    );
    fs.mkdirSync(path.join(cacheRoot, "target-slot-1"), { recursive: true });
    fs.mkdirSync(path.join(cacheRoot, "target-slot-2"), { recursive: true });
    fs.mkdirSync(path.join(cacheRoot, "target-overflow-b-test"), { recursive: true });
    fs.mkdirSync(path.join(cacheRoot, "target-overflow-stale"), { recursive: true });
    fs.writeFileSync(path.join(cacheRoot, "target-slot-1", "keep.txt"), "claimed-slot\n");
    fs.writeFileSync(path.join(cacheRoot, "target-slot-2", "drop.txt"), "free-slot\n");
    fs.writeFileSync(path.join(cacheRoot, "target-overflow-b-test", "keep.txt"), "active-overflow\n");
    fs.writeFileSync(path.join(cacheRoot, "target-overflow-stale", "drop.txt"), "stale-overflow\n");
    const maintain = spawnSync("bash", [path.join(ROOT, "actions/runner-env/local-cache.sh"), "maintain", cacheRoot, "0"], {
      encoding: "utf8",
    });
    assert.equal(maintain.status, 0, maintain.stderr || maintain.stdout);
    assert.equal(fs.existsSync(path.join(cacheRoot, "target-slot-1", "keep.txt")), true);
    assert.equal(fs.existsSync(path.join(cacheRoot, "target-slot-2")), false);
    assert.equal(fs.existsSync(path.join(cacheRoot, "target-overflow-b-test", "keep.txt")), true);
    assert.equal(fs.existsSync(path.join(cacheRoot, "target-overflow-stale")), false);
    fs.rmSync(work, { recursive: true, force: true });
  });

  it("applies max-workers only when the caller sets it", () => {
    const work = fs.mkdtempSync(path.join(os.tmpdir(), "max-workers-"));
    const envFile = path.join(work, "github.env");
    fs.writeFileSync(envFile, "");
    const setup = spawnSync("bash", [path.join(ROOT, "actions/runner-env/setup.sh")], {
      encoding: "utf8",
      env: {
        ...process.env,
        RUNNER_NAME: "cap-runner",
        RUNNER_ENVIRONMENT: "self-hosted",
        GITHUB_ENV: envFile,
        GITHUB_PATH: path.join(work, "github.path"),
        GITHUB_OUTPUT: path.join(work, "github.output"),
        INPUT_FORCE_ISOLATION: "true",
        INPUT_CACHE_ROOT: path.join(work, "cache"),
        INPUT_MAX_WORKERS: "2",
      },
    });
    assert.equal(setup.status, 0, setup.stderr || setup.stdout);
    const envText = fs.readFileSync(envFile, "utf8");
    assert.match(envText, /CARGO_BUILD_JOBS=2/);
    assert.match(envText, /RUST_TEST_THREADS=2/);
    assert.match(envText, /PYTEST_XDIST_AUTO_NUM_WORKERS=2/);
    fs.rmSync(work, { recursive: true, force: true });
  });

  it("expires slot claims whose owning process is gone during maintenance", () => {
    const work = fs.mkdtempSync(path.join(os.tmpdir(), "local-cache-stale-"));
    const cacheRoot = path.join(work, "cache");
    const dead = spawnSync("bash", ["-c", "echo $$"], { encoding: "utf8" });
    const deadPid = String(dead.stdout || "").trim();
    assert.ok(deadPid);
    fs.mkdirSync(path.join(cacheRoot, "target-claims", "slot-1"), { recursive: true });
    fs.writeFileSync(
      path.join(cacheRoot, "target-claims", "slot-1", "owner"),
      `stale test ${Math.floor(Date.now() / 1000)} ${deadPid} 0\n`,
    );
    fs.mkdirSync(path.join(cacheRoot, "target-claims", "slot-2"), { recursive: true });
    fs.writeFileSync(
      path.join(cacheRoot, "target-claims", "slot-2", "owner"),
      `live test ${Math.floor(Date.now() / 1000)} ${process.pid} 0\n`,
    );
    fs.mkdirSync(path.join(cacheRoot, "target-slot-1"), { recursive: true });
    fs.mkdirSync(path.join(cacheRoot, "target-slot-2"), { recursive: true });
    fs.writeFileSync(path.join(cacheRoot, "target-slot-1", "drop.txt"), "stale-slot\n");
    fs.writeFileSync(path.join(cacheRoot, "target-slot-2", "keep.txt"), "live-slot\n");
    const maintain = spawnSync("bash", [path.join(ROOT, "actions/runner-env/local-cache.sh"), "maintain", cacheRoot, "30"], {
      encoding: "utf8",
    });
    assert.equal(maintain.status, 0, maintain.stderr || maintain.stdout);
    assert.equal(fs.existsSync(path.join(cacheRoot, "target-claims", "slot-1")), false);
    assert.equal(fs.existsSync(path.join(cacheRoot, "target-claims", "slot-2", "owner")), true);
    assert.equal(fs.existsSync(path.join(cacheRoot, "target-slot-2", "keep.txt")), true);
    fs.mkdirSync(path.join(cacheRoot, "target-claims", "slot-3"), { recursive: true });
    fs.writeFileSync(
      path.join(cacheRoot, "target-claims", "slot-3", "owner"),
      `stale test ${Math.floor(Date.now() / 1000)} ${deadPid} 0\n`,
    );
    const pwshMaintain = spawnSync(
      "pwsh",
      [
        "-NoProfile",
        "-Command",
        `. '${path.join(ROOT, "actions/runner-env/local-cache.ps1").replace(/'/g, "''")}'; Maintain-LocalCache -CacheRoot '${cacheRoot.replace(/'/g, "''")}' -MaxGb 30`,
      ],
      { encoding: "utf8" },
    );
    assert.equal(pwshMaintain.status, 0, pwshMaintain.stderr || pwshMaintain.stdout);
    assert.equal(fs.existsSync(path.join(cacheRoot, "target-claims", "slot-3")), false);
    assert.equal(fs.existsSync(path.join(cacheRoot, "target-claims", "slot-2", "owner")), true);
    fs.rmSync(work, { recursive: true, force: true });
  });

  it("collects abandoned fork scratch directories during maintenance", () => {
    const work = fs.mkdtempSync(path.join(os.tmpdir(), "local-cache-scratch-"));
    const cacheRoot = path.join(work, "cache");
    const dead = spawnSync("bash", ["-c", "echo $$"], { encoding: "utf8" });
    const deadPid = String(dead.stdout || "").trim();
    const abandoned = path.join(cacheRoot, "untrusted", "11-test");
    const live = path.join(cacheRoot, "untrusted", "22-test");
    fs.mkdirSync(abandoned, { recursive: true });
    fs.mkdirSync(live, { recursive: true });
    fs.writeFileSync(path.join(abandoned, "owner"), `11 test ${Math.floor(Date.now() / 1000)} ${deadPid} 0\n`);
    fs.writeFileSync(path.join(live, "owner"), `22 test ${Math.floor(Date.now() / 1000)} ${process.pid} 0\n`);
    fs.writeFileSync(path.join(abandoned, "drop.txt"), "abandoned\n");
    fs.writeFileSync(path.join(live, "keep.txt"), "live\n");
    const maintain = spawnSync("bash", [path.join(ROOT, "actions/runner-env/local-cache.sh"), "maintain", cacheRoot, "30"], {
      encoding: "utf8",
    });
    assert.equal(maintain.status, 0, maintain.stderr || maintain.stdout);
    assert.equal(fs.existsSync(abandoned), false);
    assert.equal(fs.existsSync(path.join(live, "keep.txt")), true);
    const abandonedAgain = path.join(cacheRoot, "untrusted", "33-test");
    fs.mkdirSync(abandonedAgain, { recursive: true });
    fs.writeFileSync(path.join(abandonedAgain, "owner"), `33 test ${Math.floor(Date.now() / 1000)} ${deadPid} 0\n`);
    const pwshMaintain = spawnSync(
      "pwsh",
      [
        "-NoProfile",
        "-Command",
        `. '${path.join(ROOT, "actions/runner-env/local-cache.ps1").replace(/'/g, "''")}'; Maintain-LocalCache -CacheRoot '${cacheRoot.replace(/'/g, "''")}' -MaxGb 30`,
      ],
      { encoding: "utf8" },
    );
    assert.equal(pwshMaintain.status, 0, pwshMaintain.stderr || pwshMaintain.stdout);
    assert.equal(fs.existsSync(abandonedAgain), false);
    assert.equal(fs.existsSync(path.join(live, "keep.txt")), true);
    fs.rmSync(work, { recursive: true, force: true });
  });

  it("releases a claimed slot even when the cache lock cannot be opened", () => {
    const work = fs.mkdtempSync(path.join(os.tmpdir(), "local-cache-release-"));
    const cacheRoot = path.join(work, "cache");
    fs.mkdirSync(path.join(cacheRoot, "target-claims", "slot-0"), { recursive: true });
    fs.writeFileSync(
      path.join(cacheRoot, "target-claims", "slot-0", "owner"),
      `rel test ${Math.floor(Date.now() / 1000)} ${process.pid} 0\n`,
    );
    fs.mkdirSync(path.join(cacheRoot, ".setup.lock"));
    const release = spawnSync("bash", [path.join(ROOT, "actions/runner-env/release-cache.sh")], {
      encoding: "utf8",
      env: {
        ...process.env,
        CI_RUNNER_CACHE_ROOT: cacheRoot,
        CI_CACHE_SLOT: "0",
        CI_CACHE_MAX_GB: "30",
      },
    });
    assert.notEqual(release.status, 0);
    assert.equal(fs.existsSync(path.join(cacheRoot, "target-claims", "slot-0")), false);
    fs.rmSync(work, { recursive: true, force: true });
  });

  it("waits for a held Windows cache lock instead of failing immediately", () => {
    const work = fs.mkdtempSync(path.join(os.tmpdir(), "local-cache-lock-"));
    const cacheRoot = path.join(work, "windows-lock-runner");
    const ready = path.join(work, "lock.ready");
    const hold = holdCacheLock(cacheRoot, ready);
    waitForFile(ready, 5000);
    const started = Date.now();
    const envFile = path.join(work, "github.env");
    const outFile = path.join(work, "github.output");
    fs.writeFileSync(envFile, "");
    fs.writeFileSync(outFile, "");
    fs.writeFileSync(path.join(work, "github.path"), "");
    const setup = spawnSync("pwsh", ["-NoProfile", "-File", path.join(ROOT, "actions/runner-env/setup.ps1")], {
      encoding: "utf8",
      timeout: 20000,
      env: {
        ...process.env,
        RUNNER_NAME: "windows-lock-runner",
        RUNNER_ENVIRONMENT: "self-hosted",
        GITHUB_ENV: envFile,
        GITHUB_PATH: path.join(work, "github.path"),
        GITHUB_OUTPUT: outFile,
        INPUT_RUST: "false",
        INPUT_PYTHON_UV: "false",
        INPUT_NODE: "false",
        INPUT_DOTNET: "false",
        INPUT_FORCE_ISOLATION: "true",
        INPUT_CACHE_ROOT: work,
        INPUT_CACHE_MAX_GB: "30",
        USERPROFILE: work,
      },
    });
    hold.kill();
    assert.equal(setup.status, 0, setup.stderr || setup.stdout);
    assert.ok(Date.now() - started >= 1500, "setup.ps1 should wait for the held lock");
    fs.rmSync(work, { recursive: true, force: true });
  });

  it("waits for a held Windows lock during release and does not leave the claim", () => {
    const work = fs.mkdtempSync(path.join(os.tmpdir(), "local-cache-release-lock-"));
    const cacheRoot = path.join(work, "cache");
    const ready = path.join(work, "lock.ready");
    fs.mkdirSync(path.join(cacheRoot, "target-claims", "slot-1"), { recursive: true });
    fs.writeFileSync(
      path.join(cacheRoot, "target-claims", "slot-1", "owner"),
      `rel test ${Math.floor(Date.now() / 1000)} ${process.pid} 0\n`,
    );
    const hold = holdCacheLock(cacheRoot, ready);
    waitForFile(ready, 5000);
    const release = spawnSync("pwsh", ["-NoProfile", "-File", path.join(ROOT, "actions/runner-env/release-cache.ps1")], {
      encoding: "utf8",
      timeout: 20000,
      env: {
        ...process.env,
        CI_RUNNER_CACHE_ROOT: cacheRoot,
        CI_CACHE_SLOT: "1",
        CI_CACHE_MAX_GB: "30",
      },
    });
    hold.kill();
    assert.equal(release.status, 0, release.stderr || release.stdout);
    assert.equal(fs.existsSync(path.join(cacheRoot, "target-claims", "slot-1")), false);
    fs.rmSync(work, { recursive: true, force: true });
  });
});

