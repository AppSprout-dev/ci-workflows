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
 * @param {number} [holdSeconds]
 */
function holdCacheLock(cacheRoot, readyFile, holdSeconds = 2) {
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
      Start-Sleep -Seconds ${holdSeconds}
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
        INPUT_CARGO_SLOT: "true",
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
        CI_CACHE_CLAIM_TOKEN: (output.match(/cache_claim_token=(.*)/) || [])[1],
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
          INPUT_CARGO_SLOT: "true",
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
        INPUT_CARGO_SLOT: "true",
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
        INPUT_CARGO_SLOT: "true",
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
        INPUT_CARGO_SLOT: "true",
        INPUT_CACHE_ROOT: path.join(work, "cache"),
        INPUT_MAX_WORKERS: "2",
      },
    });
    assert.equal(setup.status, 0, setup.stderr || setup.stdout);
    const envText = fs.readFileSync(envFile, "utf8");
    assert.match(envText, /CARGO_BUILD_JOBS=2/);
    assert.match(envText, /RUST_TEST_THREADS=2/);
    assert.match(envText, /PYTEST_XDIST_AUTO_NUM_WORKERS=2/);
    assert.match(envText, /DOTNET_PROCESSOR_COUNT=2/);
    fs.rmSync(work, { recursive: true, force: true });
  });

  it("reuses slot 0 across two sequential jobs after the claim is released", () => {
    const work = fs.mkdtempSync(path.join(os.tmpdir(), "local-cache-seq-"));
    const cache = path.join(work, "cache");
    /**
     * @param {string} name
     */
    const runSetup = (name) => {
      const outFile = path.join(work, `${name}.output`);
      fs.writeFileSync(outFile, "");
      fs.writeFileSync(path.join(work, `${name}.env`), "");
      fs.writeFileSync(path.join(work, `${name}.path`), "");
      const setup = spawnSync("bash", [path.join(ROOT, "actions/runner-env/setup.sh")], {
        encoding: "utf8",
        env: {
          ...process.env,
          RUNNER_NAME: "seq-runner",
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
          INPUT_CARGO_SLOT: "true",
          INPUT_CACHE_ROOT: cache,
          INPUT_MAX_WORKERS: "2",
          INPUT_CACHE_MAX_GB: "30",
        },
      });
      assert.equal(setup.status, 0, setup.stderr || setup.stdout);
      return fs.readFileSync(outFile, "utf8");
    };
    const first = runSetup("job-a");
    const slotA = ((first.match(/cache_slot=(.*)/) || [])[1] || "").trim();
    assert.equal(slotA, "0");
    const envA = fs.readFileSync(path.join(work, "job-a.env"), "utf8");
    const targetA = envA
      .split(/\n/)
      .find((line) => line.startsWith("CARGO_TARGET_DIR="))
      .slice("CARGO_TARGET_DIR=".length);
    fs.writeFileSync(path.join(targetA, "warm.txt"), "warm\n");
    const release = spawnSync(process.execPath, [path.join(ROOT, "actions/runner-env/src/post.js")], {
      encoding: "utf8",
      env: {
        ...process.env,
        STATE_cache_root: path.join(cache, "seq-runner"),
        STATE_cache_slot: slotA,
        STATE_cache_claim_token: (first.match(/cache_claim_token=(.*)/) || [])[1],
        STATE_cache_max_gb: "30",
      },
    });
    assert.equal(release.status, 0, release.stderr || release.stdout);
    assert.equal(fs.existsSync(path.join(cache, "seq-runner", "target-claims", "slot-0")), false);
    const second = runSetup("job-b");
    const slotB = ((second.match(/cache_slot=(.*)/) || [])[1] || "").trim();
    assert.equal(slotB, "0");
    const envB = fs.readFileSync(path.join(work, "job-b.env"), "utf8");
    const targetB = envB
      .split(/\n/)
      .find((line) => line.startsWith("CARGO_TARGET_DIR="))
      .slice("CARGO_TARGET_DIR=".length);
    assert.equal(targetB, targetA);
    assert.equal(fs.readFileSync(path.join(targetB, "warm.txt"), "utf8"), "warm\n");
    fs.rmSync(work, { recursive: true, force: true });
  });

  it("gives concurrent jobs separate slots and keeps the lowest free slot first", () => {
    const work = fs.mkdtempSync(path.join(os.tmpdir(), "local-cache-conc-"));
    const cache = path.join(work, "cache");
    /**
     * @param {string} name
     */
    const runSetup = (name) => {
      const outFile = path.join(work, `${name}.output`);
      fs.writeFileSync(outFile, "");
      fs.writeFileSync(path.join(work, `${name}.env`), "");
      fs.writeFileSync(path.join(work, `${name}.path`), "");
      const setup = spawnSync("bash", [path.join(ROOT, "actions/runner-env/setup.sh")], {
        encoding: "utf8",
        env: {
          ...process.env,
          RUNNER_NAME: "conc-runner",
          RUNNER_ENVIRONMENT: "self-hosted",
          GITHUB_ENV: path.join(work, `${name}.env`),
          GITHUB_PATH: path.join(work, `${name}.path`),
          GITHUB_OUTPUT: outFile,
          GITHUB_RUN_ID: name,
          GITHUB_JOB: "test",
          INPUT_FORCE_ISOLATION: "true",
          INPUT_CARGO_SLOT: "true",
          INPUT_CACHE_ROOT: cache,
          INPUT_CACHE_MAX_GB: "30",
        },
      });
      assert.equal(setup.status, 0, setup.stderr || setup.stdout);
      return ((fs.readFileSync(outFile, "utf8").match(/cache_slot=(.*)/) || [])[1] || "").trim();
    };
    const slotA = runSetup("conc-a");
    const slotB = runSetup("conc-b");
    assert.equal(slotA, "0");
    assert.notEqual(slotB, slotA);
    assert.equal(["1", "2", "3"].includes(slotB), true);
    fs.rmSync(work, { recursive: true, force: true });
  });

  it("keeps a claim live after the setup parent exits", () => {
    const work = fs.mkdtempSync(path.join(os.tmpdir(), "local-cache-holder-"));
    const cache = path.join(work, "cache");
    const outFile = path.join(work, "job-a.output");
    fs.writeFileSync(outFile, "");
    fs.writeFileSync(path.join(work, "job-a.env"), "");
    fs.writeFileSync(path.join(work, "job-a.path"), "");
    const setupEnv = {
      ...process.env,
      RUNNER_NAME: "holder-runner",
      RUNNER_ENVIRONMENT: "self-hosted",
      GITHUB_ENV: path.join(work, "job-a.env"),
      GITHUB_PATH: path.join(work, "job-a.path"),
      GITHUB_OUTPUT: outFile,
      GITHUB_RUN_ID: "holder-a",
      GITHUB_JOB: "test",
      INPUT_FORCE_ISOLATION: "true",
      INPUT_CARGO_SLOT: "true",
      INPUT_CACHE_ROOT: cache,
      INPUT_CACHE_MAX_GB: "30",
    };
    const wrapper = spawnSync(
      process.execPath,
      [
        "-e",
        "const {spawnSync}=require('child_process'); const r=spawnSync('bash',[process.argv[1]],{stdio:'inherit',env:process.env}); process.exit(r.status==null?1:r.status);",
        path.join(ROOT, "actions/runner-env/setup.sh"),
      ],
      { encoding: "utf8", env: setupEnv },
    );
    assert.equal(wrapper.status, 0, wrapper.stderr || wrapper.stdout);
    const slotA = ((fs.readFileSync(outFile, "utf8").match(/cache_slot=(.*)/) || [])[1] || "").trim();
    assert.equal(slotA, "0");
    const owner = fs.readFileSync(path.join(cache, "holder-runner", "target-claims", "slot-0", "owner"), "utf8").trim();
    const ownerPid = owner.split(/\s+/)[3];
    assert.ok(ownerPid && Number(ownerPid) > 1);
    assert.equal(fs.existsSync(`/proc/${ownerPid}`), true);
    const secondOut = path.join(work, "job-b.output");
    fs.writeFileSync(secondOut, "");
    fs.writeFileSync(path.join(work, "job-b.env"), "");
    fs.writeFileSync(path.join(work, "job-b.path"), "");
    const second = spawnSync("bash", [path.join(ROOT, "actions/runner-env/setup.sh")], {
      encoding: "utf8",
      env: {
        ...setupEnv,
        GITHUB_ENV: path.join(work, "job-b.env"),
        GITHUB_PATH: path.join(work, "job-b.path"),
        GITHUB_OUTPUT: secondOut,
        GITHUB_RUN_ID: "holder-b",
      },
    });
    assert.equal(second.status, 0, second.stderr || second.stdout);
    const slotB = ((fs.readFileSync(secondOut, "utf8").match(/cache_slot=(.*)/) || [])[1] || "").trim();
    assert.equal(["1", "2", "3"].includes(slotB), true);
    const release = spawnSync(process.execPath, [path.join(ROOT, "actions/runner-env/src/post.js")], {
      encoding: "utf8",
      env: {
        ...process.env,
        STATE_cache_root: path.join(cache, "holder-runner"),
        STATE_cache_slot: slotA,
        STATE_cache_claim_token: (fs.readFileSync(outFile, "utf8").match(/cache_claim_token=(.*)/) || [])[1],
        STATE_cache_max_gb: "30",
      },
    });
    assert.equal(release.status, 0, release.stderr || release.stdout);
    const releaseB = spawnSync("bash", [path.join(ROOT, "actions/runner-env/release-cache.sh")], {
      encoding: "utf8",
      env: {
        ...process.env,
        CI_RUNNER_CACHE_ROOT: path.join(cache, "holder-runner"),
        CI_CACHE_SLOT: slotB,
        CI_CACHE_CLAIM_TOKEN: (fs.readFileSync(secondOut, "utf8").match(/cache_claim_token=(.*)/) || [])[1],
        CI_CACHE_MAX_GB: "30",
      },
    });
    assert.equal(releaseB.status, 0, releaseB.stderr || releaseB.stdout);
    fs.rmSync(work, { recursive: true, force: true });
  });

  it("expires a pid-less v0.4.1 claim when no matching worker is live, and keeps a live one", () => {
    const work = fs.mkdtempSync(path.join(os.tmpdir(), "local-cache-legacy-"));
    const cacheRoot = path.join(work, "cache");
    const liveRun = "424242";
    const worker = spawn("bash", ["-c", "exec -a Runner.Worker sleep 30"], {
      env: { ...process.env, GITHUB_RUN_ID: liveRun },
      stdio: "ignore",
    });
    const started = Date.now();
    while (Date.now() - started < 3000) {
      const cmd = spawnSync("bash", ["-c", `tr '\\0' ' ' < /proc/${worker.pid}/cmdline`], { encoding: "utf8" });
      if (String(cmd.stdout || "").includes("Runner.Worker")) {
        break;
      }
      sleepMs(50);
    }
    fs.mkdirSync(path.join(cacheRoot, "target-claims", "slot-0"), { recursive: true });
    fs.writeFileSync(
      path.join(cacheRoot, "target-claims", "slot-0", "owner"),
      `${liveRun} test ${Math.floor(Date.now() / 1000)}\n`,
    );
    fs.mkdirSync(path.join(cacheRoot, "target-claims", "slot-1"), { recursive: true });
    fs.writeFileSync(
      path.join(cacheRoot, "target-claims", "slot-1", "owner"),
      `424243 test ${Math.floor(Date.now() / 1000)}\n`,
    );
    fs.mkdirSync(path.join(cacheRoot, "target-claims", "slot-2"), { recursive: true });
    fs.writeFileSync(
      path.join(cacheRoot, "target-claims", "slot-2", "owner"),
      `local test ${Math.floor(Date.now() / 1000)}\n`,
    );
    const maintain = spawnSync("bash", [path.join(ROOT, "actions/runner-env/local-cache.sh"), "maintain", cacheRoot, "30"], {
      encoding: "utf8",
    });
    worker.kill();
    assert.equal(maintain.status, 0, maintain.stderr || maintain.stdout);
    assert.equal(fs.existsSync(path.join(cacheRoot, "target-claims", "slot-0", "owner")), true);
    assert.equal(fs.existsSync(path.join(cacheRoot, "target-claims", "slot-1")), false);
    assert.equal(fs.existsSync(path.join(cacheRoot, "target-claims", "slot-2", "owner")), true);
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
        INPUT_CARGO_SLOT: "true",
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

  it("trims a large hardlinked cache to budget in bounded time", () => {
    const work = fs.mkdtempSync(path.join(os.tmpdir(), "local-cache-trim-"));
    const cacheRoot = path.join(work, "cache");
    const uvCache = path.join(cacheRoot, "uv-cache");
    fs.mkdirSync(uvCache, { recursive: true });
    const fileCount = 2500;
    const fileBytes = 4096;
    const payload = Buffer.alloc(fileBytes, 7);
    for (let i = 0; i < fileCount; i += 1) {
      const original = path.join(uvCache, `pkg-${String(i).padStart(4, "0")}`);
      const linked = path.join(uvCache, `link-${String(i).padStart(4, "0")}`);
      fs.writeFileSync(original, payload);
      fs.linkSync(original, linked);
      const mtime = new Date(Date.UTC(2026, 0, 1, 0, 0, i));
      fs.utimesSync(original, mtime, mtime);
      fs.utimesSync(linked, mtime, mtime);
    }
    const before = spawnSync("du", ["-sb", uvCache], { encoding: "utf8" });
    assert.equal(before.status, 0, before.stderr || before.stdout);
    const beforeBytes = Number(String(before.stdout).trim().split(/\s+/)[0]);
    const budget = Math.floor(beforeBytes / 2);
    const started = Date.now();
    const trim = spawnSync(
      "bash",
      [
        "-c",
        '. "$1"; trim_dir_to_budget "$2" "$3"',
        "trim",
        path.join(ROOT, "actions/runner-env/local-cache.sh"),
        uvCache,
        String(budget),
      ],
      { encoding: "utf8", timeout: 20000 },
    );
    const elapsed = Date.now() - started;
    assert.equal(trim.status, 0, trim.stderr || trim.stdout);
    assert.ok(elapsed < 15000, `hardlinked trim took ${elapsed}ms`);
    const after = spawnSync("du", ["-sb", uvCache], { encoding: "utf8" });
    assert.equal(after.status, 0, after.stderr || after.stdout);
    const afterBytes = Number(String(after.stdout).trim().split(/\s+/)[0]);
    assert.ok(afterBytes <= budget, `trimmed size ${afterBytes} exceeded budget ${budget}`);
    assert.equal(fs.existsSync(path.join(uvCache, "pkg-0000")), false);
    assert.equal(fs.existsSync(path.join(uvCache, "link-0000")), false);
    assert.equal(fs.existsSync(path.join(uvCache, `pkg-${String(fileCount - 1).padStart(4, "0")}`)), true);

    const pwshRoot = path.join(work, "pwsh-cache");
    const pwshUv = path.join(pwshRoot, "uv-cache");
    fs.mkdirSync(pwshUv, { recursive: true });
    for (let i = 0; i < 400; i += 1) {
      const original = path.join(pwshUv, `pkg-${String(i).padStart(4, "0")}`);
      const linked = path.join(pwshUv, `link-${String(i).padStart(4, "0")}`);
      fs.writeFileSync(original, payload);
      fs.linkSync(original, linked);
      const mtime = new Date(Date.UTC(2026, 0, 1, 0, 0, i));
      fs.utimesSync(original, mtime, mtime);
      fs.utimesSync(linked, mtime, mtime);
    }
    const pwshStarted = Date.now();
    const pwshTrim = spawnSync(
      "pwsh",
      [
        "-NoProfile",
        "-Command",
        `. '${path.join(ROOT, "actions/runner-env/local-cache.ps1").replace(/'/g, "''")}'; Maintain-LocalCache -CacheRoot '${pwshRoot.replace(/'/g, "''")}' -MaxGb 0`,
      ],
      { encoding: "utf8", timeout: 20000 },
    );
    const pwshElapsed = Date.now() - pwshStarted;
    assert.equal(pwshTrim.status, 0, pwshTrim.stderr || pwshTrim.stdout);
    assert.ok(pwshElapsed < 15000, `PowerShell hardlinked trim took ${pwshElapsed}ms`);
    fs.rmSync(work, { recursive: true, force: true });
  });

  it("logs while waiting for the setup lock and fails when the wait times out", () => {
    const work = fs.mkdtempSync(path.join(os.tmpdir(), "local-cache-lock-wait-"));
    const cache = path.join(work, "cache");
    const cacheRoot = path.join(cache, "lock-wait-runner");
    fs.mkdirSync(cacheRoot, { recursive: true });
    const ready = path.join(work, "lock.ready");
    const lockPath = path.join(cacheRoot, ".setup.lock");
    const hold = spawn(
      "bash",
      ["-c", `exec 9>"${lockPath}"; flock -x 9; printf ready > "${ready}"; sleep 20`],
      { stdio: "ignore" },
    );
    waitForFile(ready, 5000);
    const envFile = path.join(work, "github.env");
    const outFile = path.join(work, "github.output");
    fs.writeFileSync(envFile, "");
    fs.writeFileSync(outFile, "");
    fs.writeFileSync(path.join(work, "github.path"), "");
    const setupEnv = {
      ...process.env,
      RUNNER_NAME: "lock-wait-runner",
      RUNNER_ENVIRONMENT: "self-hosted",
      GITHUB_ENV: envFile,
      GITHUB_PATH: path.join(work, "github.path"),
      GITHUB_OUTPUT: outFile,
      INPUT_RUST: "false",
      INPUT_PYTHON_UV: "false",
      INPUT_NODE: "false",
      INPUT_DOTNET: "false",
      INPUT_FORCE_ISOLATION: "true",
      INPUT_CARGO_SLOT: "true",
      INPUT_CACHE_ROOT: cache,
      INPUT_CACHE_MAX_GB: "30",
      CI_SETUP_LOCK_LOG_SEC: "1",
      CI_SETUP_LOCK_TIMEOUT_SEC: "3",
    };
    const timedOut = spawnSync("bash", [path.join(ROOT, "actions/runner-env/setup.sh")], {
      encoding: "utf8",
      timeout: 15000,
      env: setupEnv,
    });
    assert.notEqual(timedOut.status, 0);
    assert.match(`${timedOut.stdout}\n${timedOut.stderr}`, /waiting for setup lock/);
    assert.match(`${timedOut.stdout}\n${timedOut.stderr}`, /timed out after 3s waiting for setup lock/);
    assert.equal(fs.existsSync(path.join(cacheRoot, "target-claims", "slot-0")), false);

    hold.kill();
    const readyAgain = path.join(work, "lock2.ready");
    const holdAgain = spawn(
      "bash",
      ["-c", `exec 9>"${lockPath}"; flock -x 9; printf ready > "${readyAgain}"; sleep 4`],
      { stdio: "ignore" },
    );
    waitForFile(readyAgain, 5000);
    fs.writeFileSync(path.join(work, "github2.output"), "");
    fs.writeFileSync(path.join(work, "github2.env"), "");
    fs.writeFileSync(path.join(work, "github2.path"), "");
    const waited = spawnSync("bash", [path.join(ROOT, "actions/runner-env/setup.sh")], {
      encoding: "utf8",
      timeout: 20000,
      env: {
        ...setupEnv,
        CI_SETUP_LOCK_TIMEOUT_SEC: "20",
        GITHUB_OUTPUT: path.join(work, "github2.output"),
        GITHUB_ENV: path.join(work, "github2.env"),
        GITHUB_PATH: path.join(work, "github2.path"),
      },
    });
    holdAgain.kill();
    assert.equal(waited.status, 0, waited.stderr || waited.stdout);
    assert.match(`${waited.stdout}\n${waited.stderr}`, /waiting for setup lock/);
    fs.rmSync(work, { recursive: true, force: true });
  });

  it("logs while waiting for a held Windows cache lock", () => {
    const work = fs.mkdtempSync(path.join(os.tmpdir(), "local-cache-win-lock-log-"));
    const cacheRoot = path.join(work, "windows-lock-log-runner");
    const ready = path.join(work, "lock.ready");
    const hold = holdCacheLock(cacheRoot, ready, 12);
    waitForFile(ready, 5000);
    const envFile = path.join(work, "github.env");
    const outFile = path.join(work, "github.output");
    fs.writeFileSync(envFile, "");
    fs.writeFileSync(outFile, "");
    fs.writeFileSync(path.join(work, "github.path"), "");
    const setup = spawnSync("pwsh", ["-NoProfile", "-File", path.join(ROOT, "actions/runner-env/setup.ps1")], {
      encoding: "utf8",
      timeout: 30000,
      env: {
        ...process.env,
        RUNNER_NAME: "windows-lock-log-runner",
        RUNNER_ENVIRONMENT: "self-hosted",
        GITHUB_ENV: envFile,
        GITHUB_PATH: path.join(work, "github.path"),
        GITHUB_OUTPUT: outFile,
        INPUT_RUST: "false",
        INPUT_PYTHON_UV: "false",
        INPUT_NODE: "false",
        INPUT_DOTNET: "false",
        INPUT_FORCE_ISOLATION: "true",
        INPUT_CARGO_SLOT: "true",
        INPUT_CACHE_ROOT: work,
        INPUT_CACHE_MAX_GB: "30",
        USERPROFILE: work,
        CI_SETUP_LOCK_LOG_SEC: "1",
        CI_SETUP_LOCK_TIMEOUT_SEC: "20",
      },
    });
    hold.kill();
    assert.equal(setup.status, 0, setup.stderr || setup.stdout);
    assert.match(`${setup.stdout}\n${setup.stderr}`, /waiting for setup lock/);
    fs.rmSync(work, { recursive: true, force: true });
  });
});

