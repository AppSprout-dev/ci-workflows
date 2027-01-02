"use strict";

// Replays every original fast-gate self-test, with its original inputs and
// the evidence verifier enforced alongside the gate,
// through the current fast-gate.yml and runs the original assertions on it.

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { parseYaml } = require("../tools/workflow-yaml");
const { createHarness, replay, exec, cleanEnv, ROOT } = require("./workflow-replay");
const scenarios = require("./fixtures/coverage/fast-gate-scenarios.json");

const WORKFLOW = ".github/workflows/fast-gate.yml";
const ASSERTIONS = {
  "fast-gate-self-test": [["assert-mixed-self-test.js"], ["assert-static-check-self-test.js", "off"]],
  "static-check-pass-self-test": [["assert-static-check-self-test.js", "pass"]],
  "build-before-test-self-test": [["assert-build-before-test-self-test.js"]],
  "history-self-test": [["assert-history-self-test.js"]],
  "zero-work-report-self-test": [["assert-zero-work-self-test.js", "report"]],
  "zero-work-off-self-test": [["assert-zero-work-self-test.js", "off"]],
};

function check(h, caller, { results }) {
  const failed = Object.entries(results).filter(([, r]) => r.result === "failure").map(([id]) => id);
  if (failed.length) {
    const logs = h.jobs.filter((j) => failed.some((id) => j.name === `${caller} / ${id}`)).map((j) => `${j.name}\n${j.log}`);
    throw new Error(`${caller} failed: ${failed.join(", ")}\n${logs.join("\n")}`);
  }
  assert.equal(results["ci-gate"].result, "success", `${caller} ci-gate`);
}

async function main() {
  const h = await createHarness();
  try {
    h.addJob({ name: "existing-baseline-self-test", conclusion: "success" });
    assert.deepEqual(Object.keys(scenarios).sort(), Object.keys(ASSERTIONS).sort());
    for (const [caller, inputs] of Object.entries(scenarios)) {
      const run = await replay(h, caller, WORKFLOW, { ...inputs, evidence: "enforce" });
      check(h, caller, run);
      for (const [script, ...args] of ASSERTIONS[caller]) {
        const r = await exec(process.execPath, [path.join(__dirname, script), ...args], {
          cwd: ROOT,
          env: { ...cleanEnv(), ...h.apiEnv(), SELF_TEST_ALIASES: "" },
        });
        process.stdout.write(r.out);
        assert.equal(r.code, 0, `${script} ${args.join(" ")}`);
      }
      if (inputs["zero-work-guard"] === "report") {
        const gate = h.jobs.find((j) => j.name === `${caller} / ci-gate`);
        assert.match(gate.log, /zero-work/);
        assert.ok(fs.existsSync(path.join(run.artifacts, `${inputs["instance-id"]}-work-count-test`)));
      }
      console.log(`replayed ${caller}`);
    }

    // The same zero-test scenario must turn red under enforce.
    const red = await replay(h, "enforce", WORKFLOW, { ...scenarios["zero-work-report-self-test"], "zero-work-guard": "enforce" });
    assert.equal(red.results.test.result, "success");
    assert.equal(red.results["ci-gate"].result, "failure");
    console.log("replayed enforce: ci-gate failed as expected");

    const base = { ...scenarios["fast-gate-self-test"], "zero-work-guard": "enforce", evidence: "enforce" };
    for (const mode of ["report", "enforce"]) {
      const inputs = { ...base, "test-select": mode, "result-reuse": mode };
      check(h, `select-${mode}`, await replay(h, `select-${mode}`, WORKFLOW, inputs));
      check(h, `push-${mode}`, await replay(h, `push-${mode}`, WORKFLOW, inputs, { event: "push" }));
      console.log(`replayed test-select and result-reuse in ${mode} mode`);
    }
    const masked = await replay(h, "masked", WORKFLOW, { ...base, "test-command": "python3 run_tests.py; false | cat" });
    assert.equal(masked.results.test.result, "failure");
    assert.equal(masked.results["ci-gate"].result, "failure");
    console.log("replayed masked pipeline failure: ci-gate failed as expected");
  } finally {
    await h.close();
  }

  // The live calls must run full CI even when the pull request only touches docs.
  const ci = parseYaml(fs.readFileSync(path.join(ROOT, ".github/workflows/ci.yml"), "utf8"));
  const docs = await createHarness({ changed: "README.md" });
  try {
    for (const [caller, job] of Object.entries(ci.jobs)) {
      if (job.uses !== `./${WORKFLOW}`) continue;
      const run = await replay(docs, caller, WORKFLOW, job.with);
      check(docs, caller, run);
      assert.equal(run.results.lint.result, "success", `${caller} lint on a docs-only change`);
      assert.equal(run.results.build.result, "success", `${caller} build on a docs-only change`);
      console.log(`replayed live ${caller} on a docs-only change`);
    }
    const skipped = await replay(docs, "docs-only", WORKFLOW, { ...scenarios["fast-gate-self-test"], "test-select": "report", "result-reuse": "report", evidence: "enforce" });
    check(docs, "docs-only", skipped);
    assert.equal(skipped.results.test.result, "skipped");
    console.log("replayed docs-only change with selection and reuse");
  } finally {
    await docs.close();
  }
}

main().catch((err) => {
  console.error(err && err.stack ? err.stack : err);
  process.exit(1);
});
