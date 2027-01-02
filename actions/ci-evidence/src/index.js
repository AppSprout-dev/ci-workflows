"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { parseArgs } = require("node:util");
const core = require("../../../lib/action");
const ev = require("../../../lib/evidence");
const runner = require("../../../lib/evidence-run");
const { InputError, errorMessage } = require("../../../lib/errors");
const { writeJson } = require("../../../lib/io");

const TOOLS = __dirname;
const engine = () => ev.sha256(fs.readFileSync(__filename));

/**
 * @typedef {{ command: string, dir?: string, policy?: string, base?: string, proposal?: string, store?: string, run?: string, only?: string, slice?: string, failFast?: boolean, output?: string }} Options
 */

/** @param {string} store @param {string} given */
function resolveRun(store, given = "") {
  const known = given || runner.runIdentity(process.env).run;
  if (known) return known;
  const file = path.join(store, "run-id");
  if (!fs.existsSync(file)) throw new InputError(`no run recorded in ${store}`);
  return fs.readFileSync(file, "utf8").trim();
}

/** @param {Options} o */
async function dispatch(o) {
  if (!["plan", "run", "verify", "why"].includes(o.command)) {
    throw new InputError("expected one of plan, run, verify, why");
  }
  const { root, plan } = runner.planFor({ dir: o.dir || ".", policy: o.policy, base: o.base, proposal: o.proposal, engine: engine() });
  const store = path.resolve(o.store || path.join(process.env.RUNNER_TEMP || os.tmpdir(), `ci-evidence-${ev.sha256(root).slice(7, 19)}`));
  const rel = path.relative(root, store);
  if (!rel.startsWith("..") && !path.isAbsolute(rel)) {
    throw new InputError("the evidence store must be outside the repository");
  }
  let result;
  let ok = true;
  if (o.command === "plan") {
    result = plan;
  } else if (o.command === "run") {
    const id = runner.runIdentity(process.env);
    const run = o.run || id.run || `local-${crypto.randomUUID()}`;
    fs.mkdirSync(store, { recursive: true });
    fs.writeFileSync(path.join(store, "run-id"), run);
    const tasks = runner.selectTasks(plan, o);
    const records = await runner.runTasks(plan, tasks, { root, store, run, attempt: id.attempt, toolsDir: TOOLS, echo: true, failFast: o.failFast });
    ok = records.length === tasks.length && records.every((r) => r.outcome === "pass");
    result = o.only || o.slice
      ? { run, store, verdict: ok ? "pass" : "fail", partial: true, ran: records.map((r) => ({ task: `${r.obligation}/${r.shard}`, outcome: r.outcome })) }
      : { ...ev.verify(plan, runner.readEvidence(store), { run, now: Date.now() }), store };
    ok = result.verdict === "pass";
  } else if (o.command === "verify") {
    result = ev.verify(plan, runner.readEvidence(store), { run: resolveRun(store, o.run), now: Date.now() });
    ok = result.verdict === "pass";
  } else {
    result = runner.explain(plan, store, resolveRun(store, o.run));
  }
  if (o.output) writeJson(o.output, result);
  return { ok, result, store };
}

async function action() {
  const get = (/** @type {string} */ n) => core.getInput(n);
  const { ok, result, store } = await dispatch({
    command: get("mode") || "run",
    dir: get("working-directory"),
    policy: get("policy"),
    base: get("base-sha"),
    proposal: get("proposal"),
    store: get("store"),
    only: get("only"),
    slice: get("slice"),
    output: get("output-path"),
  });
  const doc = /** @type {any} */ (result);
  core.info(JSON.stringify(doc, null, 2));
  core.setOutput("store", store);
  core.setOutput("verdict", doc.verdict || "");
  core.setOutput("plan-digest", doc.plan_digest || "");
  if (doc.verdict) {
    await core.summary
      .addHeading(`ci-evidence: ${doc.verdict}`, 2)
      .addList([...(doc.discharged || []).map((/** @type {any} */ d) => `pass ${d.obligation}/${d.shard}`), ...(doc.missing || []).map((/** @type {any} */ d) => `FAIL ${d.obligation}/${d.shard}: ${d.reason}`)])
      .write();
  }
  if (!ok) core.setFailed("ci-evidence: not every obligation is satisfied");
}

async function cli(/** @type {string[]} */ args) {
  const str = { type: /** @type {const} */ ("string") };
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { dir: str, policy: str, base: str, proposal: str, store: str, run: str, only: str, slice: str, output: str, "fail-fast": { type: "boolean" } },
  });
  if (positionals.length !== 1) {
    throw new InputError("usage: ci <plan|run|verify|why> [--dir D] [--policy P] [--base SHA] [--proposal F] [--store D] [--run ID] [--only TASK] [--slice I/N] [--fail-fast] [--output F]");
  }
  const { ok, result } = await dispatch({ ...values, command: positionals[0], failFast: values["fail-fast"] });
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  if (!ok) process.exitCode = 1;
}

if (require.main === module) {
  if (process.argv[2] === "--cli") {
    cli(process.argv.slice(3)).catch((err) => {
      process.stderr.write(`ci: ${errorMessage(err)}\n`);
      process.exitCode = 2;
    });
  } else {
    action().catch((err) => core.setFailed(errorMessage(err)));
  }
}
