# Migrate a hand-written pytest caller

This guide is for a repository that already has its own `ci.yml` and a script that asserts tests actually ran. It does not name any private repository.

## What stays the same

- Callers stay on their existing self-hosted runners. Do not add GitHub-hosted or larger runners.
- Docs-only skips still require every changed file to match `docs-paths`.
- A label cannot skip lint, test, or build.
- The zero-work guard stays opt-in. Keep the existing tests-ran assertion until the guard is reviewed.
- Fork pull requests never write reuse records or selection maps.

## Steps

1. Keep the caller workflow file. Point it at this repository after the maintainer tags `v0.4.0`. Until that tag exists, pin the pull request commit SHA.
2. After one green full-suite run on the integration branch, set `test-select: report` and `result-reuse: report`. Those inputs default to `off`. Report mode computes the same selection and reuse lookup as enforce, writes the evidence to the job summary and `ci-summary.json`, and still runs every test and every job.
3. Commit `.ci/test-select.json` and `.ci/reuse.json`. The reuse key covers only declared inputs. List every file the test job reads, including lockfiles, `pyproject.toml`, fixtures, and helper scripts. An undeclared file can change without forcing a rerun.
4. Change the pytest command so a subset run still writes JUnit to `CI_JUNIT_PATH`. Fast-gate appends selected files when selection is on.
5. Keep the tests-ran assertion. A reused job restores the previous JUnit and work-count, so a zero-test reuse still fails the guard.
6. Add a nightly caller that sets `test-select: enforce` so the selection map is refreshed even when no merge landed that day.
7. Keep report mode on for N pull requests. Confirm each report run executed the full suite, `would_have_missed` stayed false, and every would-reuse decision would have been correct.
8. After those N pull requests of clean evidence, set `test-select: enforce` and `result-reuse: enforce`. Confirm one small pull request runs a subset, one config or `conftest.py` change runs the full suite, and a tampered reuse record runs the tests.

## Fail closed

The full suite runs when any of these are true: missing or stale map, map hash mismatch, map from another OS/Python/pytest, missing base commit, empty change list, `conftest.py`, a module imported by any `conftest.py` directly or transitively, lockfile, `pyproject.toml`, CI files, build scripts, new or unknown files, a deleted mapped file, a documentation path mixed with any other change, unreadable Python, a star import, including a conftest `from pkg import *` when the package `__all__` lists a submodule, a dynamic import (`importlib.import_module` or `__import__`), `pytest_plugins`, a pytest plugin entry point, empty selection, or a non-pytest language without a trusted selector.

Result reuse skips a job only when the SHA-256 key over declared inputs, command, workflow, ci-workflows SHA, toolchains, OS, repository identity, and selection fingerprint matches a passing record whose own hash still verifies. The key covers only declared inputs, so every test input must be listed. A missing, tampered, or incomplete record runs the job. A missing repository identity runs the job. A stored record whose repository field is missing or does not match the current repository is rejected and the job runs.

## Cached environments

On a self-hosted runner, `runner-env` holds a setup lock while it prepares caches and the lockfile-keyed virtualenv. That lock is released when setup finishes. A later `uv sync` in the test command writes the shared virtualenv without that lock. Keep one job at a time on a runner until a later release covers that sync, or run the sync only after confirming no other job is using the same environment.

## Example caller

See [examples/pytest-self-hosted.yml](../examples/pytest-self-hosted.yml).
