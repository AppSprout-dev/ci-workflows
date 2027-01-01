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
2. Add `test-select: enforce` and `result-reuse: enforce` only after one green full-suite run on the integration branch. Those inputs default to `off`.
3. Commit `.ci/test-select.json` and `.ci/reuse.json`. List every test input in the reuse file, including lockfiles and `pyproject.toml`.
4. Change the pytest command so a subset run still writes JUnit to `CI_JUNIT_PATH`. Fast-gate appends selected files when selection is on.
5. Keep the tests-ran assertion. A reused job restores the previous JUnit and work-count, so a zero-test reuse still fails the guard.
6. Add a nightly caller that sets `test-select: enforce` so the selection map is refreshed even when no merge landed that day.
7. Confirm one small pull request runs a subset, one config or `conftest.py` change runs the full suite, and a tampered reuse record runs the tests.

## Fail closed

The full suite runs when any of these are true: missing or stale map, map hash mismatch, map from another OS/Python/pytest, missing base commit, empty change list, `conftest.py`, lockfile, `pyproject.toml`, CI files, build scripts, new or unknown files, unreadable Python, empty selection, or a non-pytest language without a trusted selector.

Result reuse skips a job only when the SHA-256 key over declared inputs, command, workflow, ci-workflows SHA, toolchains, OS, and selection fingerprint matches a passing record whose own hash still verifies. A missing, tampered, or incomplete record runs the job.

## Example caller

See [examples/pytest-self-hosted.yml](../examples/pytest-self-hosted.yml).
