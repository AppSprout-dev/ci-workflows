# Evidence-based CI

A policy lists obligations. The planner turns the policy and the checked-out tree into one task per shard. The executor runs each task and writes an evidence record. One small verifier in [`lib/evidence.js`](../lib/evidence.js) decides whether every shard is satisfied. The same code runs on Linux and Windows.

## Policy

Commit `.ci/policy.json`:

```json
{
  "policy": "ci/policy@1",
  "obligations": [
    { "id": "build", "kind": "check", "runner": { "adapter": "command", "command": "make build" } },
    {
      "id": "unit",
      "kind": "test",
      "runner": { "adapter": "pytest" },
      "shard_by": { "files": "tests/test_*.py" },
      "inputs": { "exclude": ["docs/**"] },
      "min_executed": 1,
      "timeout_minutes": 20,
      "needs": ["build"],
      "env": ["FEATURE_FLAGS"]
    }
  ]
}
```

| Field | Meaning |
| --- | --- |
| `kind` | `test` requires counted tests. `check` requires only a zero exit code. |
| `runner` | `{"adapter": "command", "argv": [...]}`, `{"adapter": "command", "shell": "bash" or "pwsh", "command": "..."}`, `{"adapter": "pytest", "root": "tests"}`, or `{"adapter": "cargo"}`. `pytest` and `cargo` pass `argv` on as extra arguments. |
| `shards` | Fixed shard names. `{shard}` in `argv` is replaced, and every task gets `CI_SHARD`. For `cargo` each shard is a package. |
| `shard_by.files` | One shard per tracked file matching the glob. Matching nothing is an error. |
| `inputs.exclude` | Globs left out of the input digest. Everything else in the tree counts, including new files. `.github/` and `.ci/` always count. |
| `min_executed` | Minimum executed tests per shard. Defaults to 1 for `test`. |
| `timeout_minutes` | Per shard. Defaults to 30. |
| `needs` | Obligations that must pass first. |
| `env` | Environment variables included in the task key. |

Unknown fields are errors. Commands write JUnit to `CI_JUNIT_PATH` or a count to `CI_WORK_COUNT_PATH`. Shell commands run with the same strict settings as the test wrappers.

On pull requests and merge groups the policy at the base commit always applies. Obligations that the change adds or edits run as well, edited ones under `<id>@next`. A change therefore cannot loosen the rules that judge it. Fetch full history so the base commit is available.

## Commands

```sh
node tools/ci.js plan
node tools/ci.js run [--only unit] [--slice 1/3] [--fail-fast]
node tools/ci.js verify
node tools/ci.js why
```

Results are JSON on stdout and task output goes to stderr. Exit code 0 means pass, 1 means fail, and 2 means invalid input. `why` lists unmet shards, structured failures, and the ten slowest tests. Failure records name the fields that come from test output in `untrusted`; those fields are clipped and redacted.

In a workflow, use the `actions/ci-evidence` action with `mode: run`, or run slices in several jobs, upload each `store` directory as an artifact, and finish with `mode: verify` over the downloaded stores. A slice that contains a dependent task needs its dependencies' evidence in the same store.

## What the verifier requires

The verifier recomputes the plan itself. Each shard needs exactly one record that matches the planned key and digests, comes from the executor in the current run, is less than 24 hours old, passed with exit code 0, reports no failures, and meets `min_executed`. Its dependencies must also be satisfied.

## Agent proposals

`--proposal` accepts a file that reorders work or adds work:

```json
{ "proposal": "ci/proposal@1", "first": ["unit/tests/test_api.py"], "extra": [] }
```

Any other field is rejected. Added work must pass too and never stands in for an obligation. The verifier takes no proposal input.

## Shadow mode in fast-gate

`evidence: report` on `fast-gate.yml` builds obligations from the configured commands and evidence from the job results, then logs whether the verifier agrees with `ci-gate`. `evidence: enforce` requires both to pass. The default is `off`.

## Limits and follow-up

Evidence is unsigned in this release. It is trusted only inside the run that produced it, which is the same trust a job result has today. Code running in that job could forge a record, just as it could forge an exit code.

Signing is a follow-up. It needs a signer that runs as a separate OS user on the runner host and signs only results from an executor it started. The verifier would then check the `signature` field against public keys held outside the repository. Reuse across runs, skipping unaffected shards, and accepting evidence from agent machines all wait for that signer.
