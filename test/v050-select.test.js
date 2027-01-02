"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { parseConfig, buildMap, writeMap, selectTests, rewriteProblem } = require("../lib/test-select");
const { scoreWouldHaveMissed, scoreReuseMatch } = require("../lib/report-mode");
const { classify, upperBound, aggregate, ledgerPath, readLedger, appendLedger, collectReports } = require("../lib/escape-ledger");

const ROOT = path.resolve(__dirname, "..");
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "v050-select-"));
const PR = { GITHUB_EVENT_NAME: "pull_request", GITHUB_REF: "refs/pull/1/merge" };
const MAIN = { GITHUB_EVENT_NAME: "push", GITHUB_REF: "refs/heads/main" };

function git(dir, ...args) {
  const ran = spawnSync("git", ["-c", "user.email=ci@example.com", "-c", "user.name=ci", ...args], { cwd: dir, encoding: "utf8" });
  assert.equal(ran.status, 0, ran.stderr);
  return ran.stdout.trim();
}
function put(dir, rel, text) {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), text);
}
function commit(dir) {
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "c");
  return git(dir, "rev-parse", "HEAD");
}
const BASE = {
  "src/a.py": "A = 1\n",
  "src/b.py": "B = 1\n",
  "tests/test_a.py": "import a\n",
  "tests/test_b.py": "import b\n",
  "tests/test_c.py": "X = 1\n",
  "tests/test_d.py": "Y = 1\n",
};
function setup(files, extra = {}, changed = "src/a.py") {
  const dir = tmp();
  const raw = { language: "pytest", source_roots: ["src"], test_roots: ["tests"], ...extra };
  put(dir, ".ci/test-select.json", JSON.stringify(raw));
  for (const [rel, text] of Object.entries({ ...BASE, ...files })) put(dir, rel, text);
  return finish(dir, raw, changed);
}
function finish(dir, raw, changed) {
  git(dir, "init", "-q", "-b", "main");
  const base = commit(dir);
  const config = parseConfig(raw);
  const map = buildMap(dir, config, {});
  fs.appendFileSync(path.join(dir, changed), changed.endsWith(".rs") ? "\n// edit\n" : "\n# edit\n");
  commit(dir);
  const decide = () => selectTests({ workdir: dir, config, map, eventName: "pull_request", ref: "refs/pull/1/merge", integrationBranch: "main", baseSha: base });
  return { dir, base, map, decide };
}
function cargo(edit, changed = "crates/gamma/src/lib.rs") {
  const dir = tmp();
  fs.cpSync(path.join(ROOT, "fixtures/cargo-workspace"), dir, { recursive: true, filter: (f) => path.basename(f) !== "target" });
  edit(dir);
  return finish(dir, JSON.parse(fs.readFileSync(path.join(dir, ".ci/test-select.json"), "utf8")), changed);
}
function action(dir, env, inputs) {
  const out = path.join(tmp(), "out");
  fs.writeFileSync(out, "");
  const vars = { PATH: process.env.PATH, HOME: process.env.HOME, GITHUB_OUTPUT: out, GITHUB_REPOSITORY: "o/r", GITHUB_RUN_ID: "9", GITHUB_JOB: "test", ...env };
  for (const [k, v] of Object.entries({ "working-directory": dir, ...inputs })) vars[`INPUT_${k.toUpperCase()}`] = v;
  const ran = spawnSync(process.execPath, [path.join(ROOT, "actions/test-select/src/index.js")], { cwd: dir, env: vars, encoding: "utf8" });
  return { status: ran.status, log: ran.stdout + ran.stderr, report: JSON.parse(fs.readFileSync(path.join(dir, "test-select.json"), "utf8")) };
}
const junit = (failing) =>
  `<testsuite tests="2" failures="${failing ? 1 : 0}"><testcase classname="tests.test_a" name="x">${failing === "a" ? "<failure/>" : ""}</testcase><testcase classname="tests.test_b" name="y">${failing === "b" ? "<failure/>" : ""}</testcase></testsuite>`;
const scored = (id, extra = {}) => ({ select_mode: "report", ran: "full", mode: "subset", would_have_missed: false, failures: 1, run_id: String(id), run_attempt: "1", job: "test", ...extra });

describe("v0.5.0 selection dependencies", () => {
  const both = ["tests/test_a.py", "tests/test_c.py"];
  it("follows helper modules under the test root", () => {
    assert.deepEqual(setup({ "tests/helpers.py": "import a\n", "tests/test_c.py": "import helpers\n" }).decide().selected, both);
  });
  it("follows imports of other test files", () => {
    assert.deepEqual(setup({ "tests/test_c.py": "from test_a import a\n" }, {}, "tests/test_a.py").decide().selected, both);
  });
  it("follows modules outside the source roots", () => {
    assert.deepEqual(setup({ "shared/mid.py": "import a\n", "tests/test_c.py": "from shared import mid\n" }).decide().selected, both);
  });
  it("treats subprocess launchers as affected", () => {
    assert.deepEqual(setup({ "tests/test_c.py": "import subprocess, sys\nsubprocess.run([sys.executable, 'x'])\n" }).decide().selected, both);
    assert.deepEqual(setup({ "tests/test_c.py": "import os\nos.system('x')\n" }).decide().selected, both);
  });
  it("follows cargo include macros and path attributes", () => {
    const inc = cargo((dir) => fs.appendFileSync(path.join(dir, "crates/alpha/src/lib.rs"), '\nconst S: &str = include_str!("../../gamma/src/lib.rs");\n'));
    assert.deepEqual(inc.decide().selected, ["alpha", "beta", "gamma"]);
    const joined = cargo((dir) => fs.appendFileSync(path.join(dir, "crates/beta/src/lib.rs"), '\nconst S: &str = include_str!(concat!(env!("CARGO_MANIFEST_DIR"), "/../gamma/src/lib.rs"));\n'));
    assert.deepEqual(joined.decide().selected, ["beta", "gamma"]);
    const attr = cargo((dir) => fs.appendFileSync(path.join(dir, "crates/beta/src/lib.rs"), '\n#[path = "../../gamma/src/lib.rs"]\nmod g;\n'));
    assert.deepEqual(attr.decide().selected, ["beta", "gamma"]);
    const opaque = cargo((dir) => fs.appendFileSync(path.join(dir, "crates/beta/src/lib.rs"), '\nconst S: &str = include_str!(env!("X"));\n')).decide();
    assert.equal(opaque.mode, "full");
    assert.match(opaque.reason, /include target/);
  });
  it("runs everything when a changed file maps to no tests", () => {
    const decision = setup({ "src/orphan.py": "O = 1\n" }, {}, "src/orphan.py").decide();
    assert.equal(decision.mode, "full");
    assert.match(decision.reason, /maps to no tests/);
  });
  it("detects dynamic loading and accepts declared targets", () => {
    for (const code of ["import runpy\n", "exec('x')\n", "import pytest\npytest.importorskip('a')\n", "from importlib.metadata import entry_points\n"]) {
      assert.throws(() => setup({ "tests/test_c.py": code }), /dynamic import/, code);
    }
    assert.equal(setup({ "tests/test_c.py": "from importlib.metadata import version\nimport importlib.resources\n" }).decide().mode, "subset");
    const declared = setup({ "tests/test_c.py": "import importlib\nimportlib.import_module('a')\n" }, { dynamic_imports: { "tests/test_c.py": ["src/a.py"] } });
    assert.deepEqual(declared.decide().selected, both);
    assert.throws(() => parseConfig({ dynamic_imports: { "x.py": [] } }), /non-empty/);
    assert.throws(() => parseConfig({ max_escape_rate: 2 }), /between 0 and 1/);
  });
});

describe("v0.5.0 command rewriting", () => {
  it("only rewrites one simple command", () => {
    assert.equal(rewriteProblem("pytest -q\n", "bash", "pytest", "tests/test_a.py"), "");
    assert.equal(rewriteProblem("cargo test --workspace -- --nocapture", "bash", "cargo", "-p alpha"), "");
    assert.match(rewriteProblem("pytest", "pwsh", "pytest", "a.py"), /pwsh/);
    assert.match(rewriteProblem("pytest | tee x", "bash", "pytest", "a.py"), /simple/);
    assert.match(rewriteProblem("make test", "bash", "pytest", "a.py"), /not pytest/);
    assert.match(rewriteProblem("pytest", "bash", "pytest", "a$(x).py"), /quoting/);
  });
  it("runs compound commands unchanged", () => {
    const run = (cmd) =>
      spawnSync("bash", [path.join(ROOT, "tools/run-selected-tests.sh")], {
        encoding: "utf8",
        env: { PATH: process.env.PATH, TEST_COMMAND: cmd, TEST_SELECT_MODE: "subset", TEST_SELECT_ARGS: "extra" },
      }).stdout;
    assert.match(run("echo one\n"), /^one extra$/m);
    const compound = run("echo one\necho two");
    assert.match(compound, /^one$/m);
    assert.match(compound, /^two$/m);
    assert.match(run("echo one | cat"), /^one$/m);
  });
});

describe("v0.5.0 escape rates", () => {
  it("counts only failing subset runs", () => {
    assert.equal(classify(scored(1)), "caught");
    assert.equal(classify(scored(1, { would_have_missed: true })), "escaped");
    assert.equal(classify(scored(1, { failures: 0 })), "green");
    assert.equal(classify(scored(1, { mode: "full" })), "full");
    assert.equal(classify(scored(1, { failures: undefined })), "unknown");
    assert.equal(classify(scored(1, { would_have_missed: null })), "unknown");
    assert.equal(classify(scored(1, { select_mode: "enforce", ran: "subset" })), "unknown");
  });
  it("computes a 95% upper bound", () => {
    assert.equal(upperBound(0, 0), 1);
    assert.ok(Math.abs(upperBound(0, 30) - 0.095) < 0.001);
    assert.ok(Math.abs(upperBound(1, 10) - 0.3942) < 0.001);
    const entries = Array.from({ length: 60 }, (_, i) => ({ id: String(i), at: "", outcome: "caught" }));
    assert.equal(aggregate(entries, 0.05).within_limit, true);
    assert.equal(aggregate([...entries, { id: "e", at: "", outcome: "escaped" }], 0.05).within_limit, false);
    assert.equal(aggregate([{ id: "g", at: "", outcome: "green" }], 0.5).within_limit, false);
  });
  it("deduplicates reports and reads summaries", () => {
    const dir = tmp();
    put(dir, "one/test-select.json", JSON.stringify(scored(1)));
    put(dir, "two/ci-summary.json", JSON.stringify({ test_selection: scored(1) }));
    put(dir, "three/ci-summary.json", JSON.stringify({ test_selection: scored(2, { would_have_missed: true }) }));
    put(dir, "other.json", "{}");
    assert.equal(collectReports([dir]).length, 2);
    const cli = (...args) => spawnSync(process.execPath, [path.join(ROOT, "tools/escape-rate.js"), ...args], { encoding: "utf8" });
    assert.equal(JSON.parse(cli(dir).stdout).escape_rate, 0.5);
    assert.equal(cli("--max-escape-rate", "0.1", dir).status, 1);
    assert.equal(cli("--max-escape-rate", "x", dir).status, 2);
  });
  it("does not score unattributed failures or cancelled reuse", () => {
    const file = path.join(tmp(), "j.xml");
    fs.writeFileSync(file, '<testsuite tests="1" failures="1"><testcase classname="tests.test_a" name="x"/></testsuite>');
    const result = scoreWouldHaveMissed({ mode: "subset", selected: ["tests/test_a.py"] }, file);
    assert.equal(result.would_have_missed, null);
    assert.equal(scoreReuseMatch({ would_reuse: true, real_result: "cancelled" }).reuse_would_have_been_correct, null);
  });
  it("records scores in the ledger and stops enforcing after an escape", () => {
    const { dir, base, map } = setup({});
    writeMap(path.join(dir, ".ci/test-select-map.json"), map);
    const env = { ...PR, CI_RUNNER_CACHE_ROOT: tmp() };
    const file = path.join(tmp(), "j.xml");
    fs.writeFileSync(file, junit("b"));
    assert.equal(action(dir, env, { "base-sha": base }).report.mode, "subset");
    const after = action(dir, env, { phase: "score", "junit-path": file }).report;
    assert.equal(after.failures, 1);
    assert.equal(after.escape_stats.escapes, 1);
    const kept = action(dir, env, { "event-name": "schedule", "refresh-map": "true" });
    assert.equal(kept.report.escape_stats.escapes, 1);
    const enforced = action(dir, env, { "base-sha": base, "select-mode": "enforce" }).report;
    assert.equal(enforced.mode, "full");
    assert.match(enforced.reason, /missed failures/);
    assert.equal(readLedger(ledgerPath(path.join(env.CI_RUNNER_CACHE_ROOT, "escape-ledger"), "o/r")).length, 1);
  });
  it("enforces only inside a configured escape bound", () => {
    const { dir, base, map } = setup({}, { max_escape_rate: 0.1 });
    writeMap(path.join(dir, ".ci/test-select-map.json"), map);
    const ledger = tmp();
    const inputs = { "base-sha": base, "select-mode": "enforce", "escape-ledger-dir": ledger };
    assert.match(action(dir, PR, inputs).report.reason, /max_escape_rate/);
    for (let i = 0; i < 30; i += 1) appendLedger(ledgerPath(ledger, "o/r"), scored(i + 100));
    assert.equal(action(dir, PR, inputs).report.mode, "subset");
    assert.match(action(dir, PR, { ...inputs, command: "pytest; true" }).report.reason, /simple command/);
  });
  it("stores maps per repository and only from the integration branch", () => {
    const { dir } = setup({}, { map_path: "maps/custom.json" });
    const cache = tmp();
    const inputs = { "refresh-map": "true", "persist-map": "true" };
    const stored = () => (fs.existsSync(path.join(cache, "test-select-maps")) ? fs.readdirSync(path.join(cache, "test-select-maps")).length : 0);
    action(dir, { ...PR, CI_RUNNER_CACHE_ROOT: cache }, inputs);
    assert.equal(stored(), 0);
    action(dir, { ...MAIN, CI_RUNNER_CACHE_ROOT: cache }, inputs);
    assert.equal(stored(), 1);
    action(dir, { ...MAIN, CI_RUNNER_CACHE_ROOT: cache, GITHUB_REPOSITORY: "o/other" }, inputs);
    assert.equal(stored(), 2);
  });
});
