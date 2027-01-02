# Changelog

## 0.5.0

Keep failures visible, make reuse and selection safe, cut cache overhead, and add evidence-based CI. This release implements the [January 2027 audit](docs/audit/2027-01-grok5-audit.md). Callers stay on `@v0`. Some runs that passed on v0.4 now fail or run more work; see [docs/migrate-v0.5.md](docs/migrate-v0.5.md), which also lists deferred audit items.

### Failures stay failures

- Wrapped test commands, `perf-gate` commands, and planted-failure gates run with `bash --noprofile --norc -eo pipefail`. The PowerShell wrapper stops at the first failing native command and streams its output.
- `ci-gate` fails when any test report contains failures, in every `zero-work-guard` mode. Failures below a clean JUnit header, TRX timeouts, and a caller file's `failed` count are included. Such runs are never recorded for reuse.
- Pytest parsing handles quiet output, runs over a minute, several summaries, and color. The caller count file is used when output has no summary. `leg` on `actions/work-count` combines matrix jobs.
- Mode inputs with surrounding whitespace or an empty value fail. Jobs outside the default `ci-gate` contract must succeed. `perf-gate` rejects non-finite numbers. Input errors are typed.
- Cache slot claims carry an owner token, so a late release cannot free another job's slot. A holder process is signalled only when its start time and boot match. Overflow and scratch directories have unique names.
- Fleet board sync applies label removals whose run was cancelled.
- `static-check` reads CODEOWNERS from the base commit in GitHub's order. `paid-gpu` compares `APPROVED` case-sensitively on Windows.

### Reuse and selection

- Standalone `actions/result-reuse` and `actions/test-select` default to `report`, and `off` does nothing.
- Reuse keys cover the whole tracked tree. `inputs` accepts globs and directories, `exclude` leaves files out, and files are hashed in one batch. Records carry an HMAC, expire after `max_age_hours`, and live in trust namespaces, so the default branch never reuses a pull request's record. Runs without JUnit can be reused from a work count. See [docs/result-reuse.md](docs/result-reuse.md).
- `shadow-reuse` reads the same records as `result-reuse`.
- Selection follows test helpers, imports between tests, modules outside the roots, subprocesses, and cross-crate includes. `dynamic_imports` declares dynamic edges. Unmapped changes and compound commands run the full suite.
- Escape rates are aggregated with a 95% upper bound, in a per-repository ledger or with `tools/escape-rate.js`. An escape, or a bound above `max_escape_rate`, returns `enforce` to the full suite. Stored maps are per repository and written only from the integration branch. See [docs/test-selection.md](docs/test-selection.md).

### Cache overhead

- Setup no longer walks the cache. Size is measured once per job at release, and at most hourly for jobs without a Cargo slot. `skip-cache-maintenance` skips it.
- A Cargo slot is claimed only for Rust jobs or with `cargo-slot: "true"`. Stale output is pruned before an overflow directory is created.
- Eviction removes whole crates, superseded build units, and idle virtualenvs, and deletes files in batches. Virtualenvs are keyed on Python lockfiles only.
- `nightly.yml`, `perf-gate.yml`, and `paid-gpu.yml` accept `cache-max-gb` and `cargo-slot`. An empty bound keeps the one last enforced on the runner. The PowerShell path has the same behavior.

### Evidence

- `actions/ci-evidence` and `tools/ci.js` plan per-shard tasks from `.ci/policy.json`, record evidence and structured failures, and check them with one verifier. The base commit's policy always applies. Proposals can reorder or add work only. Evidence is unsigned and valid within one run. See [docs/evidence.md](docs/evidence.md).
- `evidence` on `fast-gate.yml` compares the verifier with `ci-gate`. The default is `off`.
- `ci-summary` lists cancelled jobs, finds `test-after-build` failures, redacts more token types, and accepts any 1.x schema. `nightly.yml` passes a token for step lookup, and the serial planted-failures summary reports the real result.
- `ci-summary` no longer downloads selection or reuse artifacts when the test job was skipped. `ci-gate`, `ci-summary`, and `changes` without static-check time out after 30 minutes.

### This repository's CI

- CI shows 30 checks, down from 86. `.github/ci-coverage.json` maps every earlier check to where it runs now, and `ci-gate` fails if one is missing, changed, or did not succeed.
- `planted-failures.yml` accepts `shards`. The catalog grows from 8 to 18 plants.
- A push to `main` reuses a green merge queue run of the same commit after re-checking its results.

The maintainer tags `v0.5.0` and moves `v0` after review. This change does not create those tags.

## 0.4.5

- Fleet board sync labels only assert. A trigger label sets the escalate field to Yes. That field is set to No only when an `unlabeled` event removes a trigger label and none remain, or when this run newly adds the item. An `owner:` label sets Owner. Owner is cleared only when an `unlabeled` event removes the last `owner:` label. Other events leave board-set Needs Human and Owner values unchanged. Workstream is still set only, never cleared. Status is never written. The removed label is read from `payload.label.name`, and dry runs accept `--removed-label`.

## 0.4.4

Keep cache trim inside the size budget without holding the setup lock for tens of minutes, and fail closed if that lock cannot be taken.

- `actions/runner-env` trims an over-budget cache with one metadata pass, oldest-first deletion, and remaining size tracked in memory. Hardlinks count once, the way `du` counts them. A final size check replaces the per-file `du` scan that made a large uv cache trim take tens of minutes while `.setup.lock` was held.
- Setup and release log while they wait for `.setup.lock`. A lock timeout fails the job and does not continue without the lock.
- Cancel or exit during cache cleanup kills the cleanup children so they release `.setup.lock`. Budgets, the exclusive lock, claimed-slot protection, and fork isolation are unchanged.
- The same trim, lock-wait, and cancel behavior is in the PowerShell path. On Linux and macOS that path reads hardlink identity with one bulk metadata call. On Windows it uses in-process file info, and counts a file at full size when that identity cannot be read.
- Add reusable workflow `fleet-board-sync.yml` and `actions/fleet-board-sync` so bots manage labels while an organization project stays in sync. Config comes from the caller `config` input or `vars.FLEET_BOARD_CONFIG`: project id, field ids, option maps, skip list, and workstream map. Defaults are empty. Missing config fails closed.
- The escalate field name and trigger labels are configurable. A trigger label adds the item and sets that field to Yes; clearing every trigger label sets No. `owner:<bot>` sets Owner, creating a missing option when needed, and clears Owner when no `owner:` label remains. Workstream comes from the configured repository mapping. Field and option ids are resolved by name at runtime. The action never writes Status, never archives items, and never posts comments.
- The content query uses `repository.issueOrPullRequest(number:)`. `--dry-run` prints intended mutations without writing. `auto-add` defaults to `false`. When true, `opened` and `reopened` add the item unless the repository is on the configured skip list.
- Callers pass the organization secret `FLEET_PROJECT_TOKEN`. A missing token fails once with a clear error. The reusable workflow takes a `runs-on` input and uses the same visibility default as `planted-failures.yml`.

The maintainer tags `v0.4.4` and moves `v0` after review. This change does not create those tags.

## 0.4.3

Release cargo target slots at job end, count cargo tests for the zero-work guard, and cap .NET parallelism with `max-workers`.

- `actions/runner-env` releases the claimed cargo target slot in a post step when the job ends. Callers do not add a release step. Sequential jobs reuse the lowest free slot, so a warm `target/` is kept. Concurrent jobs still claim separate slots. If the job crashes before the post step, the v0.4.2 dead-owner expiry still drops a stale claim.
- `actions/work-count` counts cargo libtest output by summing every `test result:` line across test binaries. Zero executed tests count as zero. cargo-nextest JUnit is accepted through the existing JUnit path. `fast-gate` captures test output when `zero-work-guard` is on so a cargo caller does not need a JUnit file.
- `max-workers` also sets `DOTNET_PROCESSOR_COUNT`, which caps `dotnet build` and `dotnet test` parallelism. The default stays empty, so a caller that leaves it unset keeps today's thread defaults.
- Cargo test selection keeps the caller's original quoting when it rewrites `--workspace`. A double-quoted `"$FILTER"` still expands; a single-quoted `'$FILTER'` stays literal.
- A cargo target claim stays live for the job even when `Runner.Worker` is not an ancestor of setup. The post step still releases the slot at job end. Crash recovery still expires a claim whose owner is gone.
- A v0.4.1 pid-less claim is released when no matching runner worker is live. If that cannot be proved, the claim stays until the previous 6-hour age limit, so a live slot is not stolen.
- Release `N` accepts artifacts written by release `N-1`, so a `@v0` move mid-run does not break work-count files, reuse records, selection output, or ci-summary inputs. Malformed artifacts still fail closed.
- `shadow-reuse` hashes the same `extra-json` object as `result-reuse`, including the empty object when the input is unset. The same declared inputs now produce the same key.
- `fast-gate.yml` and `nightly.yml` accept `light-runs-on`. Light jobs use it when set and fall back to `runs-on` when it is empty. The default is empty, so a caller that leaves it unset keeps today's runner choice. Test, build, and static-check jobs stay on `runs-on`.
- Unrecognized mode values fail closed with a clear error. `result-reuse` `mode` and `reuse-mode`, `test-select` `select-mode` and `phase`, `zero-work-guard`, `work-count` `mode`, `kind`, and `runner-kind`, and the other enum inputs no longer fall back to a default or a real lookup.
- Moving `v0` is forward-only. `tools/move-v0.js` refuses to point `v0` at a lower semantic version than its current target. If `v0` is missing from a shallow tagless checkout, the helper fetches tags and still fails closed when the current release cannot be resolved. See [RELEASING.md](RELEASING.md).
- Self-test job lookups paginate past the first 100 jobs.
- Plant ids must be 1-64 characters from `[A-Za-z0-9._-]`. A parallel planted-failures catalog may list at most 256 plants.
- Reusable `planted-failures.yml` runs as one job by default. `parallel: true` opts into the per-plant matrix used by this repository's GitHub-hosted self-tests.
- Planted-failures restores full history and tags before cloning a shallow checkout. The scratch copy still drops remotes, and the control gate still has to pass.

The maintainer tags `v0.4.3` and moves `v0` after review. This change does not create those tags.

## 0.4.2

Report mode for affected-test selection and result reuse, so a caller can collect evidence before enforce.

- `test-select` and `result-reuse` accept `report` as well as `off` and `enforce`. Defaults stay `off`. Enforce behavior is unchanged.
- `test-select: report` computes the same selection and reason as enforce, writes them to the job summary and `ci-summary.json` marked report, and still runs the full suite. After the full run it records whether any JUnit failure sat outside that selection.
- `result-reuse: report` computes the key, looks up a matching passing record, records would-reuse and the source run, and still runs the job. After the job it records whether the real result matched, so a later enforce decision can be judged.
- Report mode never skips tests or jobs. A would-have-missed failure is surfaced in the job summary and `ci-summary.json`.
- Migration guides ask callers to run report first, then enforce after N pull requests of clean evidence.
- Windows `runner-env` waits and retries `.setup.lock` the same way the Unix path waits on `flock`, so a setup that overlaps a release does not fail on the first sharing violation.
- Windows cache lock wait no longer gives up after 10 minutes. Setup can hold the lock through toolchain installs. Release still drops the claimed slot if it throws.
- Cache maintenance expires slot and overflow claims whose owning process or job is gone, including when the cache is under budget.
- Abandoned untrusted or fork scratch directories are collected during maintenance once their owner is gone.
- Selected cargo `-p` flags are inserted before the real `--` separator. A quoted ` -- ` inside an earlier argument is left alone.

The maintainer tags `v0.4.2` and moves `v0` after review. This change does not create those tags.

## 0.4.1

Cargo fail-closed reuse, crate-level affected-test selection, a persistent per-runner local cache, and an optional worker cap.

- `test-select: enforce` now accepts `"language": "cargo"`. A pull request runs the changed crate plus reverse dependents from `cargo metadata`. Anything the selector cannot map confidently runs the full suite: `Cargo.lock`, any `Cargo.toml`, `build.rs`, toolchain files, `.cargo/` config, CI files, a deleted mapped file, a documentation path mixed with another change, a stale or missing map, or a map from another environment. The selection and reason are written to the job summary and `ci-summary.json`.
- `result-reuse: enforce` on a cargo workspace runs the job unless the declared inputs include `Cargo.toml`, `Cargo.lock`, and any toolchain or `.cargo/config` files. The same fail-closed cases as v0.4.0 still apply: fork pull requests, missing inputs, missing repository identity, tampered records, and never-eligible jobs.
- Self-hosted `runner-env` keeps cargo `target/` and registry plus uv/pip caches on the runner. Isolated jobs skip the GitHub cache restore and save. Concurrent jobs on one runner claim separate cargo target slots. The cache is bounded and cleaned when it exceeds `cache-max-gb`. Fork pull requests use a scratch cache and do not write the trusted runner cache.
- `max-workers` caps `CARGO_BUILD_JOBS`, `RUST_TEST_THREADS`, and `PYTEST_XDIST_AUTO_NUM_WORKERS`. The default is empty, so a caller that leaves it unset keeps today's thread defaults.
- Pytest selection fails closed on import forms the static resolver cannot map with confidence: `from pkg import *`, `importlib.import_module`, `__import__`, `pytest_plugins` in a conftest or test, and pytest plugin entry points. `import a.b as c`, `from . import x`, and `from .. import x` stay mapped when the resolver can name the module.
- A conftest `from pkg import *` runs the full suite even when the package `__init__.py` lists a submodule in `__all__` without importing it. A change to that submodule is not treated as a mapped subset.
- Result reuse rejects a stored record whose `repository` field is missing or does not match the current repository, and the job runs.
- Defaults stay `off` or empty, so a v0.4.0 caller that leaves the new inputs unset sees no behavior change.
- Fork detection requires a `pull_request` event, so push, merge-queue, schedule, and dispatch runs warm the persistent cache. Cache maintenance holds `.setup.lock` and skips claimed slots and active overflow directories. Fork pull requests see only their scratch cache. A root cargo package maps `src/`, `tests/`, `benches/`, `examples/`, `Cargo.toml`, and `build.rs`; any other unmapped path runs the full suite. Selected cargo `-p` flags are inserted before `--`. The cargo reuse key also covers `RUSTFLAGS`, `CARGO_ENCODED_RUSTFLAGS`, `CARGO_BUILD_TARGET`, `cargo -V`, `rustc -V`, and every member `Cargo.toml`. Repositories that share one runner share the slot-0 `target/` budget.

The maintainer tags `v0.4.1` and moves `v0` after review. This pull request does not create those tags.

## 0.4.0

Affected-test selection, fail-closed result reuse, and lockfile-keyed self-hosted environments.

- `test-select: enforce` on `fast-gate.yml` runs only the pytest files a pull request can affect. Anything the selector cannot map confidently runs the full suite: config, lockfiles, `conftest.py`, a module imported by any `conftest.py`, CI files, build scripts, new or unknown files, a deleted mapped file, a documentation path mixed with another change, a stale or missing map, or a map from another environment. The selection and reason are written to the job summary and `ci-summary.json`.
- Push and merge runs on the caller `integration-branch`, and nightly runs, still execute the full suite and refresh the selection map. Nothing is dropped; the full suite moves off the pull request critical path.
- `result-reuse: enforce` skips a job only when a SHA-256 key over declared inputs, command, workflow, ci-workflows SHA, toolchains, runner environment, repository identity, and selection fingerprint matches a previously passing record. The key covers only declared inputs, so callers must list every file the job reads. A tampered or incomplete record runs the job. Reused results restore JUnit and work-count files and are labeled with the source run.
- Self-hosted `runner-env` keys the Python virtualenv by lockfile and toolchain, keeps caches per runner, and serializes setup with a lock so concurrent jobs on one runner do not share a half-written environment.
- `ci-summary.json` schema is `1.3.0`. New fields are optional. Readers that ignore unknown fields keep working.
- Defaults stay `off`, so a v0.3.0 caller that leaves the new inputs unset sees no behavior change.

The maintainer tags `v0.4.0` and moves `v0` after review. This pull request does not create those tags.

## 0.3.0

Zero-work guard and nightly planted-failure checks. Real result reuse stays out.

- `actions/work-count` writes `work-count-<job>.json` from JUnit, TRX, runner output, or a caller file. Cleanup mode deletes stale reports before the command runs. The action does not change the test exit code.
- `actions/ci-gate` adds opt-in `zero-work-guard` (`off`, `report`, `enforce`) and `zero-work-jobs`. Default `off` keeps v0.2.0 results. Enforce fails a succeeded job that ran zero tests, reported nothing, or uploaded no count. Enforce also fails when `zero-work-jobs` is empty or unspecified. A skipped guarded job is not treated as already failed. Report mode records the same findings and changes no result. Unknown modes fail.
- A guarded job is excused only by a committed `.ci/zero-work-allow.json` entry with a reason and optional expiry. The opt-out shows in the gate log, step summary, and ci-summary. Environment variables and workflow inputs cannot switch it on.
- `fast-gate.yml` adds opt-in `zero-work-guard`. The test job uploads a count file when the guard is on. When `build-before-test` is true, `test-after-build` uploads `work-count-test-after-build`. ci-gate and ci-summary receive the matching `zero-work-jobs` value. Under enforce, a missing count file fails the upload. Docs-only skips are recorded as `not-applicable`.
- `ci-summary.json` schema is `1.2.0`. New fields are optional. Readers that ignore unknown fields keep working. Summaries written as `1.0.0` and `1.1.0` remain valid.
- `.github/workflows/planted-failures.yml` copies the commit, runs a negative control, then applies one catalog plant at a time. A missed plant, a plant that changes nothing, or a red control fails the job. This repository runs that workflow on a schedule and on pull requests. Adopters opt in.
- File-check counts for lint and static-check are not enforced in this release.

The maintainer tags `v0.3.0` and moves `v0` after review. This pull request does not create those tags.

## 0.2.0

Check-first static checks, stricter input validation, schema 1.1.0, and shadow-mode reuse.

- Input validation is fail-closed. Unknown `fail-closed`, `shell`, `toolchains`, runner-env booleans, `runs-on`, path-decide flags, and perf-gate `warmup` values now fail. Documented values and the existing aliases `1`/`yes`/`on` and `0`/`no`/`off` still work. A caller that already passes a documented value sees no change. A caller that passes an unknown value starts failing.
- `actions/ci-gate` adds opt-in `require-all-needs`. Default behavior of a partial `required-jobs` list is unchanged.
- `actions/static-check` runs pinned ty, ruff, and ast-grep, plus the project's tsc. Unknown config keys are errors. A missing tool is an error, never a pass. The local CLI is `npx -y github:AppSprout-dev/ci-workflows#<full-commit-sha> --base origin/main`.
- `fast-gate.yml` adds opt-in `static-check` (`off` by default), `static-check-install-command`, `static-check-timeout-minutes`, and `build-before-test`. Callers that do not set these inputs keep today's job results. `shadow-reuse` is also opt-in and never skips a job.
- `ci-summary.json` schema is `1.1.0`. New fields are optional. Readers that ignore unknown fields keep working. Summaries written as `1.0.0` remain valid.
- Shadow-mode reuse records what it would have reused and skips nothing. Real reuse is not included.
- When `static-check` or `shadow-reuse` is on, the jobs that read the base commit fetch full history. A missing base commit fails closed when a baseline file already exists. The checkout depth uses string values so a full fetch is not collapsed to a shallow clone.

The maintainer tags `v0.2.0` and moves `v0` after review. This pull request does not create those tags.

## 0.1.1

Fixes from the first private adopter.

- `actions/runner-env` on Windows prefers `pwsh` when it is on `PATH` and falls back to Windows PowerShell 5.1. `setup.ps1` is 5.1-compatible. Callers do not install PowerShell 7.
- `runner-env` reuses a toolchain that is already on `PATH` and still runs. Rust is checked with the runner's original environment so rustup proxies are not treated as missing. If that Rust is not usable, the isolated toolchain is installed and put on `PATH`. It does not install .NET SDK 8.0 over an existing SDK. `dotnet-channel` is used only when `dotnet` is missing. A second call in the same job, and a job that does not request .NET, do not fail just because an isolated SDK directory exists.
- `actions/ci-gate` accepts `required-jobs` and `fail-closed`. Fail-closed mode fails when a required job failed, was skipped, or was cancelled, and does not depend on the fast-gate `changes` job. The default mode is unchanged for `fast-gate.yml`.
- `actions/ci-summary` fills `failed_jobs[].step` from the jobs API when a token with `actions: read` is available, and fills `test_id` from uploaded JUnit, including wrapper files and UTF-8 BOM XML. Unavailable values stay null and are documented.
- Added `examples/windows-compiled-app.yml` for a compiled-app caller that keeps its own workflow.

The maintainer tags `v0.1.1` and moves `v0` after review. This pull request does not create those tags.

## 0.1.0

First shared release of the ci-for-science workflows and actions.

- `actions/runner-env`: per-runner cache isolation for Linux (bash) and Windows (pwsh).
- JavaScript actions (`node24`) for path-filter decisions, ci-gate, paid-run guard, perf gate, job summaries, and `ci-summary.json`.
- Reusable workflows: `fast-gate.yml`, `perf-gate.yml`, `nightly.yml`, `paid-gpu.yml`.
- Default `runs-on`: public repositories use `ubuntu-latest`; private repositories use `self-hosted`.
- Caller examples for Linux self-hosted, Windows self-hosted, and public GitHub-hosted repositories.
- Docs-only skips heavy jobs only when every changed file matches `docs-paths`. Path matching uses dorny/paths-filter with `predicate-quantifier: some-with-excludes`, so a README-only or `docs/**` change skips lint, test, and build. Mixed, empty, and unknown change lists run full CI. A label cannot skip checks.
- `perf-gate` fails closed unless the caller sets a finite `max-median-ms` or `max-ratio`.

The maintainer tags `v0.1.0` and `v0` after merge. This repository does not create those tags.
