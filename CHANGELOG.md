# Changelog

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
