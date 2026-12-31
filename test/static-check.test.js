"use strict";

const { describe, it, before } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { loadConfig } = require("../actions/static-check/src/config");
const { runStaticCheck } = require("../actions/static-check/src/run");
const { evaluateBaselineGrowth } = require("../actions/static-check/src/ratchet");
const { verifyApproval } = require("../actions/static-check/src/approval");
const { lineHash, fingerprintId } = require("../actions/static-check/src/baseline");

const ROOT = path.resolve(__dirname, "..");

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
 * @returns {string}
 */
function tempRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "static-check-"));
  git(dir, ["init", "-q", "-b", "main"]);
  git(dir, ["config", "user.email", "ci@example.com"]);
  git(dir, ["config", "user.name", "ci"]);
  return dir;
}

/**
 * @param {string} dir
 * @param {string} rel
 * @param {string} body
 */
function write(dir, rel, body) {
  const full = path.join(dir, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, body);
}

/**
 * @param {string} dir
 */
function commitAll(dir, message) {
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "-m", message]);
  return git(dir, ["rev-parse", "HEAD"]);
}

describe("static-check", () => {
  before(() => {
    process.env.STATIC_CHECK_TOOL_DIR = path.join(os.tmpdir(), "static-check-tools-test");
  });

  it("rejects an unknown config key", () => {
    const dir = tempRepo();
    write(dir, ".ci/static-check.json", JSON.stringify({ version: 1, extra: true }));
    assert.throws(() => loadConfig(dir, ".ci/static-check.json"), /unknown key/);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("treats a missing tool as an error", async () => {
    const dir = tempRepo();
    write(dir, "app.py", "x = 1\n");
    write(
      dir,
      ".ci/static-check.json",
      JSON.stringify({ version: 1, languages: { python: { typecheck: { tool: "ty" }, lint: { tool: "ruff" } } } }),
    );
    const previous = process.env.STATIC_CHECK_SKIP_DOWNLOAD;
    const previousDir = process.env.STATIC_CHECK_TOOL_DIR;
    process.env.STATIC_CHECK_SKIP_DOWNLOAD = "1";
    process.env.STATIC_CHECK_TOOL_DIR = path.join(dir, "missing-tools");
    await assert.rejects(() => runStaticCheck({ workdir: dir, configPath: ".ci/static-check.json", mode: "enforce", scope: "all", stage: "fast", baseSha: "", local: true }), /missing tool/);
    process.env.STATIC_CHECK_SKIP_DOWNLOAD = previous || "";
    process.env.STATIC_CHECK_TOOL_DIR = previousDir;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("fails a new Python finding and passes the same finding after it is baselined", async () => {
    const dir = tempRepo();
    write(dir, "app.py", "import os\n\ndef add(a, b):\n    return a + b\n");
    write(
      dir,
      ".ci/static-check.json",
      JSON.stringify({
        version: 1,
        languages: { python: { typecheck: null, lint: { tool: "ruff", args: ["check"] } } },
        scope: "all",
      }),
    );
    const base = commitAll(dir, "base");
    write(dir, "app.py", "import os\nimport sys\n\ndef add(a, b):\n    return a + b\n");
    commitAll(dir, "add unused import");
    const failed = await runStaticCheck({
      workdir: dir,
      configPath: ".ci/static-check.json",
      mode: "enforce",
      scope: "all",
      stage: "fast",
      baseSha: base,
      local: true,
    });
    assert.equal(failed.result, "fail");
    assert.ok(failed.newFindings >= 1);
    const entries = failed.report.findings.map((item) => ({
      rule: item.rule,
      path: item.file,
      hash: lineHash({ file: item.file, line: item.line }, dir),
      count: 1,
    }));
    write(
      dir,
      ".ci/static-check-baseline.json",
      `${JSON.stringify({ version: 1, entries }, null, 2)}\n`,
    );
    const baselined = await runStaticCheck({
      workdir: dir,
      configPath: ".ci/static-check.json",
      mode: "enforce",
      scope: "all",
      stage: "fast",
      baseSha: base,
      local: true,
    });
    assert.equal(baselined.result, "fail");
    assert.match(baselined.growth.message, /initial baseline/);

    const baselineBody = fs.readFileSync(path.join(dir, ".ci/static-check-baseline.json"));
    const digest = crypto.createHash("sha256").update(baselineBody).digest("hex");
    write(
      dir,
      ".ci/static-check-baseline-override.json",
      `${JSON.stringify({ reason: "adopt ruff", baseline_sha256: digest }, null, 2)}\n`,
    );
    const adopted = await runStaticCheck({
      workdir: dir,
      configPath: ".ci/static-check.json",
      mode: "enforce",
      scope: "all",
      stage: "fast",
      baseSha: base,
      local: true,
    });
    assert.equal(adopted.newFindings, 0);
    assert.equal(adopted.growth.pendingApproval, true);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("fails baseline growth without an approved override and passes when approval is present", () => {
    const current = [{ rule: "F401", path: "app.py", hash: "abc", count: 1 }];
    const denied = evaluateBaselineGrowth({
      current,
      base: [],
      override: { fingerprints: [], baselineSha256: "deadbeef", reason: "adopt" },
      currentBaselineSha256: "deadbeef",
      approval: { approved: false, reason: "no approval" },
      local: false,
    });
    assert.equal(denied.ok, false);
    const allowed = evaluateBaselineGrowth({
      current,
      base: [],
      override: { fingerprints: [], baselineSha256: "deadbeef", reason: "adopt" },
      currentBaselineSha256: "deadbeef",
      approval: { approved: true, reason: "owner approved" },
      local: false,
    });
    assert.equal(allowed.ok, true);
    const grew = evaluateBaselineGrowth({
      current: [
        { rule: "F401", path: "app.py", hash: "abc", count: 1 },
        { rule: "F401", path: "other.py", hash: "def", count: 1 },
      ],
      base: [{ rule: "F401", path: "app.py", hash: "abc", count: 1 }],
      override: null,
      currentBaselineSha256: "x",
      approval: { approved: true, reason: "n/a" },
      local: false,
    });
    assert.equal(grew.ok, false);
    const listed = evaluateBaselineGrowth({
      current: [
        { rule: "F401", path: "app.py", hash: "abc", count: 1 },
        { rule: "F401", path: "other.py", hash: "def", count: 1 },
      ],
      base: [{ rule: "F401", path: "app.py", hash: "abc", count: 1 }],
      override: {
        fingerprints: [fingerprintId("F401", "other.py", "def")],
        baselineSha256: "",
        reason: "reviewed",
      },
      currentBaselineSha256: "x",
      approval: { approved: true, reason: "owner approved" },
      local: false,
    });
    assert.equal(listed.ok, true);
  });

  it("requires an owner approval of the current head commit", async () => {
    const denied = await verifyApproval({
      token: "t",
      repo: "AppSprout-dev/example",
      pullNumber: "1",
      headSha: "aaa",
      owner: "repo-owner",
      overrideRel: ".ci/static-check-baseline-override.json",
      workdir: ROOT,
      fetchImpl: async () =>
        /** @type {Response} */ ({
          ok: true,
          status: 200,
          json: async () => [{ state: "APPROVED", commit_id: "old", user: { login: "repo-owner" } }],
        }),
    });
    assert.equal(denied.approved, false);
    const allowed = await verifyApproval({
      token: "t",
      repo: "AppSprout-dev/example",
      pullNumber: "1",
      headSha: "aaa",
      owner: "repo-owner",
      overrideRel: ".ci/static-check-baseline-override.json",
      workdir: ROOT,
      fetchImpl: async () =>
        /** @type {Response} */ ({
          ok: true,
          status: 200,
          json: async () => [{ state: "APPROVED", commit_id: "aaa", user: { login: "repo-owner" } }],
        }),
    });
    assert.equal(allowed.approved, true);
    const revoked = await verifyApproval({
      token: "t",
      repo: "AppSprout-dev/example",
      pullNumber: "1",
      headSha: "aaa",
      owner: "repo-owner",
      overrideRel: ".ci/static-check-baseline-override.json",
      workdir: ROOT,
      fetchImpl: async () =>
        /** @type {Response} */ ({
          ok: true,
          status: 200,
          json: async () => [
            { state: "APPROVED", commit_id: "aaa", user: { login: "repo-owner" } },
            { state: "CHANGES_REQUESTED", commit_id: "aaa", user: { login: "repo-owner" } },
          ],
        }),
    });
    assert.equal(revoked.approved, false);
    const restored = await verifyApproval({
      token: "t",
      repo: "AppSprout-dev/example",
      pullNumber: "1",
      headSha: "aaa",
      owner: "repo-owner",
      overrideRel: ".ci/static-check-baseline-override.json",
      workdir: ROOT,
      fetchImpl: async () =>
        /** @type {Response} */ ({
          ok: true,
          status: 200,
          json: async () => [
            { state: "CHANGES_REQUESTED", commit_id: "aaa", user: { login: "repo-owner" } },
            { state: "APPROVED", commit_id: "aaa", user: { login: "repo-owner" } },
          ],
        }),
    });
    assert.equal(restored.approved, true);
    const commented = await verifyApproval({
      token: "t",
      repo: "AppSprout-dev/example",
      pullNumber: "1",
      headSha: "aaa",
      owner: "repo-owner",
      overrideRel: ".ci/static-check-baseline-override.json",
      workdir: ROOT,
      fetchImpl: async () =>
        /** @type {Response} */ ({
          ok: true,
          status: 200,
          json: async () => [
            { state: "APPROVED", commit_id: "aaa", user: { login: "repo-owner" } },
            { state: "COMMENTED", commit_id: "aaa", user: { login: "repo-owner" } },
          ],
        }),
    });
    assert.equal(commented.approved, true);
  });

  it("keeps an existing baseline when the base commit is available and fails closed when it is missing", async () => {
    const dir = tempRepo();
    write(dir, "app.py", "x = 1\n");
    write(
      dir,
      ".ci/static-check.json",
      JSON.stringify({
        version: 1,
        languages: { python: { typecheck: null, lint: { tool: "ruff", args: ["check"] } } },
        scope: "all",
      }),
    );
    write(dir, ".ci/static-check-baseline.json", `${JSON.stringify({ version: 1, entries: [] }, null, 2)}\n`);
    const base = commitAll(dir, "baseline");
    write(dir, "app.py", "x = 2\n");
    commitAll(dir, "change");
    const kept = await runStaticCheck({
      workdir: dir,
      configPath: ".ci/static-check.json",
      mode: "enforce",
      scope: "all",
      stage: "fast",
      baseSha: base,
      local: true,
    });
    assert.equal(kept.result, "pass");
    assert.equal(kept.growth.ok, true);
    assert.doesNotMatch(kept.growth.message, /initial baseline/);

    const shallow = fs.mkdtempSync(path.join(os.tmpdir(), "static-check-shallow-"));
    git(shallow, ["clone", "-q", "--no-local", "--depth", "1", dir, "."]);
    await assert.rejects(
      () =>
        runStaticCheck({
          workdir: shallow,
          configPath: ".ci/static-check.json",
          mode: "enforce",
          scope: "all",
          stage: "fast",
          baseSha: base,
          local: true,
        }),
      /cannot read base commit/,
    );
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(shallow, { recursive: true, force: true });
  });

  it("records report-mode findings as fail without failing the run", async () => {
    const dir = tempRepo();
    write(dir, "app.py", "import os\n");
    write(
      dir,
      ".ci/static-check.json",
      JSON.stringify({
        version: 1,
        languages: { python: { typecheck: null, lint: { tool: "ruff", args: ["check"] } } },
        scope: "all",
      }),
    );
    const base = commitAll(dir, "unused import");
    const reported = await runStaticCheck({
      workdir: dir,
      configPath: ".ci/static-check.json",
      mode: "report",
      scope: "all",
      stage: "fast",
      baseSha: base,
      local: true,
    });
    assert.equal(reported.result, "fail");
    assert.equal(reported.enforceFail, false);
    assert.ok(reported.newFindings >= 1);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("fails a new ast-grep finding in Rust, C#, and JavaScript fixtures", async () => {
    const cases = [
      {
        language: "rust",
        file: "src/lib.rs",
        clean: "fn main() {}\n",
        dirty: "fn main() { let _x = Some(1).unwrap(); }\n",
        rule: "id: no-unwrap\nlanguage: rust\nrule:\n  pattern: $X.unwrap()\nmessage: no unwrap\nseverity: error\n",
        config: { version: 1, languages: { rust: { fast: { tool: "ast-grep" }, rules: ["rules"] } }, scope: "all" },
      },
      {
        language: "csharp",
        file: "A.cs",
        clean: "class A { void M() { return; } }\n",
        dirty: "class A { void M() { goto X; X: return; } }\n",
        rule: "id: no-goto\nlanguage: csharp\nrule:\n  pattern: goto $L\nmessage: no goto\nseverity: error\n",
        config: { version: 1, languages: { csharp: { fast: { tool: "ast-grep" }, rules: ["rules"] } }, scope: "all" },
      },
      {
        language: "javascript",
        file: "app.js",
        clean: "export const n = 1;\n",
        dirty: "console.log(1);\n",
        rule: "id: no-console\nlanguage: javascript\nrule:\n  pattern: console.log($A)\nmessage: no console\nseverity: error\n",
        config: {
          version: 1,
          languages: { javascript: { typecheck: null, lint: { tool: "ast-grep" }, rules: ["rules"] } },
          scope: "all",
        },
      },
    ];
    for (const item of cases) {
      const dir = tempRepo();
      write(dir, item.file, item.clean);
      write(dir, "rules/rule.yml", item.rule);
      write(dir, ".ci/static-check.json", JSON.stringify(item.config));
      const base = commitAll(dir, "clean");
      const clean = await runStaticCheck({
        workdir: dir,
        configPath: ".ci/static-check.json",
        mode: "enforce",
        scope: "all",
        stage: "fast",
        baseSha: base,
        local: true,
      });
      assert.equal(clean.result, "pass", item.language);
      write(dir, item.file, item.dirty);
      commitAll(dir, "dirty");
      const dirty = await runStaticCheck({
        workdir: dir,
        configPath: ".ci/static-check.json",
        mode: "enforce",
        scope: "all",
        stage: "fast",
        baseSha: base,
        local: true,
      });
      assert.equal(dirty.result, "fail", item.language);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("fails a new ty type error and a new tsc type error", async () => {
    const py = tempRepo();
    write(py, "app.py", "def add(a: int, b: int) -> int:\n    return a + b\n");
    write(
      py,
      ".ci/static-check.json",
      JSON.stringify({ version: 1, languages: { python: { typecheck: { tool: "ty" }, lint: null } }, scope: "all" }),
    );
    const pyBase = commitAll(py, "typed");
    write(py, "app.py", "def add(a: int, b: int) -> int:\n    return a + b\nx: str = add(1, 2)\n");
    commitAll(py, "type error");
    const pyResult = await runStaticCheck({
      workdir: py,
      configPath: ".ci/static-check.json",
      mode: "enforce",
      scope: "all",
      stage: "fast",
      baseSha: pyBase,
      local: true,
    });
    assert.equal(pyResult.result, "fail");
    fs.rmSync(py, { recursive: true, force: true });

    const js = tempRepo();
    write(js, "tsconfig.json", JSON.stringify({ compilerOptions: { strict: true, noEmit: true }, include: ["app.ts"] }));
    write(js, "app.ts", "export const n: number = 1;\n");
    fs.mkdirSync(path.join(js, "node_modules"), { recursive: true });
    fs.cpSync(path.join(ROOT, "node_modules", "typescript"), path.join(js, "node_modules", "typescript"), {
      recursive: true,
    });
    fs.cpSync(path.join(ROOT, "node_modules", "@typescript"), path.join(js, "node_modules", "@typescript"), {
      recursive: true,
    });
    write(
      js,
      ".ci/static-check.json",
      JSON.stringify({
        version: 1,
        languages: { javascript: { typecheck: { tool: "tsc" }, lint: null, rules: [] } },
        scope: "all",
      }),
    );
    const jsBase = commitAll(js, "typed");
    write(js, "app.ts", "export const n: number = 'no';\n");
    commitAll(js, "type error");
    const jsResult = await runStaticCheck({
      workdir: js,
      configPath: ".ci/static-check.json",
      mode: "enforce",
      scope: "all",
      stage: "fast",
      baseSha: jsBase,
      local: true,
    });
    assert.equal(jsResult.result, "fail");
    fs.rmSync(js, { recursive: true, force: true });
  });

  it("runs the CLI from a fresh directory", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "static-check-cli-"));
    write(dir, "app.py", "x = 1\n");
    write(
      dir,
      ".ci/static-check.json",
      JSON.stringify({
        version: 1,
        languages: { python: { typecheck: null, lint: { tool: "ruff", args: ["check"] } } },
        scope: "all",
      }),
    );
    const cli = path.join(ROOT, "actions/static-check/src/cli.js");
    const result = spawnSync(process.execPath, [cli, "--working-directory", dir, "--scope", "all"], {
      encoding: "utf8",
      env: process.env,
    });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const report = JSON.parse(fs.readFileSync(path.join(dir, "static-check.json"), "utf8"));
    assert.equal(report.schema_version, "1.0.0");
    assert.equal(report.result, "pass");
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
