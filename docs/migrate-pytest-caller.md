# Migrate a hand-written pytest caller

This guide is for a repository that already has its own `ci.yml` and a script that asserts tests actually ran. It does not name any private repository.

## What stays the same

- Callers stay on their existing self-hosted runners. Do not add GitHub-hosted or larger runners.
- Docs-only skips still require every changed file to match `docs-paths`.
- A label cannot skip lint, test, or build.
- The zero-work guard stays opt-in. Keep the existing tests-ran assertion until the guard is reviewed, then move to `zero-work-guard: enforce` as the example does.
- Fork pull requests never write reuse records or selection maps.

## Steps

1. Keep the caller workflow file. Point it at `@v0`. Callers coming from v0.4 should read [migrate-v0.5.md](migrate-v0.5.md).
2. After one green full-suite run on the integration branch, set `test-select: report` and `result-reuse: report`. Those inputs default to `off` on fast-gate and to `report` on the standalone actions. Report mode computes the same selection and reuse lookup as enforce, writes the evidence to the job summary and `ci-summary.json`, and still runs every test and every job.
3. Commit `.ci/test-select.json` and `.ci/reuse.json`. The reuse key covers every tracked file. Declare the main inputs, such as `tests/**`, `uv.lock`, and `pyproject.toml`, and use `exclude` for files the job never reads. See [result-reuse.md](result-reuse.md).
4. Change the pytest command so a subset run still writes JUnit to `CI_JUNIT_PATH`. Fast-gate appends selected files when selection is on and the command is a single simple pytest command.
5. Keep the tests-ran assertion. A reused job restores the previous JUnit and work-count, so a zero-test reuse still fails the guard. A run without JUnit can be reused when its stored work count shows executed tests.
6. Add a nightly caller that sets `test-select: enforce` so the selection map is refreshed even when no merge landed that day.
7. Keep report mode on until the aggregated escape bound is acceptable. Confirm each report run executed the full suite, `would_have_missed` stayed false, and every would-reuse decision would have been correct. See [test-selection.md](test-selection.md).
8. After that, set `test-select: enforce` and `result-reuse: enforce`. Confirm one small pull request runs a subset, one config or `conftest.py` change runs the full suite, and a tampered reuse record runs the tests.

## Fail closed

The full suite runs when any of these are true: missing or stale map, map hash mismatch, map from another OS/Python/pytest, missing base commit, empty change list, `conftest.py`, a module imported by any `conftest.py` directly or transitively, lockfile, `pyproject.toml`, CI files, build scripts, new or unknown files, a deleted mapped file, a documentation path mixed with any other change, unreadable Python, a star import, including a conftest `from pkg import *` when the package `__all__` lists a submodule, an undeclared dynamic import such as `importlib.import_module` or `__import__`, a `conftest.py` that launches subprocesses, a compound test command, `pytest_plugins`, a pytest plugin entry point, empty selection, or a non-pytest language without a trusted selector.

Result reuse skips a job only when the SHA-256 key over the tracked tree, declared inputs, command, workflow, ci-workflows SHA, toolchains, OS, repository identity, and selection fingerprint matches an unexpired passing record whose HMAC verifies. A missing, tampered, or incomplete record runs the job. A missing repository identity runs the job. A stored record whose repository field is missing or does not match the current repository is rejected and the job runs.

## Cached environments

On a self-hosted runner, `runner-env` holds a setup lock while it prepares caches and the lockfile-keyed virtualenv. That lock is released when setup finishes. A later `uv sync` in the test command writes the shared virtualenv without that lock. Keep one job at a time on a runner until a later release covers that sync, or run the sync only after confirming no other job is using the same environment.

## Example caller

See [examples/pytest-self-hosted.yml](../examples/pytest-self-hosted.yml).
