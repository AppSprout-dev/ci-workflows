"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { runStaticCheck } = require("../actions/static-check/src/run");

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
 * @param {string} dir
 * @param {string} rel
 * @param {string} body
 */
function write(dir, rel, body) {
  const full = path.join(dir, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, body);
}

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "existing-baseline-"));
  git(dir, ["init", "-q", "-b", "main"]);
  git(dir, ["config", "user.email", "ci@example.com"]);
  git(dir, ["config", "user.name", "ci"]);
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
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "-m", "baseline"]);
  const base = git(dir, ["rev-parse", "HEAD"]);
  write(dir, "app.py", "x = 2\n");
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "-m", "change"]);

  const passed = await runStaticCheck({
    workdir: dir,
    configPath: ".ci/static-check.json",
    mode: "enforce",
    scope: "all",
    stage: "fast",
    baseSha: base,
    local: true,
  });
  assert.equal(passed.result, "pass");
  assert.equal(passed.growth.ok, true);
  assert.doesNotMatch(passed.growth.message, /initial baseline/);
  console.log("existing baseline passed");

  const shallow = fs.mkdtempSync(path.join(os.tmpdir(), "existing-baseline-shallow-"));
  git(shallow, ["clone", "-q", "--no-local", "--depth", "1", dir, "."]);
  assert.equal(git(shallow, ["rev-parse", "--is-shallow-repository"]), "true");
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
  console.log("shallow checkout failed closed");
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(shallow, { recursive: true, force: true });
}

main().catch((err) => {
  console.error(err && err.stack ? err.stack : err);
  process.exit(1);
});
