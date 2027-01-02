"use strict";

const { saveRecord, trustFor } = require("../lib/reuse-store");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { computeReuseKey } = require("../lib/result-reuse");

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

function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "shadow-reuse-"));
  git(dir, ["init", "-q", "-b", "main"]);
  git(dir, ["config", "user.email", "ci@example.com"]);
  git(dir, ["config", "user.name", "ci"]);
  fs.writeFileSync(path.join(dir, "app.py"), "x = 1\n");
  fs.mkdirSync(path.join(dir, ".ci"));
  fs.writeFileSync(path.join(dir, ".ci/reuse.json"), JSON.stringify({ jobs: { build: { inputs: ["app.py"], exclude: ["notes.txt"] } } }));
  fs.mkdirSync(path.join(dir, ".github/workflows"), { recursive: true });
  fs.writeFileSync(path.join(dir, ".github/workflows/fast-gate.yml"), "name: fast-gate\n");
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "-m", "base"]);
  const base = git(dir, ["rev-parse", "HEAD"]);
  fs.writeFileSync(path.join(dir, "notes.txt"), "later\n");
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "-m", "unrelated"]);
  assert.equal(git(dir, ["rev-parse", "--is-shallow-repository"]), "false");

  const repository = process.env.GITHUB_REPOSITORY || "example/app";
  const key = computeReuseKey({
    jobId: "build",
    command: "python3 -c \"import app\"",
    inputs: ["app.py"],
    exclude: ["notes.txt"],
    workdir: dir,
    reuseConfigPath: ".ci/reuse.json",
    workflowPath: ".github/workflows/fast-gate.yml",
    ciWorkflowsSha: "abc",
    extra: {},
    repository,
  });
  const recordDir = path.join(dir, "records");
  saveRecord(
    { root: recordDir, repository, trust: trustFor({ GITHUB_EVENT_NAME: "push", GITHUB_REF: "refs/heads/main" }) },
    { key: key.key, run_id: "42", run_attempt: 1, commit: base },
    {},
  );

  const output = path.join(dir, "github-output");
  fs.writeFileSync(output, "");
  const ran = spawnSync(process.execPath, [path.join(ROOT, "actions/shadow-reuse/dist/index.js")], {
    cwd: dir,
    encoding: "utf8",
    env: {
      ...process.env,
      GITHUB_REPOSITORY: repository,
      GITHUB_OUTPUT: output,
      "INPUT_JOB-ID": "build",
      INPUT_COMMAND: 'python3 -c "import app"',
      "INPUT_WORKING-DIRECTORY": dir,
      "INPUT_BASE-SHA": base,
      "INPUT_RECORD-DIR": recordDir,
      "INPUT_CI-WORKFLOWS-SHA": "abc",
      "INPUT_EXTRA-JSON": "{}",
    },
  });
  if (ran.status !== 0) {
    throw new Error(ran.stderr || ran.stdout || "shadow-reuse failed");
  }
  const text = fs.readFileSync(output, "utf8");
  assert.match(text, /prediction=would-reuse/);
  assert.match(ran.stdout, /shadow-reuse: would-reuse/);
  console.log("shadow reuse predicted would-reuse");
  fs.rmSync(dir, { recursive: true, force: true });
}

main();
