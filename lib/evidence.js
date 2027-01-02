"use strict";

// Policy, plan, and verifier for evidence-based CI. Everything here is pure:
// no file system, network, clock, or process access.

const crypto = require("node:crypto");
const { InputError } = require("./errors");
const { strictGlob } = require("./tree-digest");

const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const ADAPTERS = ["command", "pytest", "cargo"];
const OUTCOMES = ["pass", "fail", "timeout", "error"];

/**
 * @typedef {{ adapter: string, argv?: string[], shell?: string, command?: string, root?: string }} Runner
 * @typedef {{ id: string, kind: string, runner: Runner, exclude: string[], shards: string[], shard_glob: string, min_executed: number, timeout_minutes: number, needs: string[], env: string[] }} Obligation
 * @typedef {{ id: string, obligation: string, shard: string, kind: string, argv: string[], shell: string, command: string, min_executed: number, timeout_minutes: number, needs: string[], inputs_digest: string, env_digest: string, engine_digest: string, task_key: string, proposed: boolean }} Task
 * @typedef {{ plan: string, tree: string, policy_digest: string, plan_digest: string, tasks: Task[] }} Plan
 */

/** @param {unknown} value @returns {string} */
function canonical(value) {
  if (Array.isArray(value)) {
    return `[${value.map(canonical).join(",")}]`;
  }
  if (value && typeof value === "object") {
    const obj = /** @type {Record<string, unknown>} */ (value);
    return `{${Object.keys(obj)
      .filter((k) => obj[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(obj[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value === undefined ? null : value);
}

/** @param {string | Buffer} data */
function sha256(data) {
  return `sha256:${crypto.createHash("sha256").update(data).digest("hex")}`;
}

/** @param {unknown} value */
const digestOf = (value) => sha256(canonical(value));

/** @param {string} message @returns {never} */
function bad(message) {
  throw new InputError(message);
}

/** @param {unknown} v @returns {v is Record<string, any>} */
const isObject = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);

/**
 * @param {unknown} v
 * @param {string} where
 * @param {string[]} allowed
 */
function only(v, where, allowed) {
  if (!isObject(v)) {
    bad(`${where} must be an object`);
  }
  for (const key of Object.keys(v)) {
    if (!allowed.includes(key)) {
      bad(`${where}: unknown field ${JSON.stringify(key)}`);
    }
  }
  return v;
}

/** @param {unknown} v @param {string} where @returns {string[]} */
function strings(v, where) {
  if (v === undefined) {
    return [];
  }
  if (!Array.isArray(v) || v.some((s) => typeof s !== "string" || !s)) {
    bad(`${where} must be an array of non-empty strings`);
  }
  return v;
}

/** @param {unknown} v @param {string} where @param {number} fallback @param {number} min */
function integer(v, where, fallback, min) {
  if (v === undefined) {
    return fallback;
  }
  if (typeof v !== "number" || !Number.isInteger(v) || v < min) {
    bad(`${where} must be an integer >= ${min}`);
  }
  return v;
}

/** @param {unknown} raw @param {string} where @returns {Runner} */
function parseRunner(raw, where) {
  const r = only(raw, where, ["adapter", "argv", "shell", "command", "root"]);
  if (!ADAPTERS.includes(r.adapter)) {
    bad(`${where}.adapter must be one of ${ADAPTERS.join(", ")}`);
  }
  const argv = strings(r.argv, `${where}.argv`);
  if (r.adapter !== "command") {
    if (r.shell !== undefined || r.command !== undefined) {
      bad(`${where}: ${r.adapter} takes extra arguments in argv`);
    }
    if (r.root !== undefined && (typeof r.root !== "string" || !r.root)) {
      bad(`${where}.root must be a path`);
    }
    return { adapter: r.adapter, argv, root: r.root || "" };
  }
  if (r.root !== undefined) {
    bad(`${where}.root applies to pytest and cargo only`);
  }
  if (argv.length) {
    if (r.shell !== undefined || r.command !== undefined) {
      bad(`${where}: give argv or command, not both`);
    }
    return { adapter: "command", argv };
  }
  if (typeof r.command !== "string" || !r.command.trim()) {
    bad(`${where} needs argv or command`);
  }
  const shell = r.shell === undefined ? "bash" : r.shell;
  if (shell !== "bash" && shell !== "pwsh") {
    bad(`${where}.shell must be bash or pwsh`);
  }
  return { adapter: "command", shell, command: r.command };
}

/** @param {unknown} raw @returns {Obligation} */
function parseObligation(raw) {
  const o = only(raw, "obligation", ["id", "kind", "runner", "inputs", "shards", "shard_by", "min_executed", "timeout_minutes", "needs", "env"]);
  if (typeof o.id !== "string" || !ID.test(o.id)) {
    bad(`obligation id ${JSON.stringify(o.id)} must match ${ID}`);
  }
  const where = `obligation ${o.id}`;
  if (o.kind !== "test" && o.kind !== "check") {
    bad(`${where}.kind must be test or check`);
  }
  const inputs = only(o.inputs === undefined ? {} : o.inputs, `${where}.inputs`, ["mode", "exclude"]);
  if (inputs.mode !== undefined && inputs.mode !== "tree") {
    bad(`${where}.inputs.mode must be tree`);
  }
  const exclude = strings(inputs.exclude, `${where}.inputs.exclude`);
  exclude.forEach(strictGlob);
  const shards = strings(o.shards, `${where}.shards`);
  if (new Set(shards).size !== shards.length) {
    bad(`${where}.shards has duplicates`);
  }
  let shardGlob = "";
  if (o.shard_by !== undefined) {
    const by = only(o.shard_by, `${where}.shard_by`, ["files"]);
    if (typeof by.files !== "string" || !by.files || shards.length) {
      bad(`${where}.shard_by needs a files glob and excludes shards`);
    }
    strictGlob(by.files);
    shardGlob = by.files;
  }
  return {
    id: o.id,
    kind: o.kind,
    runner: parseRunner(o.runner, `${where}.runner`),
    exclude,
    shards,
    shard_glob: shardGlob,
    min_executed: integer(o.min_executed, `${where}.min_executed`, o.kind === "test" ? 1 : 0, o.kind === "test" ? 1 : 0),
    timeout_minutes: integer(o.timeout_minutes, `${where}.timeout_minutes`, 30, 1),
    needs: strings(o.needs, `${where}.needs`),
    env: strings(o.env, `${where}.env`),
  };
}

/**
 * Obligations in dependency order.
 * @param {unknown} raw
 * @returns {Obligation[]}
 */
function parsePolicy(raw) {
  const p = only(raw, "policy", ["policy", "obligations"]);
  if (p.policy !== "ci/policy@1") {
    bad('policy must be "ci/policy@1"');
  }
  if (!Array.isArray(p.obligations) || !p.obligations.length) {
    bad("policy needs at least one obligation");
  }
  return order(p.obligations.map(parseObligation));
}

/** @param {Obligation[]} list */
function order(list) {
  /** @type {Map<string, Obligation>} */
  const byId = new Map();
  for (const o of list) {
    if (byId.has(o.id)) {
      bad(`duplicate obligation ${o.id}`);
    }
    byId.set(o.id, o);
  }
  /** @type {Obligation[]} */
  const out = [];
  /** @type {Map<string, string>} */
  const state = new Map();
  const visit = (/** @type {string} */ id) => {
    if (state.get(id) === "done") {
      return;
    }
    if (state.get(id) === "open") {
      bad(`obligation ${id} is part of a dependency cycle`);
    }
    const o = byId.get(id) || bad(`unknown obligation ${id} in needs`);
    state.set(id, "open");
    o.needs.forEach(visit);
    state.set(id, "done");
    out.push(o);
  };
  list.forEach((o) => visit(o.id));
  return out;
}

/**
 * A change is judged by the policy it started from. Obligations the change
 * adds or edits apply as well, so editing the policy cannot loosen it.
 * @param {unknown} base
 * @param {unknown} head
 */
function effectivePolicy(base, head) {
  const before = base == null ? [] : parsePolicy(base);
  const after = head == null ? [] : parsePolicy(head);
  if (!before.length && !after.length) {
    bad("no policy found");
  }
  const merged = [...before];
  /** @type {Map<string, string>} */
  const renamed = new Map();
  for (const o of after) {
    const prior = before.find((b) => b.id === o.id);
    if (prior && (canonical(prior) !== canonical(o) || o.needs.some((n) => renamed.has(n)))) {
      renamed.set(o.id, `${o.id}@next`);
    }
  }
  for (const o of after) {
    if (renamed.has(o.id) || !before.some((b) => b.id === o.id)) {
      merged.push({ ...o, id: renamed.get(o.id) || o.id, needs: o.needs.map((n) => renamed.get(n) || n) });
    }
  }
  return { obligations: order(merged), digest: digestOf({ base: base ?? null, head: head ?? null }) };
}

/**
 * Agents may reorder work and add work. Nothing else is accepted.
 * @param {unknown} raw
 * @returns {{ first: string[], extra: Obligation[] }}
 */
function parseProposal(raw) {
  if (raw == null) {
    return { first: /** @type {string[]} */ ([]), extra: /** @type {Obligation[]} */ ([]) };
  }
  const p = only(raw, "proposal (agents may only reorder or add work)", ["proposal", "first", "extra"]);
  if (p.proposal !== "ci/proposal@1") {
    bad('proposal must be "ci/proposal@1"');
  }
  if (p.extra !== undefined && !Array.isArray(p.extra)) {
    bad("proposal.extra must be an array");
  }
  /** @type {Obligation[]} */
  const extra = (p.extra || []).map((/** @type {unknown} */ e) => {
    const o = parseObligation(e);
    if (o.needs.length) {
      bad("proposed work cannot declare needs");
    }
    return { ...o, id: `proposed:${o.id}` };
  });
  if (new Set(extra.map((/** @type {Obligation} */ o) => o.id)).size !== extra.length) {
    bad("proposal.extra has duplicate ids");
  }
  return { first: strings(p.first, "proposal.first"), extra };
}

/** @param {Runner} runner @param {string} shard @param {boolean} sharded */
function invocation(runner, shard, sharded) {
  const extra = runner.argv || [];
  if (runner.adapter === "pytest") {
    const target = sharded ? shard : runner.root;
    return { argv: ["python", "-m", "pytest", ...extra, ...(target ? ["--", target] : [])], shell: "", command: "" };
  }
  if (runner.adapter === "cargo") {
    const manifest = runner.root ? ["--manifest-path", `${runner.root}/Cargo.toml`] : [];
    return { argv: ["cargo", "test", ...manifest, ...(sharded ? ["-p", shard] : []), ...extra], shell: "", command: "" };
  }
  return { argv: extra.map((a) => a.split("{shard}").join(shard)), shell: runner.shell || "", command: runner.command || "" };
}

/**
 * @param {{
 *   policy: { obligations: Obligation[], digest: string },
 *   blobs: Record<string, string>,
 *   env?: Record<string, string | undefined>,
 *   platform?: string,
 *   engine: string,
 *   proposal?: unknown
 * }} input
 * @returns {Plan}
 */
function buildPlan({ policy, blobs, env = {}, platform = "", engine, proposal }) {
  const files = Object.keys(blobs).sort();
  const tree = digestOf(blobs);
  const { first, extra } = parseProposal(proposal);
  /** @type {Task[]} */
  const tasks = [];
  /** @type {Map<string, Task[]>} */
  const byObligation = new Map();
  for (const o of [...policy.obligations, ...extra]) {
    const excluded = o.exclude.map(strictGlob);
    /** @type {Record<string, string>} */
    const covered = {};
    for (const f of files) {
      if (f.startsWith(".github/") || f.startsWith(".ci/") || !excluded.some((re) => re.test(f))) {
        covered[f] = blobs[f];
      }
    }
    const glob = o.shard_glob ? strictGlob(o.shard_glob) : null;
    const shards = glob ? files.filter((f) => glob.test(f) && blobs[f] !== "deleted") : o.shards;
    if (glob && !shards.length) {
      bad(`obligation ${o.id}: shard_by ${o.shard_glob} matches no files`);
    }
    const deps = o.needs.flatMap((n) => byObligation.get(n) || []);
    const inputs = digestOf({ covered, deps: deps.map((d) => d.task_key) });
    const envDigest = digestOf({ platform, env: Object.fromEntries(o.env.map((n) => [n, env[n] ?? null])) });
    const made = (shards.length ? shards : ["all"]).map((shard) => {
      const run = invocation(o.runner, shard, shards.length > 0);
      const shardDigest = Object.hasOwn(blobs, shard) && !Object.hasOwn(covered, shard) ? digestOf([inputs, blobs[shard]]) : inputs;
      return {
        id: `${o.id}/${shard}`,
        obligation: o.id,
        shard,
        kind: o.kind,
        ...run,
        min_executed: o.min_executed,
        timeout_minutes: o.timeout_minutes,
        needs: deps.map((d) => d.id),
        inputs_digest: shardDigest,
        env_digest: envDigest,
        engine_digest: engine,
        task_key: digestOf({ o, shard, run, inputs: shardDigest, env: envDigest, engine }),
        proposed: extra.includes(o),
      };
    });
    byObligation.set(o.id, made);
    tasks.push(...made);
  }
  for (const id of first) {
    if (!byObligation.has(id) && !tasks.some((t) => t.id === id)) {
      bad(`proposal.first names unknown work ${id}`);
    }
  }
  const rank = (/** @type {Task} */ t) => {
    const i = first.findIndex((id) => id === t.id || id === t.obligation);
    return i < 0 ? first.length : i;
  };
  // Stable topological order that honors preferences.
  /** @type {Task[]} */
  const sorted = [];
  const done = new Set();
  const pending = tasks.map((t, i) => ({ t, i })).sort((a, b) => rank(a.t) - rank(b.t) || a.i - b.i).map((x) => x.t);
  while (pending.length) {
    const i = pending.findIndex((t) => t.needs.every((n) => done.has(n)));
    const [t] = pending.splice(i, 1);
    sorted.push(t);
    done.add(t.id);
  }
  return { plan: "ci/plan@1", tree, policy_digest: policy.digest, plan_digest: digestOf(sorted.map((t) => t.task_key).sort()), tasks: sorted };
}

/** @param {unknown} n */
const isCount = (n) => typeof n === "number" && Number.isInteger(n) && n >= 0;

/**
 * Why one record cannot discharge a task, or "".
 * @param {Task} task
 * @param {Record<string, any>} e
 * @param {number} now
 * @param {number} maxAgeMs
 */
function rejection(task, e, now, maxAgeMs) {
  if (e.obligation !== task.obligation || e.shard !== task.shard) return "names a different obligation or shard";
  if (e.inputs_digest !== task.inputs_digest || e.env_digest !== task.env_digest || e.engine_digest !== task.engine_digest) return "digests do not match the plan";
  if (!isObject(e.producer) || e.producer.kind !== "executor") return "was not produced by the executor";
  if (!Number.isInteger(e.producer.attempt) || e.producer.attempt < 1) return "has no valid attempt";
  const at = typeof e.created_at === "string" ? Date.parse(e.created_at) : NaN;
  if (!Number.isFinite(at) || at > now + 5 * 60 * 1000 || now - at > maxAgeMs) return "is stale or has an invalid time";
  if (!OUTCOMES.includes(e.outcome)) return "has an unknown outcome";
  if (e.outcome !== "pass") return `outcome is ${e.outcome}`;
  if (e.exit_code !== 0) return "exit code is not 0";
  const c = e.counts;
  if (!isObject(c) || !isCount(c.executed) || !isCount(c.failed) || !isCount(c.skipped)) return "counts are invalid";
  if (c.failed > 0) return `${c.failed} failed`;
  if (c.executed < task.min_executed) return `executed ${c.executed}, needs ${task.min_executed}`;
  return "";
}

/**
 * Decide whether every planned shard is discharged.
 * Unsigned evidence counts only inside the run that produced it.
 * @param {Plan} plan
 * @param {unknown[]} evidence
 * @param {{ run: string, now: number, maxAgeHours?: number }} ctx
 */
function verify(plan, evidence, ctx) {
  const maxAgeMs = (ctx.maxAgeHours ?? 24) * 3600 * 1000;
  /** @type {Map<string, Record<string, any>[]>} */
  const byKey = new Map();
  /** @type {{ task: string, reason: string }[]} */
  const ignored = [];
  for (const e of evidence) {
    if (!isObject(e) || e.evidence !== "ci/evidence@1" || typeof e.task_key !== "string") {
      ignored.push({ task: "", reason: "not an evidence record" });
    } else if (!ctx.run || !isObject(e.producer) || e.producer.run !== ctx.run) {
      ignored.push({ task: `${e.obligation}/${e.shard}`, reason: "unsigned evidence from another run" });
    } else {
      byKey.set(e.task_key, [...(byKey.get(e.task_key) || []), e]);
    }
  }
  /** @type {{ obligation: string, shard: string, by: string, evidence: string }[]} */
  const discharged = [];
  /** @type {{ obligation: string, shard: string, reason: string }[]} */
  const missing = [];
  const ok = new Set();
  for (const task of plan.tasks) {
    const records = byKey.get(task.task_key) || [];
    let reason = "";
    if (!records.length) reason = "no evidence";
    else if (records.length > 1) reason = `${records.length} evidence records for one shard`;
    else reason = rejection(task, records[0], ctx.now, maxAgeMs);
    if (!reason && !task.needs.every((n) => ok.has(n))) reason = "a dependency is not discharged";
    const where = { obligation: task.obligation, shard: task.shard };
    if (reason) {
      missing.push({ ...where, reason });
    } else {
      ok.add(task.id);
      discharged.push({ ...where, by: "executed", evidence: digestOf(records[0]) });
    }
  }
  return {
    proof: "ci/proof@1",
    tree: plan.tree,
    policy_digest: plan.policy_digest,
    plan_digest: plan.plan_digest,
    run: ctx.run,
    signed: false,
    discharged,
    missing,
    ignored,
    verdict: plan.tasks.length > 0 && missing.length === 0 ? "pass" : "fail",
  };
}

module.exports = { canonical, sha256, digestOf, parsePolicy, effectivePolicy, parseProposal, buildPlan, verify };
