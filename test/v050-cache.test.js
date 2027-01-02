"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const DIR = path.resolve(__dirname, "..", "actions", "runner-env");
const GB = 1024 ** 3;
const now = () => Math.floor(Date.now() / 1000);
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "v050-cache-"));

function put(file, text = "x", ageDays = 0) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  if (ageDays) age(file, ageDays);
  return file;
}
function age(file, days) {
  const t = new Date(Date.now() - days * 86400000);
  fs.utimesSync(file, t, t);
}
function kv(file) {
  return Object.fromEntries(
    fs.readFileSync(file, "utf8").split(/\r?\n/).filter((l) => l.includes("=")).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
  );
}
// Output goes to a file so a claim holder cannot keep a pipe open.
function run(cmd, args, env) {
  const log = path.join(tmp(), "log");
  const fd = fs.openSync(log, "w");
  const ran = spawnSync(cmd, args, { env: { PATH: process.env.PATH, HOME: process.env.HOME, ...env }, stdio: ["ignore", fd, fd], timeout: 60000 });
  fs.closeSync(fd);
  return { status: ran.status, log: fs.readFileSync(log, "utf8") };
}

const twins = {
  bash: {
    script: (name) => ["bash", [path.join(DIR, `${name}.sh`)]],
    lib: (sh) => ["bash", ["-c", `. "${DIR}/local-cache.sh"; ${sh}`]],
  },
  pwsh: {
    script: (name) => ["pwsh", ["-NoProfile", "-File", path.join(DIR, `${name}.ps1`)]],
    lib: (_sh, ps) => ["pwsh", ["-NoProfile", "-Command", `Set-StrictMode -Version Latest; $ErrorActionPreference='Stop'; . '${DIR}/local-cache.ps1'; ${ps}`]],
  },
};

for (const [name, twin] of Object.entries(twins)) {
  const lib = (sh, ps) => {
    const ran = run(...twin.lib(sh, ps), {});
    assert.equal(ran.status, 0, ran.log);
    return ran.log;
  };
  const world = () => {
    const work = tmp();
    const bin = path.join(work, "bin");
    const duLog = path.join(work, "du.log");
    put(path.join(bin, "du"), `#!/bin/sh\necho "$@" >> "${duLog}"\nexec /usr/bin/du "$@"\n`);
    fs.chmodSync(path.join(bin, "du"), 0o755);
    const PATH = `${bin}:${process.env.PATH}`;
    const root = path.join(work, "cache", "r");
    fs.mkdirSync(root, { recursive: true });
    let n = 0;
    const setup = (inputs = {}) => {
      n += 1;
      const envFile = put(path.join(work, `env${n}`), "");
      const outFile = put(path.join(work, `out${n}`), "");
      const ran = run(...twin.script("setup"), {
        PATH, RUNNER_NAME: "r", RUNNER_ENVIRONMENT: "self-hosted", GITHUB_ENV: envFile, GITHUB_OUTPUT: outFile,
        GITHUB_PATH: path.join(work, "path"), GITHUB_WORKSPACE: work, USERPROFILE: work, INPUT_CACHE_ROOT: path.join(work, "cache"),
        INPUT_FORCE_ISOLATION: "true", INPUT_RUST: "false", ...inputs,
      });
      return { ...ran, env: kv(envFile), out: kv(outFile) };
    };
    const release = (job) => {
      const ran = run(...twin.script("release-cache"), { PATH, ...job.env });
      assert.equal(ran.status, 0, ran.log);
      return ran.log;
    };
    const walks = () => (fs.existsSync(duLog) ? fs.readFileSync(duLog, "utf8").trim().split("\n").length : 0);
    return { work, root, setup, release, walks };
  };

  describe(`v0.5.0 cache overhead (${name})`, () => {
    it("measures the cache once per job, at release", () => {
      const w = world();
      const job = w.setup({ INPUT_CARGO_SLOT: "true" });
      assert.equal(job.status, 0, job.log);
      assert.equal(w.walks(), 0);
      assert.match(job.log, /cleanup=deferred/);
      assert.match(w.release(job), /budget=/);
      assert.equal(w.walks(), 1);
      assert.match(w.release(job), /recently-measured/);
      assert.equal(w.walks(), 1);
      const next = w.setup({ INPUT_CARGO_SLOT: "true" });
      assert.match(next.log, /source=recorded/);
      assert.equal(w.walks(), 1);
      w.release(next);
      assert.equal(w.walks(), 2);
    });

    it("claims no Cargo slot when rust is false", () => {
      const w = world();
      const job = w.setup();
      assert.equal(job.status, 0, job.log);
      assert.equal(job.out.cache_slot, "");
      assert.equal(job.env.CARGO_TARGET_DIR, undefined);
      assert.equal(fs.existsSync(path.join(w.root, "target")), false);
      w.release(job);
      assert.match(w.release(w.setup()), /recently-measured/);
      assert.equal(w.walks(), 1);
      assert.notEqual(w.setup({ INPUT_CARGO_SLOT: "maybe" }).status, 0);
    });

    it("keeps the slot a job already holds", () => {
      const w = world();
      const first = w.setup({ INPUT_CARGO_SLOT: "true" });
      const second = w.setup(first.env);
      assert.equal(second.out.cache_slot, "0");
      assert.equal(second.env.CARGO_TARGET_DIR, first.env.CARGO_TARGET_DIR);
      w.release(second);
    });

    it("trims before claiming when the bound shrinks, and inherits an unset bound", () => {
      const w = world();
      put(path.join(w.root, ".cache-size"), `${2 * GB} ${40 * GB} ${now()} none\n`);
      const inherited = w.setup();
      assert.equal(inherited.env.CI_CACHE_MAX_GB, "40");
      assert.equal(w.walks(), 0);
      const shrunk = w.setup({ INPUT_CACHE_MAX_GB: "1" });
      assert.equal(shrunk.status, 0, shrunk.log);
      assert.equal(w.walks(), 1);
    });

    it("skips maintenance on request and still releases the slot", () => {
      const w = world();
      const job = w.setup({ INPUT_CARGO_SLOT: "true", INPUT_SKIP_CACHE_MAINTENANCE: "true" });
      assert.match(w.release(job), /skip-cache-maintenance/);
      assert.equal(w.walks(), 0);
      assert.equal(fs.existsSync(path.join(w.root, "target-claims", "slot-0")), false);
    });

    it("prunes stale output before creating an overflow directory", () => {
      const w = world();
      for (const i of [0, 1, 2, 3]) put(path.join(w.root, "target-claims", `slot-${i}`, "owner"), `a test ${now()} ${process.pid} 0\n`);
      const stale = put(path.join(w.root, "target-overflow-old", "f"));
      const busy = put(path.join(w.root, "target", "debug", "incremental", "a"), "x", 60);
      put(path.join(w.root, "target", "debug", ".fingerprint", "keep"));
      const job = w.setup({ INPUT_CARGO_SLOT: "true" });
      assert.match(job.out.cache_slot, /^overflow-/);
      assert.match(job.log, /pruned stale output before overflow/);
      assert.equal(fs.existsSync(stale), false);
      assert.equal(fs.existsSync(busy), true, "a claimed slot is left alone");
      w.release(job);
    });

    it("prunes old incremental output and superseded units", () => {
      const target = tmp();
      const p = path.join(target, "debug");
      const oldInc = put(path.join(p, "incremental", "old"), "x", 40);
      const newInc = put(path.join(p, "incremental", "new"));
      const unit = (id, days) => {
        const dir = path.join(p, ".fingerprint", id);
        fs.mkdirSync(dir, { recursive: true });
        age(dir, days);
        return dir;
      };
      const current = unit("foo-0000000000000001", 1);
      const old = unit("foo-0000000000000002", 40);
      const recent = unit("foo-0000000000000003", 2);
      const only = unit("bar-0000000000000004", 90);
      const dep = put(path.join(p, "deps", "libfoo-0000000000000002.rlib"));
      lib(`prune_stale_target "${target}"`, `Remove-StaleTargetOutput -Target '${target}'`);
      assert.deepEqual([oldInc, newInc, old].map((f) => fs.existsSync(f)), [false, true, true]);
      lib(`prune_stale_target "${target}" units`, `Remove-StaleTargetOutput -Target '${target}' -Units`);
      assert.deepEqual([current, old, recent, only, dep].map((f) => fs.existsSync(f)), [true, false, true, true, false]);
    });

    it("evicts whole crates and idle virtualenvs over budget", () => {
      const root = tmp();
      const crate = put(path.join(root, "cargo/registry/src/idx/a-1.0/lib.rs"));
      const idle = put(path.join(root, "venv-old-py3.12", "f"));
      age(path.dirname(idle), 30);
      const used = put(path.join(root, "venv-new-py3.12", "f"));
      lib(`maintain_local_cache "${root}" 0`, `Maintain-LocalCache -CacheRoot '${root}' -MaxGb 0`);
      assert.deepEqual([path.dirname(crate), idle, used].map((f) => fs.existsSync(f)), [false, false, true]);
    });

    it("keys virtualenvs on Python lockfile content only", () => {
      const key = (cargo) => {
        const w = world();
        put(path.join(w.work, "uv.lock"), "same");
        put(path.join(w.work, "Cargo.lock"), cargo);
        return path.basename(w.setup().env.UV_PROJECT_ENVIRONMENT);
      };
      assert.equal(key("one"), key("two"));
    });
  });
}
