"use strict";

const { saveRecord, trustFor, findRecord } = require("../lib/reuse-store");
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { loadConfig, buildMap, writeMap, selectTests, readMap } = require("../lib/test-select");
const { computeReuseKey, reuseDecision, } = require("../lib/result-reuse");
const { scoreWouldHaveMissed, reportReuseLookup, scoreReuseMatch } = require("../lib/report-mode");
const { buildSummary } = require("../actions/ci-summary/src/index");

const PYTEST_FIXTURE = path.resolve(__dirname, "..", "fixtures", "report-mode-pytest");
const CARGO_FIXTURE = path.resolve(__dirname, "..", "fixtures", "report-mode-cargo");
const ROOT = path.resolve(__dirname, "..");

/**
 * @param {string} dir
 * @param {string[]} args
 */
function git(dir, args) {
  const result = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
  if (result.status !== 0) {
    throw new Error(result.stderr || result.stdout);
  }
}

/**
 * @param {string} from
 * @param {string} to
 */
function copyDir(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    if (entry.name === "target" || entry.name === "__pycache__" || entry.name === ".pytest_cache") {
      continue;
    }
    const src = path.join(from, entry.name);
    const dest = path.join(to, entry.name);
    if (entry.isDirectory()) {
      copyDir(src, dest);
    } else {
      fs.copyFileSync(src, dest);
    }
  }
}

function preparedPytestRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "report-pytest-"));
  copyDir(PYTEST_FIXTURE, dir);
  git(dir, ["init", "-q", "-b", "main"]);
  git(dir, ["config", "user.email", "ci@example.com"]);
  git(dir, ["config", "user.name", "ci"]);
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "-m", "base"]);
  const config = loadConfig(dir, ".ci/test-select.json");
  writeMap(path.join(dir, ".ci/test-select-map.json"), buildMap(dir, config, { sourceRun: "1", commit: "base" }));
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "-m", "map"]);
  return {
    dir,
    config,
    base: spawnSync("git", ["rev-parse", "HEAD"], { cwd: dir, encoding: "utf8" }).stdout.trim(),
  };
}

function preparedCargoRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "report-cargo-"));
  copyDir(CARGO_FIXTURE, dir);
  git(dir, ["init", "-q", "-b", "main"]);
  git(dir, ["config", "user.email", "ci@example.com"]);
  git(dir, ["config", "user.name", "ci"]);
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "-m", "base"]);
  const config = loadConfig(dir, ".ci/test-select.json");
  writeMap(path.join(dir, ".ci/test-select-map.json"), buildMap(dir, config, { sourceRun: "1", commit: "base" }));
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "-m", "map"]);
  return {
    dir,
    config,
    base: spawnSync("git", ["rev-parse", "HEAD"], { cwd: dir, encoding: "utf8" }).stdout.trim(),
  };
}

/**
 * @param {string} script
 * @param {Record<string, string>} env
 * @param {string} cwd
 */
function runAction(script, env, cwd) {
  return spawnSync(process.execPath, [script], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, ...env },
  });
}

describe("v0.4.2 report mode", () => {
  it("never skips a reuse decision in report mode", () => {
    const reported = reportReuseLookup({
      skip: true,
      outcome: "reused",
      reason: "reused from run 77",
      reused_from_run: "77",
    });
    assert.equal(reported.skip, false);
    assert.equal(reported.outcome, "ran");
    assert.equal(reported.would_reuse, true);
    assert.equal(reported.reused_from_run, "77");
    assert.equal(scoreReuseMatch({ would_reuse: true, real_result: "success" }).reuse_would_have_been_correct, true);
    assert.equal(scoreReuseMatch({ would_reuse: true, real_result: "failure" }).reuse_would_have_been_correct, false);
  });

  it("runs the full pytest suite and surfaces a would-have-missed failure", () => {
    const { dir, config, base } = preparedPytestRepo();
    fs.writeFileSync(path.join(dir, "pkg_a/__init__.py"), "def add(left, right):\n    return left + right\n");
    git(dir, ["add", "-A"]);
    git(dir, ["commit", "-q", "-m", "change a"]);
    const decision = selectTests({
      workdir: dir,
      config,
      map: readMap(path.join(dir, ".ci/test-select-map.json")),
      eventName: "pull_request",
      ref: "refs/pull/1/merge",
      integrationBranch: "main",
      baseSha: base,
    });
    assert.equal(decision.mode, "subset");
    assert.deepEqual(decision.selected, ["tests/test_a.py"]);

    const selectOut = path.join(dir, "test-select.json");
    const selected = runAction(
      path.join(ROOT, "actions/test-select/src/index.js"),
      {
        INPUT_CONFIG: ".ci/test-select.json",
        "INPUT_WORKING-DIRECTORY": dir,
        "INPUT_EVENT-NAME": "pull_request",
        INPUT_REF: "refs/pull/1/merge",
        "INPUT_INTEGRATION-BRANCH": "main",
        "INPUT_BASE-SHA": base,
        "INPUT_SELECT-MODE": "report",
        "INPUT_OUTPUT-PATH": "test-select.json",
        GITHUB_EVENT_NAME: "pull_request",
        GITHUB_EVENT_PATH: "",
      },
      dir,
    );
    assert.equal(selected.status, 0, selected.stderr || selected.stdout);
    const report = JSON.parse(fs.readFileSync(selectOut, "utf8"));
    assert.equal(report.select_mode, "report");
    assert.equal(report.ran, "full");
    assert.equal(report.mode, "subset", report.reason);

    fs.writeFileSync(
      path.join(dir, "tests/test_b.py"),
      "from pkg_b import mul\n\n\ndef test_muls() -> None:\n    assert mul(2, 3) == 7\n",
    );
    const junitPath = path.join(dir, "junit.xml");
    const ran = spawnSync("python3", ["-m", "pytest", "-q", `--junitxml=${junitPath}`], {
      cwd: dir,
      encoding: "utf8",
    });
    assert.notEqual(ran.status, 0);
    assert.match(ran.stdout + ran.stderr, /test_b|test_muls/);

    const scored = scoreWouldHaveMissed(
      { mode: decision.mode, selected: decision.selected, language: "pytest" },
      junitPath,
    );
    assert.equal(scored.ran, "full");
    assert.equal(scored.would_have_missed, true);
    assert.equal(scored.missed_tests.some((id) => id.includes("test_b") || id.includes("test_muls")), true);

    const scoredAction = runAction(
      path.join(ROOT, "actions/test-select/src/index.js"),
      {
        "INPUT_WORKING-DIRECTORY": dir,
        INPUT_PHASE: "score",
        "INPUT_SELECT-MODE": "report",
        "INPUT_JUNIT-PATH": junitPath,
        "INPUT_OUTPUT-PATH": "test-select.json",
      },
      dir,
    );
    assert.equal(scoredAction.status, 0, scoredAction.stderr || scoredAction.stdout);
    const scoredReport = JSON.parse(fs.readFileSync(selectOut, "utf8"));
    assert.equal(scoredReport.would_have_missed, true);
    assert.equal(scoredReport.ran, "full");

    const summary = buildSummary({
      needs: { test: { result: "failure" }, "ci-gate": { result: "failure" } },
      junitDir: path.join(os.tmpdir(), "missing-junit-report"),
      logDir: path.join(os.tmpdir(), "missing-logs-report"),
      env: { GITHUB_REPOSITORY: "example/app" },
      testSelection: scoredReport,
    });
    assert.equal(summary.test_selection.would_have_missed, true);
    assert.equal(summary.test_selection.select_mode, "report");
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("runs the full cargo workspace and surfaces a would-have-missed failure", () => {
    const { dir, config, base } = preparedCargoRepo();
    fs.writeFileSync(
      path.join(dir, "crates/alpha/src/lib.rs"),
      "pub fn add(left: i32, right: i32) -> i32 {\n    left + right\n}\n\n#[cfg(test)]\nmod tests {\n    use super::add;\n\n    #[test]\n    fn adds() {\n        assert_eq!(add(1, 2), 3);\n    }\n}\n// report-mode fixture change\n",
    );
    git(dir, ["add", "-A"]);
    git(dir, ["commit", "-q", "-m", "change alpha"]);
    const decision = selectTests({
      workdir: dir,
      config,
      map: readMap(path.join(dir, ".ci/test-select-map.json")),
      eventName: "pull_request",
      ref: "refs/pull/1/merge",
      integrationBranch: "main",
      baseSha: base,
    });
    assert.equal(decision.mode, "subset");
    assert.equal(decision.selected.includes("gamma"), false);
    assert.equal(decision.selected.includes("alpha"), true);

    fs.writeFileSync(
      path.join(dir, "crates/gamma/src/lib.rs"),
      "pub fn ping() -> &'static str {\n    \"gamma\"\n}\n\n#[cfg(test)]\nmod tests {\n    use super::ping;\n\n    #[test]\n    fn pings() {\n        assert_eq!(ping(), \"planted\");\n    }\n}\n",
    );
    const ran = spawnSync("cargo", ["test", "--workspace", "--offline"], {
      cwd: dir,
      encoding: "utf8",
    });
    assert.notEqual(ran.status, 0);
    assert.match(ran.stdout + ran.stderr, /pings|planted/);

    const junitPath = path.join(dir, "junit.xml");
    fs.writeFileSync(
      junitPath,
      `<?xml version="1.0" encoding="UTF-8"?>
<testsuite name="workspace" tests="3" failures="1">
  <testcase classname="alpha" name="adds"/>
  <testcase classname="beta" name="doubles_the_sum"/>
  <testcase classname="gamma" name="pings">
    <failure message="assertion failed">assertion failed</failure>
  </testcase>
</testsuite>
`,
    );
    const scored = scoreWouldHaveMissed(
      { mode: decision.mode, selected: decision.selected, language: "cargo" },
      junitPath,
    );
    assert.equal(scored.would_have_missed, true);
    assert.equal(scored.missed_tests.some((id) => id.includes("gamma") || id.includes("pings")), true);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("records would-reuse and still runs the job", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "report-reuse-"));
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
    const records = fs.mkdtempSync(path.join(os.tmpdir(), "report-reuse-store-"));
    const previousRepo = process.env.GITHUB_REPOSITORY;
    process.env.GITHUB_REPOSITORY = "example/app";
    const key = computeReuseKey({
      jobId: "test",
      command: "pytest",
      inputs: ["app.py"],
      workdir: dir,
      reuseConfigPath: ".ci/reuse.json",
      workflowPath: ".github/workflows/fast-gate.yml",
      ciWorkflowsSha: "abc",
      repository: "example/app",
      extra: {},
    });
    saveRecord(
      { root: records, repository: "example/app", trust: trustFor({ GITHUB_EVENT_NAME: "push", GITHUB_REF: "refs/heads/main" }) },
      { key: key.key, run_id: "77", run_attempt: 1, commit: "abc" },
      {},
    );
    const inspected = findRecord(
      { root: records, repository: "example/app", trust: trustFor({ GITHUB_EVENT_NAME: "pull_request" }) },
      key.key,
    );
    const enforce = reuseDecision({
      eligible: true,
      reason: "eligible",
      record: inspected.record,
      fork: false,
      tampered: inspected.tampered,
    });
    assert.equal(enforce.skip, true);

    const lookup = runAction(
      path.join(ROOT, "actions/result-reuse/src/index.js"),
      {
        INPUT_MODE: "lookup",
        "INPUT_REUSE-MODE": "report",
        "INPUT_JOB-ID": "test",
        INPUT_COMMAND: "pytest",
        "INPUT_WORKING-DIRECTORY": dir,
        INPUT_CONFIG: ".ci/reuse.json",
        "INPUT_RECORD-DIR": records,
        "INPUT_WORKFLOW-PATH": ".github/workflows/fast-gate.yml",
        "INPUT_CI-WORKFLOWS-SHA": "abc",
        GITHUB_REPOSITORY: "example/app",
        GITHUB_EVENT_NAME: "pull_request",
        GITHUB_EVENT_PATH: "",
      },
      dir,
    );
    assert.equal(lookup.status, 0, lookup.stderr || lookup.stdout);
    const report = JSON.parse(fs.readFileSync(path.join(dir, "result-reuse.json"), "utf8"));
    assert.equal(report.skip, false);
    assert.equal(report.outcome, "ran");
    assert.equal(report.would_reuse, true);
    assert.equal(report.reused_from_run, "77");
    assert.equal(report.reuse_mode, "report");

    const verify = runAction(
      path.join(ROOT, "actions/result-reuse/src/index.js"),
      {
        INPUT_MODE: "verify",
        "INPUT_REUSE-MODE": "report",
        "INPUT_JOB-ID": "test",
        "INPUT_WORKING-DIRECTORY": dir,
        "INPUT_JOB-RESULT": "success",
      },
      dir,
    );
    assert.equal(verify.status, 0, verify.stderr || verify.stdout);
    const verified = JSON.parse(fs.readFileSync(path.join(dir, "result-reuse.json"), "utf8"));
    assert.equal(verified.skip, false);
    assert.equal(verified.real_result, "success");
    assert.equal(verified.reuse_would_have_been_correct, true);

    const summary = buildSummary({
      needs: { test: { result: "success" }, "ci-gate": { result: "success" } },
      junitDir: path.join(os.tmpdir(), "missing-junit-reuse"),
      logDir: path.join(os.tmpdir(), "missing-logs-reuse"),
      env: { GITHUB_REPOSITORY: "example/app" },
      resultReuse: verified,
    });
    assert.equal(summary.result_reuse.would_reuse, true);
    assert.equal(summary.result_reuse.reuse_would_have_been_correct, true);

    if (previousRepo === undefined) {
      delete process.env.GITHUB_REPOSITORY;
    } else {
      process.env.GITHUB_REPOSITORY = previousRepo;
    }
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(records, { recursive: true, force: true });
  });
});
