"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { parseWorkCountFile, loadWorkCounts } = require("../lib/counts");
const { inspectRecord, restoreSuccess, computeReuseKey } = require("../lib/result-reuse");
const { evaluate } = require("../actions/ci-gate/src/index");

const ROOT = path.resolve(__dirname, "..");
const RELEASES = [
  { name: "v0.4.5", sha: "3d1a9aec8141926b7481a04f4b1978fcc4b05562" },
  { name: "v0.4.3", sha: "955617a5f83ed980b78c052a7e50e01f674e9d21" },
  { name: "v0.4.2", sha: "ab79f34f38277e1da71f154fd0e32462a5b68d64" },
  { name: "v0.4.1", sha: "c3feff2ed7bdd75cb8e94c74b441160421e5886b" },
];

/**
 * @param {string} dir
 * @param {string[]} args
 */
function git(dir, args) {
  const result = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr || result.stdout}`);
  }
  return result.stdout.trim();
}

/**
 * @param {string} sha
 * @returns {boolean}
 */
function hasCommit(sha) {
  return spawnSync("git", ["cat-file", "-t", sha], { cwd: ROOT, encoding: "utf8" }).status === 0;
}

/**
 * @param {{ name: string, sha: string }} release
 */
function ensureCommit(release) {
  if (hasCommit(release.sha)) {
    return;
  }
  spawnSync("git", ["fetch", "--depth=1", "origin", `refs/tags/${release.name}:refs/tags/${release.name}`], {
    cwd: ROOT,
    encoding: "utf8",
  });
  if (!hasCommit(release.sha)) {
    spawnSync("git", ["fetch", "--depth=1", "origin", release.sha], { cwd: ROOT, encoding: "utf8" });
  }
  if (!hasCommit(release.sha)) {
    throw new Error(`previous release ${release.name} (${release.sha}) is not available`);
  }
}

/**
 * @param {{ name: string, sha: string }} release
 * @returns {string}
 */
function extractRelease(release) {
  ensureCommit(release);
  const peeled = git(ROOT, ["rev-parse", `${release.sha}^{commit}`]);
  assert.equal(peeled, release.sha);
  const dest = fs.mkdtempSync(path.join(os.tmpdir(), "prev-release-"));
  const archive = spawnSync("git", ["archive", release.sha], {
    cwd: ROOT,
    encoding: "buffer",
    maxBuffer: 50 * 1024 * 1024,
  });
  if (archive.status !== 0) {
    throw new Error(`git archive ${release.sha} failed`);
  }
  const tar = spawnSync("tar", ["-x", "-C", dest], { input: archive.stdout });
  if (tar.status !== 0) {
    throw new Error(`extract ${release.sha} failed: ${tar.stderr}`);
  }
  return dest;
}

/**
 * @returns {string}
 */
function callerRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cross-caller-"));
  git(dir, ["init", "-q", "-b", "main"]);
  git(dir, ["config", "user.email", "ci@example.com"]);
  git(dir, ["config", "user.name", "ci"]);
  fs.writeFileSync(path.join(dir, "app.py"), "x = 1\n");
  fs.mkdirSync(path.join(dir, ".ci"));
  fs.writeFileSync(path.join(dir, ".ci/reuse.json"), JSON.stringify({ jobs: { test: { inputs: ["app.py"] } } }));
  fs.mkdirSync(path.join(dir, ".github/workflows"), { recursive: true });
  fs.writeFileSync(path.join(dir, ".github/workflows/fast-gate.yml"), "name: fast-gate\n");
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "-m", "base"]);
  return dir;
}

/**
 * @param {string} filePath
 * @returns {string}
 */
function outputValue(filePath, name) {
  const text = fs.readFileSync(filePath, "utf8");
  const match = text.match(new RegExp(`^${name}=(.*)$`, "m"));
  return match ? match[1].trim() : "";
}

const gateNeeds = {
  changes: { result: "success", outputs: { run_heavy: "true", docs_only: "false" } },
  docs: { result: "success" },
  lint: { result: "success" },
  test: { result: "success" },
  build: { result: "success" },
};

const gateCommands = { lint: "lint", test: "test", build: "build" };

describe("cross-version artifacts", () => {
  for (const release of RELEASES) {
    it(`accepts ${release.name} work-count, reuse, selection, and summary artifacts`, () => {
      const prev = extractRelease(release);
      const work = fs.mkdtempSync(path.join(os.tmpdir(), "cross-work-"));
      const junit = path.join(work, "junit.xml");
      fs.copyFileSync(path.join(ROOT, "test/fixtures/counts/junit-pass.xml"), junit);
      const countPath = path.join(work, "work-count-test.json");
      const counted = spawnSync(process.execPath, [path.join(prev, "actions/work-count/src/index.js")], {
        encoding: "utf8",
        env: {
          ...process.env,
          INPUT_JOB: "test",
          INPUT_MODE: "count",
          "INPUT_JUNIT-PATH": junit,
          "INPUT_OUTPUT-PATH": countPath,
        },
      });
      assert.equal(counted.status, 0, counted.stderr || counted.stdout);
      const parsed = parseWorkCountFile(fs.readFileSync(countPath, "utf8"), "test");
      assert.equal(parsed.status, "counted");
      assert.equal(parsed.executed, 4);
      const loaded = loadWorkCounts(work);
      const gate = evaluate(gateNeeds, {
        ...gateCommands,
        zeroWorkGuard: "enforce",
        zeroWorkJobs: ["test"],
        workCounts: loaded,
      });
      assert.equal(gate.ok, true, JSON.stringify(gate.rows));

      const caller = callerRepo();
      const records = path.join(work, "records");
      const recorded = spawnSync(process.execPath, [path.join(prev, "actions/result-reuse/src/index.js")], {
        cwd: caller,
        encoding: "utf8",
        env: {
          ...process.env,
          GITHUB_REPOSITORY: "example/app",
          GITHUB_RUN_ID: "77",
          INPUT_MODE: "record",
          "INPUT_JOB-ID": "test",
          INPUT_COMMAND: 'python3 -c "import app"',
          "INPUT_WORKING-DIRECTORY": caller,
          "INPUT_RECORD-DIR": records,
          "INPUT_CI-WORKFLOWS-SHA": "abc",
          "INPUT_EXTRA-JSON": "{}",
          "INPUT_JUNIT-PATH": junit,
          "INPUT_WORK-COUNT-PATH": countPath,
        },
      });
      assert.equal(recorded.status, 0, recorded.stderr || recorded.stdout);
      const keyFile = fs.readdirSync(records).find((name) => name.endsWith(".json") && !name.includes("work-count"));
      assert.ok(keyFile);
      const key = keyFile.replace(/\.json$/, "");
      const previousRepo = process.env.GITHUB_REPOSITORY;
      process.env.GITHUB_REPOSITORY = "example/app";
      const inspected = inspectRecord(records, key);
      assert.equal(inspected.tampered, false);
      assert.ok(inspected.record);
      const restored = path.join(work, "restored.xml");
      assert.equal(
        restoreSuccess(records, key, { junitPath: restored, workCountPath: path.join(work, "restored-count.json") }).ok,
        true,
      );
      const currentKey = computeReuseKey({
        jobId: "test",
        command: 'python3 -c "import app"',
        inputs: ["app.py"],
        workdir: caller,
        reuseConfigPath: ".ci/reuse.json",
        workflowPath: ".github/workflows/fast-gate.yml",
        ciWorkflowsSha: "abc",
        extra: {},
        repository: "example/app",
      });
      // v0.5 keys cover the whole tree. Older records stay readable above but
      // are never reused, because their hash is unkeyed.
      assert.notEqual(currentKey.key, key);

      const lookupOut = path.join(work, "lookup.out");
      fs.writeFileSync(lookupOut, "");
      const lookup = spawnSync(process.execPath, [path.join(ROOT, "actions/result-reuse/src/index.js")], {
        cwd: caller,
        encoding: "utf8",
        env: {
          ...process.env,
          GITHUB_REPOSITORY: "example/app",
          GITHUB_OUTPUT: lookupOut,
          INPUT_MODE: "lookup",
          "INPUT_REUSE-MODE": "enforce",
          "INPUT_JOB-ID": "test",
          INPUT_COMMAND: 'python3 -c "import app"',
          "INPUT_WORKING-DIRECTORY": caller,
          "INPUT_RECORD-DIR": records,
          "INPUT_CI-WORKFLOWS-SHA": "abc",
          "INPUT_EXTRA-JSON": "{}",
          "INPUT_JUNIT-PATH": path.join(work, "lookup.xml"),
          "INPUT_WORK-COUNT-PATH": path.join(work, "lookup-count.json"),
        },
      });
      assert.equal(lookup.status, 0, lookup.stderr || lookup.stdout);
      assert.equal(outputValue(lookupOut, "skip"), "false");
      assert.equal(outputValue(lookupOut, "key"), currentKey.key);

      const shadowOut = path.join(work, "shadow.out");
      fs.writeFileSync(shadowOut, "");
      const shadow = spawnSync(process.execPath, [path.join(ROOT, "actions/shadow-reuse/src/index.js")], {
        cwd: caller,
        encoding: "utf8",
        env: {
          ...process.env,
          GITHUB_REPOSITORY: "example/app",
          GITHUB_OUTPUT: shadowOut,
          "INPUT_JOB-ID": "test",
          INPUT_COMMAND: 'python3 -c "import app"',
          "INPUT_WORKING-DIRECTORY": caller,
          "INPUT_BASE-SHA": git(caller, ["rev-parse", "HEAD"]),
          "INPUT_RECORD-DIR": records,
          "INPUT_CI-WORKFLOWS-SHA": "abc",
          "INPUT_EXTRA-JSON": "{}",
        },
      });
      assert.equal(shadow.status, 0, shadow.stderr || shadow.stdout);
      assert.equal(outputValue(shadowOut, "key"), currentKey.key);
      assert.equal(outputValue(shadowOut, "prediction"), "would-run");

      if (previousRepo === undefined) {
        delete process.env.GITHUB_REPOSITORY;
      } else {
        process.env.GITHUB_REPOSITORY = previousRepo;
      }

      const selectOut = path.join(work, "test-select.json");
      const selectGithubOut = path.join(work, "select.out");
      fs.writeFileSync(selectGithubOut, "");
      const selected = spawnSync(process.execPath, [path.join(prev, "actions/test-select/src/index.js")], {
        cwd: caller,
        encoding: "utf8",
        env: {
          ...process.env,
          GITHUB_OUTPUT: selectGithubOut,
          "INPUT_WORKING-DIRECTORY": caller,
          "INPUT_EVENT-NAME": "push",
          INPUT_REF: "refs/heads/main",
          "INPUT_OUTPUT-PATH": selectOut,
        },
      });
      assert.equal(selected.status, 0, selected.stderr || selected.stdout);
      assert.equal(fs.existsSync(selectOut), true);
      const selection = JSON.parse(fs.readFileSync(selectOut, "utf8"));
      assert.equal(typeof selection.mode, "string");

      const summaryPath = path.join(work, "ci-summary.json");
      const summary = spawnSync(process.execPath, [path.join(prev, "actions/ci-summary/src/index.js")], {
        encoding: "utf8",
        env: {
          ...process.env,
          "INPUT_NEEDS-JSON": JSON.stringify({ test: { result: "success" } }),
          "INPUT_JUNIT-DIR": work,
          "INPUT_OUTPUT-PATH": summaryPath,
          "INPUT_WORK-COUNT-DIR": work,
          "INPUT_ZERO-WORK-GUARD": "enforce",
          "INPUT_ZERO-WORK-JOBS": "test",
          "INPUT_TEST-SELECT-JSON": selectOut,
          "INPUT_RESULT-REUSE-JSON": path.join(caller, "result-reuse.json"),
        },
      });
      assert.equal(summary.status, 0, summary.stderr || summary.stdout);
      const previousSummary = JSON.parse(fs.readFileSync(summaryPath, "utf8"));
      assert.equal(["1.0.0", "1.1.0", "1.2.0", "1.3.0"].includes(previousSummary.schema_version), true);

      const currentSummary = path.join(work, "current-summary.json");
      const consumed = spawnSync(process.execPath, [path.join(ROOT, "actions/ci-summary/src/index.js")], {
        encoding: "utf8",
        env: {
          ...process.env,
          "INPUT_NEEDS-JSON": JSON.stringify({ test: { result: "success" } }),
          "INPUT_JUNIT-DIR": work,
          "INPUT_OUTPUT-PATH": currentSummary,
          "INPUT_WORK-COUNT-DIR": work,
          "INPUT_ZERO-WORK-GUARD": "enforce",
          "INPUT_ZERO-WORK-JOBS": "test",
          "INPUT_TEST-SELECT-JSON": selectOut,
          "INPUT_RESULT-REUSE-JSON": path.join(caller, "result-reuse.json"),
        },
      });
      assert.equal(consumed.status, 0, consumed.stderr || consumed.stdout);
      const current = JSON.parse(fs.readFileSync(currentSummary, "utf8"));
      assert.equal(current.schema_version, "1.3.0");
      assert.equal(current.jobs.find((job) => job.job === "test").work.executed, 4);
      assert.equal(current.test_selection.mode, selection.mode);

      fs.rmSync(prev, { recursive: true, force: true });
      fs.rmSync(work, { recursive: true, force: true });
      fs.rmSync(caller, { recursive: true, force: true });
    });
  }

  it("stays fail-closed on malformed previous-format artifacts", () => {
    const bad = parseWorkCountFile("{not json", "test");
    assert.equal(bad.status, "error");
    const missing = parseWorkCountFile(JSON.stringify({ status: "counted" }), "test");
    assert.equal(missing.status, "counted");
    assert.equal(missing.executed, null);
    const gate = evaluate(gateNeeds, {
      ...gateCommands,
      zeroWorkGuard: "enforce",
      zeroWorkJobs: ["test"],
      workCounts: { test: missing },
    });
    assert.equal(gate.ok, false);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cross-tamper-"));
    fs.writeFileSync(path.join(dir, "deadbeef.json"), JSON.stringify({ key: "deadbeef", result: "success" }));
    const previousRepo = process.env.GITHUB_REPOSITORY;
    process.env.GITHUB_REPOSITORY = "example/app";
    const inspected = inspectRecord(dir, "deadbeef");
    assert.equal(inspected.tampered, true);
    assert.equal(restoreSuccess(dir, "deadbeef", { junitPath: path.join(dir, "out.xml") }).ok, false);
    if (previousRepo === undefined) {
      delete process.env.GITHUB_REPOSITORY;
    } else {
      process.env.GITHUB_REPOSITORY = previousRepo;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("lets a v0.4.4 post step release a slot claimed by v0.4.3 setup", () => {
    const prev = extractRelease(RELEASES[1]);
    const work = fs.mkdtempSync(path.join(os.tmpdir(), "cross-slot-"));
    const cache = path.join(work, "cache");
    const outFile = path.join(work, "github.output");
    fs.writeFileSync(outFile, "");
    fs.writeFileSync(path.join(work, "github.env"), "");
    fs.writeFileSync(path.join(work, "github.path"), "");
    const setup = spawnSync("bash", [path.join(prev, "actions/runner-env/setup.sh")], {
      encoding: "utf8",
      env: {
        ...process.env,
        RUNNER_NAME: "cross-runner",
        RUNNER_ENVIRONMENT: "self-hosted",
        GITHUB_ENV: path.join(work, "github.env"),
        GITHUB_PATH: path.join(work, "github.path"),
        GITHUB_OUTPUT: outFile,
        INPUT_FORCE_ISOLATION: "true",
        INPUT_CACHE_ROOT: cache,
        INPUT_CACHE_MAX_GB: "30",
      },
    });
    assert.equal(setup.status, 0, setup.stderr || setup.stdout);
    const slot = outputValue(outFile, "cache_slot");
    const cacheRoot = outputValue(outFile, "cache_root");
    assert.equal(slot, "0");
    assert.equal(fs.existsSync(path.join(cacheRoot, "target-claims", "slot-0")), true);
    const release = spawnSync(process.execPath, [path.join(ROOT, "actions/runner-env/src/post.js")], {
      encoding: "utf8",
      env: {
        ...process.env,
        STATE_cache_root: cacheRoot,
        STATE_cache_slot: slot,
        STATE_cache_max_gb: "30",
      },
    });
    assert.equal(release.status, 0, release.stderr || release.stdout);
    assert.equal(fs.existsSync(path.join(cacheRoot, "target-claims", "slot-0")), false);
    fs.rmSync(prev, { recursive: true, force: true });
    fs.rmSync(work, { recursive: true, force: true });
  });

  it("counts cargo output on this release and still reads a v0.4.3 JUnit work-count", () => {
    const prev = extractRelease(RELEASES[1]);
    const work = fs.mkdtempSync(path.join(os.tmpdir(), "cross-cargo-"));
    const cargoOut = path.join(work, "cargo.txt");
    fs.copyFileSync(path.join(ROOT, "test/fixtures/counts/cargo-pass.txt"), cargoOut);
    const currentDir = path.join(work, "current");
    fs.mkdirSync(currentDir);
    const currentCount = path.join(currentDir, "work-count-test.json");
    const current = spawnSync(process.execPath, [path.join(ROOT, "actions/work-count/src/index.js")], {
      encoding: "utf8",
      env: {
        ...process.env,
        INPUT_JOB: "test",
        INPUT_MODE: "count",
        "INPUT_RUNNER-OUTPUT-PATH": cargoOut,
        "INPUT_RUNNER-KIND": "cargo",
        "INPUT_OUTPUT-PATH": currentCount,
      },
    });
    assert.equal(current.status, 0, current.stderr || current.stdout);
    const cargoCount = parseWorkCountFile(fs.readFileSync(currentCount, "utf8"), "test");
    assert.equal(cargoCount.status, "counted");
    assert.equal(cargoCount.executed, 3);

    const previousCounts = require(path.join(prev, "lib/counts.js"));
    const previousLoaded = previousCounts.loadWorkCounts(currentDir);
    assert.equal(previousLoaded.test.executed, 3);
    const previousSummary = path.join(work, "prev-summary.json");
    const prevConsumed = spawnSync(process.execPath, [path.join(prev, "actions/ci-summary/src/index.js")], {
      encoding: "utf8",
      env: {
        ...process.env,
        "INPUT_NEEDS-JSON": JSON.stringify({ test: { result: "success" } }),
        "INPUT_JUNIT-DIR": work,
        "INPUT_OUTPUT-PATH": previousSummary,
        "INPUT_WORK-COUNT-DIR": currentDir,
        "INPUT_ZERO-WORK-GUARD": "enforce",
        "INPUT_ZERO-WORK-JOBS": "test",
      },
    });
    assert.equal(prevConsumed.status, 0, prevConsumed.stderr || prevConsumed.stdout);
    const prevDoc = JSON.parse(fs.readFileSync(previousSummary, "utf8"));
    assert.equal(prevDoc.jobs.find((job) => job.job === "test").work.executed, 3);

    const junit = path.join(work, "junit.xml");
    fs.copyFileSync(path.join(ROOT, "test/fixtures/counts/junit-pass.xml"), junit);
    const prevDir = path.join(work, "prev");
    fs.mkdirSync(prevDir, { recursive: true });
    const prevCount = path.join(prevDir, "work-count-test.json");
    const previous = spawnSync(process.execPath, [path.join(prev, "actions/work-count/src/index.js")], {
      encoding: "utf8",
      env: {
        ...process.env,
        INPUT_JOB: "test",
        INPUT_MODE: "count",
        "INPUT_JUNIT-PATH": junit,
        "INPUT_OUTPUT-PATH": prevCount,
      },
    });
    assert.equal(previous.status, 0, previous.stderr || previous.stdout);
    const loaded = loadWorkCounts(prevDir);
    assert.equal(loaded.test.executed, 4);
    fs.rmSync(prev, { recursive: true, force: true });
    fs.rmSync(work, { recursive: true, force: true });
  });
});
