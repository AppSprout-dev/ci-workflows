#!/usr/bin/env node
"use strict";

// Enforces this repository's CI coverage manifest. Every check that ran as its
// own job before v0.5.0 must still be present, unchanged, and successful.

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { parseYaml } = require("./workflow-yaml");
const { evaluate } = require("../actions/ci-gate/src/index");
const { listPlantIds, planShards } = require("../lib/plants");

const ROOT = path.resolve(__dirname, "..");
const MANIFEST = ".github/ci-coverage.json";
const SCENARIOS = "test/fixtures/coverage/fast-gate-scenarios.json";
// Digest of the frozen pre-consolidation inventory. Changing it is a deliberate act.
const BASELINE_DIGEST = "0be8dd22c3ceb1aab0e6f9dd926ca364ee8f4cf301f0bb69e6a4df054d824ca1";
const RUN_IF = "${{ !cancelled() && needs.verified.outputs.reuse != 'true' }}";
const RESULTS_IF = "${{ always() && needs.verified.outputs.reuse != 'true' }}";
const REUSE_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/** @param {unknown} value @returns {string} */
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    const obj = /** @type {Record<string, unknown>} */ (value);
    return `{${Object.keys(obj).sort().map((k) => `${JSON.stringify(k)}:${canonical(obj[k])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/** @param {unknown} value */
const digest = (value) => crypto.createHash("sha256").update(canonical(value)).digest("hex");

/**
 * What a step does, ignoring its label, the pinned version of an action, and
 * the alias table that points assertions at consolidated jobs.
 * @param {Record<string, any>} step
 */
function stepDigest(step) {
  const { name: _name, ...rest } = step;
  if (rest.uses) rest.uses = String(rest.uses).split("@")[0];
  if (rest.env) {
    const { SELF_TEST_ALIASES: _a, ...env } = rest.env;
    rest.env = env;
  }
  return digest(rest);
}

/** @param {string} [root] */
function load(root = ROOT) {
  const read = (/** @type {string} */ f) => fs.readFileSync(path.join(root, f), "utf8");
  return {
    manifest: JSON.parse(read(MANIFEST)),
    ci: parseYaml(read(".github/workflows/ci.yml")),
    scenarios: JSON.parse(read(SCENARIOS)),
    plants: listPlantIds(path.join(root, "plants/catalog.json")),
    tests: fs.readdirSync(path.join(root, "test")).filter((f) => f.endsWith(".test.js")).map((f) => `test/${f}`),
  };
}

/** @param {any} job @returns {string[]} */
const needsOf = (job) => (job.needs === undefined ? [] : [].concat(job.needs));

/**
 * Static proof that nothing in the baseline was dropped.
 * @param {ReturnType<typeof load>} ctx
 * @returns {string[]}
 */
function checkManifest({ manifest, ci, scenarios, plants, tests }) {
  /** @type {string[]} */
  const errors = [];
  const { baseline, coverage, jobs: layout } = manifest;
  if (digest(baseline) !== BASELINE_DIGEST) errors.push("the coverage baseline was altered");
  const jobs = ci.jobs;
  const gateNeeds = needsOf(jobs["ci-gate"] || {});
  if (!jobs["ci-gate"] || jobs["ci-gate"].if !== "always()") errors.push("ci-gate must run always()");
  for (const trigger of baseline.triggers) {
    if (!(trigger in ci.on)) errors.push(`trigger ${trigger} was removed`);
  }
  for (const id of Object.keys(jobs)) {
    if (id === "ci-gate") continue;
    if (!gateNeeds.includes(id)) errors.push(`ci-gate does not need ${id}`);
    if (id === "verified") continue;
    if (!layout[id]) errors.push(`job ${id} is not in the manifest`);
    if (jobs[id].if !== RUN_IF && jobs[id].if !== RESULTS_IF) errors.push(`job ${id} has an unexpected condition`);
    if (jobs[id]["continue-on-error"] !== undefined) errors.push(`job ${id} may not continue on error`);
  }
  for (const [id, spec] of Object.entries(/** @type {Record<string, any>} */ (layout))) {
    const job = jobs[id];
    if (!job) {
      errors.push(`job ${id} is missing`);
      continue;
    }
    if (spec.runner && job["runs-on"] !== spec.runner) errors.push(`job ${id} must run on ${spec.runner}`);
    if (spec.uses && job.uses !== spec.uses) errors.push(`job ${id} must call ${spec.uses}`);
    for (const [k, v] of Object.entries(spec.with || {})) {
      if (!job.with || job.with[k] !== v) errors.push(`job ${id} must pass ${k}: ${v}`);
    }
    for (const k of spec.without || []) {
      if (job.with && k in job.with) errors.push(`job ${id} must leave ${k} at its default`);
    }
    for (const n of spec.needs || []) {
      if (!needsOf(job).includes(n)) errors.push(`job ${id} must need ${n}`);
    }
    const names = (job.steps || []).map((/** @type {any} */ s) => s.name).filter(Boolean);
    if (new Set(names).size !== names.length) errors.push(`job ${id} repeats a step name`);
  }
  for (const plant of baseline.plants) {
    if (!plants.includes(plant)) errors.push(`plant ${plant} was removed`);
  }

  for (const [check, item] of Object.entries(/** @type {Record<string, any>} */ (baseline.checks))) {
    const map = coverage[check] || {};
    if (item.scenario) {
      if (digest(scenarios[check] ?? null) !== item.scenario) errors.push(`${check}: replayed scenario changed or is missing`);
      const live = jobs[map.live];
      const inputs = (live && live.with) || {};
      if (!live || !String(live.uses).endsWith("/fast-gate.yml")) errors.push(`${check}: no live fast-gate call`);
      for (const [k, v] of Object.entries(item.live_with)) {
        if (inputs[k] !== v) errors.push(`${check}: ${map.live} must pass ${k}: ${v}`);
      }
      for (const k of item.live_without) {
        if (k in inputs) errors.push(`${check}: ${map.live} must leave ${k} at its default`);
      }
      for (const [k, parts] of Object.entries(/** @type {Record<string, string[]>} */ (item.live_contains))) {
        for (const part of parts) {
          if (!String(inputs[k] || "").includes(part)) errors.push(`${check}: ${map.live} ${k} lost ${part}`);
        }
      }
    }
    if (item.layout) {
      for (const [k, v] of Object.entries(item.layout)) {
        if (!layout[map.live] || canonical(layout[map.live].with[k]) !== canonical(v)) errors.push(`${check}: ${k} is not enforced`);
      }
    }
    for (const req of item.steps || []) {
      const where = (map.steps || {})[req.name];
      const job = where && jobs[where.job];
      const step = job && (job.steps || []).find((/** @type {any} */ s) => s.name === where.step);
      const label = `${check} / ${req.name}`;
      if (!step) {
        errors.push(`${label}: not covered`);
        continue;
      }
      if (job["runs-on"] !== item.runner) errors.push(`${label}: must run on ${item.runner}`);
      if (step.if !== undefined || step["continue-on-error"] !== undefined) errors.push(`${label}: must always run and fail the job`);
      if (req.suite) {
        if (step.run !== `node tools/coverage-gate.js suite ${check} "$RUNNER_TEMP/suite.xml"`) errors.push(`${label}: suite proof changed`);
        for (const f of req.suite) if (f !== "*" && !tests.includes(f)) errors.push(`${label}: ${f} is missing`);
        const runner = job.steps.find((/** @type {any} */ s) => s.name === baseline.suite_step);
        if (!runner || job.steps.indexOf(runner) > job.steps.indexOf(step)) errors.push(`${label}: no suite run before it`);
      } else if (req.contains) {
        for (const part of req.contains) if (!String(step.run || "").includes(part)) errors.push(`${label}: lost ${part}`);
      } else if (stepDigest(step) !== req.digest) {
        errors.push(`${label}: content changed`);
      }
      const aliases = step.env && step.env.SELF_TEST_ALIASES ? JSON.parse(step.env.SELF_TEST_ALIASES) : {};
      if (canonical(aliases) !== canonical(req.aliases || {})) errors.push(`${label}: alias table changed`);
    }
  }
  return errors;
}

/**
 * @param {any} manifest
 * @param {string} check
 * @param {string} xml
 * @param {string[]} tests
 */
function checkSuite(manifest, check, xml, tests) {
  const req = manifest.baseline.checks[check].steps.find((/** @type {any} */ s) => s.suite);
  const files = req.suite[0] === "*" ? tests : req.suite;
  /** @type {Set<string>} */
  const seen = new Set();
  for (const m of xml.matchAll(/<testcase\b[^>]*\bfile="([^"]+)"[^>]*?(\/>|>([\s\S]*?)<\/testcase>)/g)) {
    const body = m[3] || "";
    if (/<(failure|error)\b/.test(body)) return [`${m[1]} has a failing test`];
    if (/<skipped\b/.test(body)) continue;
    seen.add(`test/${m[1].split(/[\\/]/).pop()}`);
  }
  return files.filter((/** @type {string} */ f) => !seen.has(f)).map((/** @type {string} */ f) => `${f} ran no passing test`);
}

/**
 * Runtime proof from the jobs API.
 * @param {ReturnType<typeof load>} ctx
 * @param {any[]} apiJobs
 */
function checkRun({ manifest, ci, plants }, apiJobs) {
  /** @type {string[]} */
  const errors = [];
  const byName = new Map(apiJobs.map((j) => [j.name, j]));
  const want = (/** @type {string} */ name, /** @type {string} */ expected) => {
    // planted-failures.yml gives its skipped serial job and its aggregate the same name.
    const got = apiJobs.filter((j) => j.name === name).map((j) => j.conclusion);
    if (got.includes(expected) && (got.length === 1 || got.filter((c) => c !== "skipped").length === 1)) return;
    errors.push(`${name}: expected ${expected}, got ${got.join(", ") || "missing"}`);
  };
  for (const [id, spec] of Object.entries(/** @type {Record<string, any>} */ (manifest.jobs))) {
    if (spec.calls) {
      for (const [child, expected] of Object.entries(spec.calls)) want(`${id} / ${child}`, expected);
      if (spec.shards) {
        for (const shard of planShards(plants, ci.jobs[id].with.shards)) want(`${id} / plant (${shard})`, "success");
      }
    } else {
      want(id, "success");
    }
  }
  for (const [check, item] of Object.entries(/** @type {Record<string, any>} */ (manifest.baseline.checks))) {
    for (const req of item.steps || []) {
      const where = manifest.coverage[check].steps[req.name];
      const job = byName.get(where.job);
      const step = job && (job.steps || []).find((/** @type {any} */ s) => s.name === where.step);
      const got = step ? step.conclusion : "missing";
      if (got !== "success") errors.push(`${check} / ${req.name}: expected success, got ${got}`);
    }
  }
  return errors;
}

/** @param {NodeJS.ProcessEnv} env @param {typeof fetch} fetchImpl */
function apiFor(env, fetchImpl) {
  const base = `${env.GITHUB_API_URL || "https://api.github.com"}/repos/${env.GITHUB_REPOSITORY}`;
  return async (/** @type {string} */ route) => {
    const res = await fetchImpl(`${base}${route}`, {
      headers: { authorization: `Bearer ${env.GITHUB_TOKEN}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28" },
      signal: AbortSignal.timeout(20000),
    });
    if (!res.ok) throw new Error(`GET ${route} returned ${res.status}`);
    return /** @type {Promise<any>} */ (res.json());
  };
}

/** @param {(route: string) => Promise<any>} api @param {string} runId */
async function listJobs(api, runId) {
  /** @type {any[]} */
  const all = [];
  for (let page = 1; page <= 10; page += 1) {
    const body = await api(`/actions/runs/${runId}/jobs?filter=latest&per_page=100&page=${page}`);
    all.push(...body.jobs);
    if (body.jobs.length < 100) return all;
  }
  throw new Error("too many jobs");
}

/**
 * The id of a successful merge queue run of this exact commit, or "".
 * @param {ReturnType<typeof load>} ctx
 * @param {NodeJS.ProcessEnv} env
 * @param {(route: string) => Promise<any>} api
 * @param {number} [now]
 */
async function findVerified(ctx, env, api, now = Date.now()) {
  const sha = env.GITHUB_SHA || "";
  if (env.GITHUB_EVENT_NAME !== "push" || env.GITHUB_REF !== "refs/heads/main" || !/^[0-9a-f]{40}$/.test(sha)) return "";
  const body = await api(`/actions/workflows/ci.yml/runs?event=merge_group&head_sha=${sha}&per_page=20`);
  /** @type {any[]} */
  const runs = (body.workflow_runs || []).filter((/** @type {any} */ r) => r.head_sha === sha && r.event === "merge_group");
  // The newest attempt decides; an older green run never outranks a newer red one.
  runs.sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  const run = runs[0];
  if (
    !run ||
    run.status !== "completed" ||
    run.conclusion !== "success" ||
    run.path !== ".github/workflows/ci.yml" ||
    !String(run.head_branch).startsWith("gh-readonly-queue/main/") ||
    !run.head_repository ||
    run.head_repository.full_name !== env.GITHUB_REPOSITORY ||
    !(now - Date.parse(run.updated_at) < REUSE_MAX_AGE_MS)
  ) {
    return "";
  }
  const jobs = await listJobs(api, String(run.id));
  const gate = jobs.find((j) => j.name === "ci-gate");
  if (!gate || gate.conclusion !== "success" || checkRun(ctx, jobs).length) return "";
  return String(run.id);
}

/**
 * @param {ReturnType<typeof load>} ctx
 * @param {Record<string, { result: string, outputs?: Record<string, string> }>} needs
 * @param {NodeJS.ProcessEnv} env
 * @param {(route: string) => Promise<any>} api
 * @param {number} [delayMs]
 * @returns {Promise<{ errors: string[], reused: string }>}
 */
async function gate(ctx, needs, env, api, delayMs = 5000) {
  const errors = checkManifest(ctx);
  if (errors.length) return { errors, reused: "" };
  const { verified, ...rest } = needs;
  const required = Object.keys(ctx.manifest.jobs);
  const claimed = verified && verified.outputs && verified.outputs.reuse === "true" ? verified.outputs["run-id"] : "";
  if (claimed) {
    if (verified.result !== "success") errors.push(`verified: ${verified.result}`);
    const actual = await findVerified(ctx, env, api);
    if (!actual || actual !== claimed) errors.push(`run ${claimed} is not a verified merge queue run of this commit`);
    for (const id of required) {
      if (!rest[id] || rest[id].result !== "skipped") errors.push(`${id}: expected skipped while reusing run ${claimed}`);
    }
    return { errors, reused: claimed };
  }
  const onMain = env.GITHUB_EVENT_NAME === "push" && env.GITHUB_REF === "refs/heads/main";
  const expected = onMain ? "success" : "skipped";
  if (!verified || verified.result !== expected) errors.push(`verified: expected ${expected}, got ${verified ? verified.result : "missing"}`);
  const result = evaluate(rest, { requiredJobs: required, failClosed: true, requireAllNeeds: true });
  if (!result.ok) {
    for (const row of result.rows) if (row.verdict === "FAIL") errors.push(`${row.job}: ${row.reason}`);
    if (!errors.length) errors.push("ci-gate failed");
  }
  if (errors.length) return { errors, reused: "" };
  // The jobs API can lag briefly behind job completion.
  let runtime = checkRun(ctx, await listJobs(api, String(env.GITHUB_RUN_ID)));
  for (let i = 0; runtime.length && i < 5; i += 1) {
    await new Promise((r) => setTimeout(r, delayMs));
    runtime = checkRun(ctx, await listJobs(api, String(env.GITHUB_RUN_ID)));
  }
  return { errors: runtime, reused: "" };
}

async function main() {
  const [cmd, a, b] = process.argv.slice(2);
  const env = process.env;
  const ctx = load();
  const api = apiFor(env, globalThis.fetch);
  /** @type {string[]} */
  let errors = [];
  if (cmd === "check") {
    errors = checkManifest(ctx);
  } else if (cmd === "suite") {
    errors = checkSuite(ctx.manifest, a, fs.readFileSync(b, "utf8"), ctx.tests);
  } else if (cmd === "find") {
    let id = "";
    try {
      id = await findVerified(ctx, env, api);
    } catch (err) {
      console.log(`lookup failed, running everything: ${err instanceof Error ? err.message : err}`);
    }
    console.log(id ? `this commit passed in merge queue run ${id}` : "running every check");
    fs.appendFileSync(String(env.GITHUB_OUTPUT), `reuse=${id ? "true" : "false"}\nrun-id=${id}\n`);
    return;
  } else if (cmd === "gate") {
    const out = await gate(ctx, JSON.parse(env["INPUT_NEEDS-JSON"] || "{}"), env, api);
    errors = out.errors;
    if (!errors.length) {
      const count = Object.keys(ctx.manifest.baseline.checks).length;
      const line = out.reused
        ? `ci-gate: PASS. All ${count} covered checks passed for this commit in merge queue run ${out.reused}.`
        : `ci-gate: PASS. All ${count} covered checks passed.`;
      console.log(line);
      if (env.GITHUB_STEP_SUMMARY) fs.appendFileSync(env.GITHUB_STEP_SUMMARY, `${line}\n\n`);
    }
  } else {
    throw new Error("usage: coverage-gate.js check|suite|find|gate");
  }
  for (const e of errors) console.error(`coverage: ${e}`);
  if (errors.length) process.exitCode = 1;
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err && err.stack ? err.stack : err);
    process.exit(1);
  });
}

module.exports = { load, digest, stepDigest, checkManifest, checkSuite, checkRun, findVerified, gate };
