# Migrating to v0.5.0

Keep calling `@v0`. No input was removed or renamed, and every new workflow input is optional. v0.5.0 closes paths where a failing or unproven run could look green, so some callers that passed on v0.4 will now fail or run more work. This page lists each case.

## Changes that can turn a run red

| What changed | Who is affected | What to do |
| --- | --- | --- |
| Wrapped commands run with `bash --noprofile --norc -eo pipefail`. The PowerShell wrapper stops at the first failing top-level native command unless the next statement checks `$LASTEXITCODE` or `$?`. | `fast-gate` test commands with `zero-work-guard` on or, under bash, `test-select: enforce`; `perf-gate` commands; and planted-failure gate commands under bash. | Fix the hidden failure, or handle an expected one with `\|\| true` in bash. Source any profile setup explicitly, because a login shell no longer runs. |
| A test report with failures fails `ci-gate` in every mode, including `zero-work-guard: off` and allowlisted jobs. | Commands that exit 0 while a JUnit, TRX, caller count, or captured runner output reports failures, such as `pytest ... \|\| true`. With `zero-work-guard: off`, `fast-gate` now reads the JUnit and caller count files too. | Let failures fail the job, or mark tolerated tests as skipped or expected failures in the report. |
| Jobs in `needs` that the default `ci-gate` does not know must succeed. | Custom workflows that pass extra jobs to `ci-gate` without `required-jobs`. | Leave optional jobs out of `needs`, or list the gating jobs in `required-jobs`. |
| `shell`, `static-check`, `zero-work-guard`, `test-select`, and `result-reuse` must be written exactly. Surrounding whitespace fails, and so does an empty mode. | Callers passing values such as `" enforce"` or `""`. | Use the exact value. |
| `perf-gate` rejects samples and limits that are not finite numbers. | Commands printing values such as `"n/a"` or `""`. | Print a number. |
| `paid-gpu` on Windows requires exactly `APPROVED`. | Windows callers passing another casing. | Pass `APPROVED`. |
| `static-check` reads CODEOWNERS from the base commit and prefers `.github/CODEOWNERS`. | Pull requests that rely on an approver added in the same change. | Get approval from an owner listed on the base branch. |
| In `fast-gate`, `ci-gate`, `ci-summary`, and `changes` (with `static-check: off`) time out after 30 minutes. | Hung jobs. | None expected. |
| `result-reuse` fails on globs with `[]` or `{}`, empty input entries, and invalid `exclude` or `max_age_hours`. `test-select` fails on invalid `dynamic_imports` or `max_escape_rate`. | Callers with brace or bracket globs in `.ci/reuse.json`, and new config fields. | Follow [result-reuse.md](result-reuse.md) and [test-selection.md](test-selection.md). |

## Changes that run more work

- **Standalone defaults.** `actions/result-reuse` and `actions/test-select` now default to `report`. Set `reuse-mode: enforce` or `select-mode: enforce` to keep skipping. `off` now means off.
- **Reuse keys** cover every tracked file. Existing `.ci/reuse.json` files keep working with fewer hits. Add `exclude` globs for files the job never reads.
- **Reuse trust.** A record written by a pull request is reused only by that pull request. The default branch reuses only records written by its own runs. `fast-gate` uses its `integration-branch` input, which defaults to `main`, so set it when your branch has another name.
- **Reuse expiry.** Records expire after 168 hours. Adjust with `max_age_hours`.
- **Cold start.** v0.4 reuse records and the shared selection map on self-hosted runners are ignored. The first run on the integration branch rebuilds them.
- **Unknown origin.** Fork pull requests, pull requests whose head repository is gone, and runs with an unreadable event never reuse results.
- **Stricter selection.** More dependency shapes are followed, and compound commands, `pwsh`, more dynamic-import forms, and unmapped changes run the full suite. See [test-selection.md](test-selection.md).
- **Escape breaker.** One recorded escape sends `enforce` selection back to the full suite until the ledger is cleared or `max_escape_rate` allows it.

## Cache changes on self-hosted runners

- `runner-env` claims a Cargo target slot and sets `CARGO_TARGET_DIR` only when `rust` is true. A job that runs Cargo without `rust: true` should set `cargo-slot: "true"`. Without it, Cargo builds in the workspace `target/` directory.
- An empty `cache-max-gb` keeps the bound last enforced on that runner, or 30 GiB. `fast-gate` still defaults to 30.
- Cache size is measured when the job ends, and at most hourly for jobs without a Cargo slot. Setup trims only when the bound was lowered. Set `skip-cache-maintenance: "true"` to skip that for one job.
- Virtualenvs are keyed on Python lockfiles only, so each is rebuilt once.
- Over budget, whole crates and virtualenvs unused for 14 days are evicted. Incremental output older than 14 days is pruned once a day; `CI_CACHE_PRUNE_DAYS` changes that age.
- A script that calls `release-cache.sh` or `release-cache.ps1` directly should keep `CI_CACHE_CLAIM_TOKEN`, which setup exports. Without it, release works only from the same runner job.

## Summary changes

`ci-summary.json` stays at schema 1.3.0. Cancelled jobs now appear in `failed_jobs`, `test-after-build` failures carry their test ids, and `test_selection` can include `failures` and `escape_stats`. Readers accept any `1.x` version.

## Opting in to new features

- [Evidence-based CI](evidence.md) through `actions/ci-evidence`, `tools/ci.js`, or `evidence: report` on `fast-gate`.
- `leg` on `actions/work-count` for matrix jobs.
- `shards` on `planted-failures.yml` with `parallel: true`.

## Status of the audit roadmap

The [audit](audit/2027-01-grok5-audit.md) describes v0.4.5. Its 22 roadmap steps landed in v0.5.0 as follows.

| Step | Status in v0.5.0 |
| --- | --- |
| 1 Consolidate repository checks | Done. |
| 2 Preserve exit status | Done. |
| 3 Close fail-open edges | Done. |
| 4 Safe reuse keys | Done. |
| 5 Cheap, bounded cache | Done. |
| 6 Owned leases | Done, except kernel-held locks. |
| 7 Trust defaults | Partly. Reuse and selection detect foreign runs themselves, and CODEOWNERS comes from the base commit. |
| 8 Work counting from data | Done. |
| 9 One evidence artifact and one verdict job | Deferred. |
| 10 Failure reports v2 | Done for evidence runs. `ci-summary` gained cancelled jobs, `test-after-build` test ids, and wider redaction. |
| 11 Timing and contention ledger | Per-test timings in evidence runs only. |
| 12 Engine and policy spec | Done. |
| 13 Shadow proof in `fast-gate` | Done. |
| 14 Host signer and shared store | Namespaces, tiers, and expiry for local reuse. Signer and shared store deferred. |
| 15 Shard-level reuse | Deferred. |
| 16 Reuse across `merge_group` and `push` | Done for an identical commit. |
| 17 Dependency-traced selection | Static gaps and declared dynamic imports done. |
| 18 Auditor | Escape bounds and automatic fallback done. |
| 19 Task-graph execution | Deferred. |
| 20 Admission control | Deferred. |
| 21 Agent interface | `ci plan`, `ci run`, `ci verify`, and `ci why` done. |
| 22 Staged releases | Evidence carries the engine digest. The rest is deferred. |

### Deferred work

| Item | Reason |
| --- | --- |
| Refusing fork pull requests on self-hosted runners (#3) and stricter fork detection in `runner-env` | This would stop workflows that run today. It needs a separate decision and an opt-out design. |
| Checksum verification of toolchain installers (#4) | Each toolchain needs its own resolver for published checksums, tested on Linux and Windows, so that floating versions keep installing. |
| Reading `.ci/reuse.json`, `.ci/test-select.json`, and `.ci/zero-work-allow.json` from the base commit | `ci-gate` checks out a single commit, and callers add these files in the same pull request that enables them. The new evidence policy already uses the base commit. |
| Kernel-held slot locks, and failing when `flock` is missing | A lock must outlive the setup process, which needs a supervisor. Requiring `flock` would break macOS hosts. Owner tokens cover the reported bugs. |
| Merging `ci-gate`, `ci-summary`, and `docs` | Callers may require those check names, and merging changes which jobs exist. |
| Build artifact handoff and task-graph execution (#6) | Needs a scheduler and artifact contract. Evidence slices and `needs` are the groundwork. |
| Full failure reports in `ci-summary` | Capturing logs from every `fast-gate` job changes every command step. Evidence runs already produce these records. |
| Regression and contention ledger (#31, #32) | Needs stored history across runs and a measured baseline before any threshold is meaningful. |
| Host signer and shared store (#18) | Needs signing keys and a signer under a separate OS user on each host. |
| Shard reuse across runs | Unsigned evidence is trusted only inside its own run. |
| Reusing pull request results in the merge queue | A pull request can change its own workflow, so its results are not trusted. |
| Observed dependencies and ordering by failure likelihood | Needs runtime tracing and stored history. |
| Seeded-fault auditor and sampled re-execution | Needs a fault generator per language and a budget for extra runs. |
| Admission control and affinity scheduling | Needs a host-level coordinator and measurements on real hosts. |
| `ci bisect` | Depends on cross-run history and a way to run old commits under the current policy. |
| `v0-next` canary channel and generated changelog | Needs a new tag and release automation, which the maintainer owns. |
| `global.json` support (#19) | Changes which SDK is installed, and honoring every `rollForward` policy needs testing on real Windows and Linux runners. |
| Checking `paid-gpu` approval before the paid runner starts | Adds a job to every run. |
| Merge queue follow-ups (#9) | Forcing full CI on every merge group changes caller behavior, and making the merge recorder non-fatal would loosen a check. |
| .NET selection (#15) and equivalence guidance (#33) | Deferred by the audit itself. |
