# ci-workflows

Shared GitHub Actions workflows and setup actions for AppSprout-dev and partner repos.

This repository is public on purpose. A private workflow repository can only be called by repositories owned by the same account. Callers can live under more than one owner, so the shared workflows have to be public.

## What a reusable workflow is

A reusable workflow is a workflow file that other repositories can call, instead of copying the same YAML into every project. The caller keeps a short workflow. The shared file lives here and starts with `on: workflow_call`.

A composite or JavaScript action is a smaller reusable step, such as "set up this runner's isolated caches."

## How to call it

From an organization repository or a personal repository, add a caller workflow:

```yaml
jobs:
  ci:
    uses: AppSprout-dev/ci-workflows/.github/workflows/fast-gate.yml@v0
    with:
      lint-command: cargo clippy --all-targets -- -D warnings
      test-command: cargo test --all-targets
      toolchains: rust
```

Partner repos call the same public path. They do not need to be members of the AppSprout-dev org to use these workflows.

The caller workflow should grant `contents: read`, `actions: read`, and `pull-requests: read`. The shared workflows check out this public repository at the pinned SHA, download JUnit artifacts, and read pull request labels. A `force-full-ci` label can require full CI. No label can skip lint, test, or build.

`secrets: inherit` only works when the caller and the called workflow are in the same organization. Personal repositories must pass secrets by name:

```yaml
    secrets:
      NUGET_AUTH_TOKEN: ${{ secrets.NUGET_AUTH_TOKEN }}
```

This first release does not consume caller secrets inside the shared workflows. If a command needs a secret, pass it in the caller and keep the value out of logs.

## Pinning

- `@v0` follows the latest v0.x tag. Use this for normal callers.
- A full commit SHA is strict pinning. Use this when a repository must not move until someone updates the SHA on purpose.
- Release `N` accepts artifacts written by release `N-1`. See [docs/cross-version.md](docs/cross-version.md).
- Behavior that changed in v0.5.0 is listed in [docs/migrate-v0.5.md](docs/migrate-v0.5.md).

```yaml
uses: AppSprout-dev/ci-workflows/.github/workflows/fast-gate.yml@0123456789abcdef0123456789abcdef01234567
```

The required check name is usually `ci / ci-gate` or `fast-gate / ci-gate`, depending on the caller job id. Point branch protection at that check.

## How merges work in this repository

Pull requests land on `main` only after this repository's CI is green. The workflow file is [`.github/workflows/ci.yml`](.github/workflows/ci.yml). It runs on `push` to `main`, on `pull_request`, and on `merge_group`.

Related checks share jobs. [`.github/ci-coverage.json`](.github/ci-coverage.json) lists every check this workflow ran before v0.5.0 and where it runs now. The stable aggregate check is the job named `ci-gate`. That job runs even when an earlier job failed. It passes only when every listed CI job succeeded, every manifest entry is still present and unchanged in `ci.yml`, and each of those steps succeeded in the run. Use `ci-gate` as the one required status check.

Two live `fast-gate` calls cover the parallel and build-before-test layouts, and both force full CI so a docs-only pull request still exercises them. `node test/replay-self-tests.js` runs all six original `fast-gate` scenarios with their original inputs through the current `fast-gate.yml` and applies the original assertions. `node tools/coverage-gate.js check` validates the manifest locally. To change a covered step on purpose, update its entry and the `BASELINE_DIGEST` in `tools/coverage-gate.js` in the same pull request.

When a push to `main` lands the exact commit that a merge queue run verified in the last 24 hours, CI reuses that run. `ci-gate` looks the run up again and requires every covered check in it to have succeeded. Any doubt runs everything.

A merge queue, once enabled by the maintainer, tests the queued combination on a temporary merge-group commit before anything lands on `main`. The `merge_group` trigger is what makes `ci-gate` report for that commit. After a push to `main`, the same workflow writes a short merge record to the `ci-gate` job summary: the commit, the associated pull requests, and whether this CI run found that `main` broke.

Callers that require `ci-gate` and later enable a merge queue must add `merge_group` to their own caller workflow. Reusable workflows inherit that event from the caller.

## When to call fast-gate, and when to keep an existing workflow

Call `fast-gate.yml` when the repository can accept that workflow's job graph: `changes`, `docs`, `lint`, `test`, `build`, `ci-gate`, and `ci-summary`. That is the right default for a single lint/test/build caller.

Keep the repository's own workflow and call the shared actions from it when any of these are true:

- Branch protection requires exact job names. A reusable workflow prefixes those names (`ci / build` instead of `build`).
- The app is built once and several legs download that artifact.
- A secret must be set in one restore step and cleared afterwards.
- Docs-only pull requests skip CI with `paths-ignore`, or skipped and cancelled legs must fail the gate.
- The runner has Windows PowerShell 5.1 and no `pwsh`.

In that shape, call `actions/runner-env`, `actions/job-summary`, `actions/ci-gate` with `required-jobs` and `fail-closed: true`, and `actions/ci-summary`. See [examples/windows-compiled-app.yml](examples/windows-compiled-app.yml).

## Runner choice

- Public repositories use standard GitHub-hosted runners (`ubuntu-latest`). Those minutes are free for public repositories.
- Private repositories use self-hosted runners.
- If the caller omits `runs-on`, the workflow picks from `github.event.repository.private`.
- The default never selects GitHub larger runners. Pass a JSON array when you need specific labels, for example `'["self-hosted","Windows","X64","my-windows-runner"]'`.
- `light-runs-on` sends light jobs to a second label set. Empty falls back to `runs-on`. Light jobs are change detection when `static-check` is off, docs, lint with no toolchains, `ci-gate`, and `ci-summary`. Test, build, and static-check stay on `runs-on`. A generic Linux ARM64 example is in [examples/linux-light-runners.yml](examples/linux-light-runners.yml).

On GitHub-hosted runners, `runner-env` is a no-op and the workflow restores `actions/cache`. On self-hosted runners, `runner-env` roots toolchain and package caches under `${CI_CACHE_ROOT:-$HOME/.ci-cache}/<runner_key>/` so two runners on one machine do not share `~/.cargo`, `~/.rustup`, uv, npm, NuGet, or `target/`. That persistent cache holds cargo `target/` and registry plus uv/pip, so a self-hosted job does not upload or download those directories through the GitHub cache service. Jobs with `rust: true` or `cargo-slot: "true"` claim a cargo target slot, and concurrent jobs claim separate ones. `runner-env` releases the claimed slot when the job ends, so the next sequential job reuses the lowest free slot and a warm `target/`. Repositories that share one runner share the slot-0 `target/` budget. The cache is bounded by `cache-max-gb`. An empty value keeps the bound last enforced on that runner, or 30 GiB. The cache is measured and cleaned when a job ends, and `skip-cache-maintenance: "true"` skips that for one job. Maintenance holds the runner setup lock and skips claimed slots and active overflow directories. Fork pull requests use a scratch cache and do not write the trusted runner cache.

If a requested toolchain is already on `PATH` and still runs, `runner-env` reuses it. Rust is checked with the runner's original `CARGO_HOME` and `RUSTUP_HOME`, because rustup proxies stop working after those homes move. If that existing Rust is not usable, `runner-env` falls back to the isolated toolchain and puts its bin on `PATH`. It does not install .NET SDK 8.0 over a machine that already has .NET 10. `dotnet-channel` is used only when `dotnet` is requested and no `dotnet` command is on `PATH`. A second `runner-env` call in the same job may reuse this runner's own isolated `dotnet`.

## Tiers

1. **Fast gate** (`fast-gate.yml`): path filter, lint, unit tests, docs checks, then one required `ci-gate` job. Timings are reported, not enforced. Docs-only means every changed file matches `docs-paths`, including a change that touches only `README.md`, `CHANGELOG.md`, or `docs/**`. That decision uses dorny/paths-filter with `predicate-quantifier: some-with-excludes`. Any other change, including an empty or unknown change list, runs full CI.
2. **Perf gate** (`perf-gate.yml`): schedule or manual, own concurrency group, repeated measurements normalized against a same-run reference workload. The caller must set `max-median-ms`, `max-ratio`, or both. A missing or non-numeric limit fails the job, and so does a sample that is not a finite number.
3. **Nightly** (`nightly.yml`): deeper checks on a schedule or manual run.
4. **Paid / GPU** (`paid-gpu.yml`): manual only. `confirm_paid_run` defaults to `DENIED`. The first steps exit before checking out the caller unless the value is exactly `APPROVED`.

Every job writes a short step summary. Fast-gate uploads JUnit XML and one `ci-summary.json` artifact. The schema is in [docs/ci-summary-schema.md](docs/ci-summary-schema.md).

## Zero-work guard

A test command can exit 0 after running nothing. `zero-work-guard` on `fast-gate.yml` or `actions/ci-gate` makes that a counted result. The default is `off`.

In every mode, the fast-gate test job deletes stale report files, sets `CI_JUNIT_PATH` and `CI_WORK_COUNT_PATH`, runs the caller command, then runs `actions/work-count`. A report that contains failed tests fails ci-gate in every mode, even when the command exited 0 or the job is excused from the guard. With the guard on, the command's output is captured too.

When the guard is `report` or `enforce`, ci-gate reads the uploaded count. Enforce fails a succeeded job that executed zero tests, wrote no readable report, or uploaded no count file. Report mode records the same zero-work findings and leaves the job result unchanged. A missing count is never treated as a pass when enforce is on. Under enforce, an empty or unspecified `zero-work-jobs` list also fails. `fast-gate.yml` names `test`, or `test-after-build` when `build-before-test` is true. A skipped guarded job is not treated as already failed.

Write JUnit XML to `CI_JUNIT_PATH` when you can. A custom program can write `{"executed": N}` to `CI_WORK_COUNT_PATH`, with an optional `"failed": N`. That file is used when captured output has no recognizable summary. Matrix jobs that call `actions/work-count` directly set a distinct `leg` per job, and ci-gate combines the legs. A job that legitimately does no countable work can be left out of `zero-work-jobs`, or excused by a committed `.ci/zero-work-allow.json` entry with a reason and optional expiry. That entry shows in the gate log and in ci-summary as `opted-out`. An environment variable cannot excuse a job.

Docs-only changes skip lint, test, and build on purpose. The guard records `not-applicable` and does not fail. This release counts tests only. A lint or static-check run that scanned zero files is future work.

The guard stays opt-in. A caller repository switches it from `off` to `report` or `enforce` only after evidence that its test command writes a countable report on real runs, including a ci-summary that shows `executed` counts and a check that a zero-test or missing-count run fails under enforce. The repository owner decides, after the shared-workflows maintainer reviews that evidence. Until that review, the guard stays `off`. Moving `@v0` does not turn it on.

## Planted failures

`.github/workflows/planted-failures.yml` copies the commit under test, runs the gate on an unchanged scratch copy, then applies each catalog plant. The control must be green. Each plant must turn the gate red for the expected reason. A plant that stays green means the gate has a hole. The scratch copy has no remote, and the workflow token stays read-only. Each plant run has its own timeout.

Callers run that check as one job by default, so a self-hosted caller does not fan out across runners. Set `parallel: true` to run each plant in its own job. That matrix is for this repository's GitHub-hosted self-tests. GitHub caps a matrix at 256 jobs, so a parallel catalog may list at most 256 plants. Each plant `id` must be 1-64 characters from `[A-Za-z0-9._-]`, because the id becomes an artifact and directory name. Any other id fails closed.

This repository runs that check on a schedule and on pull requests, on standard GitHub-hosted runners, with `parallel: true` and `shards: 3`, which packs the plants into three jobs. The final job still requires a result for every plant in the catalog. Other repositories stay opt-in. A repository turns the workflow on with a catalog at `.ci/plants/catalog.json` and a caller workflow only after evidence that the negative control is green and each plant goes red for the expected reason. That evidence is a `planted-failures.json` from the run. The repository owner decides, after the shared-workflows maintainer reviews that evidence. `timeout-minutes` is required. Plants should use the fast gate only.

## How to roll out a change safely

1. Open a pull request in this repository.
2. Wait for this repository's own CI on GitHub-hosted runners.
3. After merge, the maintainer tags the release (`v0.5.0`).
4. Try the new tag on one caller repository.
5. If that caller is green, the maintainer moves `v0`, and callers on `@v0` pick it up. The move is forward-only; see [RELEASING.md](RELEASING.md).

Do not point every caller at `main`. A bad commit would land everywhere at once.

## Security

- Pass secrets explicitly from the caller. Do not rely on `secrets: inherit` across owners.
- Pass fixed strings to command inputs such as `lint-command`, `test-command`, `build-command`, `docs-command`, and the perf, nightly, and GPU commands. Those inputs run as shell code, so never build them from untrusted input.
- Never run untrusted fork pull requests on self-hosted runners. Those machines keep credentials and a persistent disk.
- Avoid `pull_request_target` workflows that check out pull request code. That combination runs with the base repository's secrets.
- Keep secrets out of logs, step summaries, and cache keys. Cache keys should hash lockfiles, not tokens.
- `paid-gpu.yml` stays fail-closed. A missing or mistyped approval must not start a paid machine.

## What callers need on the runner

The shared helper actions run on the Node.js runtime that ships inside the GitHub Actions runner. Callers do not install Python, Node packages, or this repository's `node_modules`.

`runner-env` is native bash on Linux. On Windows it prefers `pwsh` when that command is on `PATH` and falls back to Windows PowerShell 5.1. Callers do not need to install PowerShell 7.

`ci-gate` defaults to the fast-gate contract. In that mode any job in `needs` outside the contract must succeed. Pass `required-jobs` (comma-separated or a JSON array) and `fail-closed: true` to require success from an arbitrary job list. In fail-closed mode, failure, skip, cancel, and a missing result all fail the gate. That mode does not read the fast-gate `changes` job. Pass `require-all-needs: true` to fail when `needs` and `required-jobs` are not the same set.

Unknown input values fail closed. Mode inputs and `shell` must be written exactly, with no surrounding whitespace. `shell` must be `bash` or `pwsh`. `toolchains` must be exact names from `rust`, `python-uv`, `node`, and `dotnet`. Boolean inputs accept `true`/`false` and the aliases `1`/`yes`/`on` and `0`/`no`/`off`. `runs-on` must be a non-empty JSON array of non-empty strings when set. The job is already scheduled when that check runs, so a label that matches no runner can still leave it queued.

## Check first

`fast-gate.yml` accepts `static-check: enforce` or `report`. The default is `off`, so moving `@v0` does not change a caller that leaves the input unset. When the input is on, the existing `changes` job installs toolchains, runs `static-check-install-command` when set, and then runs `actions/static-check`. A docs-only change skips the check and records `skipped-docs-only`. A failed or errored check fails `changes`, GitHub skips the jobs that need it, and `ci-gate` fails.

C# and Rust run only ast-grep rules in `changes`. Compiler and analyzer checks stay in `build`. `build-before-test: true` makes tests wait for `build`. When `static-check` is on, the `build` checkout fetches full history so the baseline ratchet can read the base commit. If a baseline file exists and that commit is missing, the check fails.

A baseline override needs an approving review from the repository owner or from a CODEOWNERS entry for the override file. CODEOWNERS is read from the base commit, looking in `.github/CODEOWNERS`, `CODEOWNERS`, and `docs/CODEOWNERS` in that order. An organization cannot review a pull request, so organization repositories must list individual approver logins there. Team entries are not expanded.

Callers that keep their own workflow can use `actions/static-check` as an early step. The caller installs toolchains and project dependencies first.

Agents can run the same check from a repository root without checking out this repository:

```bash
npx -y github:AppSprout-dev/ci-workflows#<full-commit-sha> --base origin/main
```

Pin that command to the same commit as CI. Do not use the floating `v0` locally if CI is pinned. Save the command in an npm script or in `AGENTS.md`.

## Affected-test selection

`test-select: report` computes the same pytest or cargo selection as enforce, writes it to the job summary and `ci-summary.json`, and still runs the full suite. After the full run it records whether any failure sat outside that selection. `test-select: enforce` on fast-gate runs only the pytest files or cargo crates a pull request can affect. The default is `off`. Push and merge runs on `integration-branch`, and nightly runs, still execute the full suite and refresh the selection map. The selector fails closed to the full suite when it cannot map a change confidently. A changed module that any `conftest.py` imports, directly or through another module, runs the full suite. Documentation paths such as `**/*.md`, `docs/**`, `LICENSE*`, and `.gitignore` are ignored only when every changed file matches them; a mixed change runs the full suite. Cargo selection uses `cargo metadata` and runs the changed crate plus reverse dependents. A root package maps only `src/`, `tests/`, `benches/`, `examples/`, and its own `Cargo.toml` or `build.rs`; any other unmapped path runs the full suite. Pytest selection also runs the full suite when a test or conftest uses a star import, a dynamic import, `pytest_plugins`, or a pytest plugin entry point. Report-mode outcomes are aggregated into an escape rate with an upper bound, and a recorded escape sends enforce back to the full suite. The standalone `actions/test-select` defaults to `report`. See [docs/test-selection.md](docs/test-selection.md), [docs/migrate-pytest-caller.md](docs/migrate-pytest-caller.md), and [docs/migrate-cargo-caller.md](docs/migrate-cargo-caller.md).

## Result reuse

`result-reuse: report` computes the reuse key, records whether a matching passing record would have been reused and from which run, and still runs the job. After the job it records whether that reuse would have been correct. `result-reuse: enforce` skips a job only when a cryptographic key matches an authenticated passing result. The key covers every tracked file except `exclude` globs in `.ci/reuse.json`, plus declared `inputs`, the command, workflow, ci-workflows SHA, toolchains, runner environment, repository identity, and selection fingerprint. A new file changes the key. Records expire, and the integration branch never trusts a record written by a pull request. The default is `off` on fast-gate and `report` on the standalone action. See [docs/result-reuse.md](docs/result-reuse.md). Shadow reuse still records a prediction and never skips. A reused job restores the previous JUnit and work-count files and names the source run in the job summary. A cargo workspace must declare `Cargo.toml`, `Cargo.lock`, and any toolchain files, or the job runs. The cargo reuse key also includes `RUSTFLAGS`, `CARGO_ENCODED_RUSTFLAGS`, `CARGO_BUILD_TARGET`, `cargo -V`, `rustc -V`, and every member `Cargo.toml`. A stored record whose repository field is missing or does not match the current repository is rejected and the job runs.

On a self-hosted runner, the `runner-env` setup lock covers cache and virtualenv preparation. It does not cover a later `uv sync` into that shared virtualenv.

## Worker cap

`max-workers` on fast-gate or `runner-env` caps `CARGO_BUILD_JOBS`, `RUST_TEST_THREADS`, pytest-xdist auto workers, and `DOTNET_PROCESSOR_COUNT` for `dotnet build` and `dotnet test`. The default is empty, so a caller that leaves it unset keeps today's thread defaults.

## Shadow reuse

`shadow-reuse: true` on fast-gate, or `actions/shadow-reuse` in a caller workflow, computes a content-addressed key and writes whether a prior success would have matched. The job still runs in full. Shadow mode never skips, short-circuits, or changes a job result. When it is on, lint, test, build, and test-after-build fetch full history so the prediction can compare the base commit. Perf, nightly, paid, GPU, and hardware jobs are never eligible. It reads the same records as `result-reuse`.

`ci-summary` fills `failed_jobs[].step` from the current run's jobs API when `github-token` is set and the workflow grants `actions: read`. It fills `test_id` from uploaded JUnit, including a wrapper `<testsuite name="job-id">` file and UTF-8 BOM XML from Windows PowerShell 5.1. `step` stays null when the token is missing, `actions: read` is missing, the jobs API call fails, the job name cannot be matched, or the failed job has no failed step (skipped jobs have no steps). `test_id` stays null when no matching JUnit failure is present.

Path filtering uses [dorny/paths-filter](https://github.com/dorny/paths-filter), pinned to a commit SHA, with `predicate-quantifier: some-with-excludes` so docs-path exclusions apply.

## Evidence-based CI

`actions/ci-evidence` and `tools/ci.js` run per-shard tasks for the obligations declared in `.ci/policy.json`, and one verifier decides whether each shard has passing evidence. Agents can propose extra work or a different order and cannot mark work satisfied. `evidence: report` on fast-gate compares that verifier with `ci-gate`. See [docs/evidence.md](docs/evidence.md).

## Examples

- [examples/linux-self-hosted-private.yml](examples/linux-self-hosted-private.yml)
- [examples/linux-light-runners.yml](examples/linux-light-runners.yml)
- [examples/windows-self-hosted-private.yml](examples/windows-self-hosted-private.yml)
- [examples/windows-compiled-app.yml](examples/windows-compiled-app.yml)
- [examples/public-github-hosted.yml](examples/public-github-hosted.yml)
- [examples/perf-gate.yml](examples/perf-gate.yml)
- [examples/nightly.yml](examples/nightly.yml)
- [examples/paid-gpu.yml](examples/paid-gpu.yml)
- [examples/static-check-fast-gate.yml](examples/static-check-fast-gate.yml)
- [examples/static-check-standalone.yml](examples/static-check-standalone.yml)
- [examples/zero-work-fast-gate.yml](examples/zero-work-fast-gate.yml)
- [examples/zero-work-allow.json](examples/zero-work-allow.json)
- [examples/planted-failures.yml](examples/planted-failures.yml)
- [examples/pytest-self-hosted.yml](examples/pytest-self-hosted.yml)
- [examples/pytest-nightly.yml](examples/pytest-nightly.yml)
- [examples/cargo-self-hosted.yml](examples/cargo-self-hosted.yml)
- [examples/cargo-nightly.yml](examples/cargo-nightly.yml)
- [docs/migrate-v0.5.md](docs/migrate-v0.5.md)
- [docs/result-reuse.md](docs/result-reuse.md)
- [docs/test-selection.md](docs/test-selection.md)
- [docs/evidence.md](docs/evidence.md)
- [docs/audit/2027-01-grok5-audit.md](docs/audit/2027-01-grok5-audit.md)
- [docs/migrate-pytest-caller.md](docs/migrate-pytest-caller.md)
- [docs/migrate-cargo-caller.md](docs/migrate-cargo-caller.md)
- [docs/cross-version.md](docs/cross-version.md)
- [RELEASING.md](RELEASING.md)
- [docs/fleet-board-sync.md](docs/fleet-board-sync.md)
- [examples/fleet-board-sync.yml](examples/fleet-board-sync.yml)
- [examples/fleet-board-sync-auto-add.yml](examples/fleet-board-sync-auto-add.yml)

## Developing this repository

```bash
npm ci
python3 -m pip install --user pytest
npm test
npm run typecheck
npm run bundle
npm run bundle:check
```

Commit the bundled `actions/*/dist` files. CI fails if `dist` is stale.
