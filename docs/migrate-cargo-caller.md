# Migrate a hand-written cargo caller

This guide is for a repository whose main job is a Rust workspace on existing self-hosted runners. It does not name any private repository.

## What stays the same

- Callers stay on their existing self-hosted runners. Do not add GitHub-hosted or larger runners.
- Docs-only skips still require every changed file to match `docs-paths`.
- A label cannot skip lint, test, or build.
- The zero-work guard stays opt-in.
- Fork pull requests never write reuse records or selection maps. They also do not write the trusted per-runner cache. Issue #3, refusing untrusted fork pull requests on self-hosted runners, stays a separate follow-up.

## Why this release exists

On a busy self-hosted host, the heaviest caller is a Rust workspace whose main job runs `cargo test --workspace` with default threads. About 38% of that job is saving and restoring a ~2 GB compiled cache through the GitHub cache service. Host pressure comes from one or two jobs each using every core, not from a long queue.

## Steps

1. Keep the caller on its existing self-hosted runners.
2. After the maintainer tags `v0.4.1`, pin that tag or the merge commit. Until then, pin this pull request SHA. This release sits on top of `v0.4.0`.
3. Call `actions/runner-env` with `rust: true` so `CARGO_HOME`, `CARGO_TARGET_DIR`, `UV_CACHE_DIR`, and `PIP_CACHE_DIR` point at this runner's persistent cache. The action releases the claimed cargo target slot when the job ends. Do not also restore or save that compiled cache through the GitHub cache service.
4. Leave `test-select`, `result-reuse`, and `max-workers` at their defaults until one green full-suite run on the integration branch has refreshed the map.
5. Commit `.ci/test-select.json` with `"language": "cargo"` and `.ci/reuse.json`. Declare `Cargo.toml`, `Cargo.lock`, any toolchain or `.cargo/config` files, and every other file the test job reads. The reuse key covers only declared inputs.
6. Set `test-select: report` and `result-reuse: report` first. Report mode computes the same crate selection and reuse lookup as enforce, writes the evidence to the job summary and `ci-summary.json`, and still runs the full workspace tests and every job. Keep report mode on for N pull requests of clean evidence: `would_have_missed` stays false, and every would-reuse decision would have been correct.
7. After those N pull requests, set `test-select: enforce` and `result-reuse: enforce`. Confirm a small crate change runs that crate plus reverse dependents, a `Cargo.lock` or workspace `Cargo.toml` change runs the full suite, and a tampered reuse record runs the tests.
8. Set `max-workers` only when a job should leave CPU headroom. Empty keeps today's `pytest -n`, `cargo -j`, `RUST_TEST_THREADS`, and .NET processor-count defaults. When `zero-work-guard` is on, cargo libtest output is counted even if the caller does not write JUnit. cargo-nextest JUnit is also accepted.
9. Add the nightly caller so the selection map refreshes even when no merge landed that day.

## Fail closed

The full suite runs when any of these are true: missing or stale map, map hash mismatch, map from another OS/rustc/cargo, missing base commit, empty change list, `Cargo.lock`, any `Cargo.toml`, `build.rs`, toolchain file, `.cargo/` config, CI files, new or unknown files, a deleted mapped file, a documentation path mixed with any other change, cargo metadata failure, empty selection, or a selector error. A root package maps only `src/`, `tests/`, `benches/`, `examples/`, and its own `Cargo.toml` or `build.rs`. A change outside those paths, such as a shared `data/` file included by a member crate, runs the full suite.

Result reuse skips a cargo job only when the declared inputs include the lockfile, workspace manifest, toolchain files, and every other file the job reads, and the SHA-256 key matches a passing record whose own hash still verifies. The key includes repository identity, `RUSTFLAGS`, `CARGO_ENCODED_RUSTFLAGS`, `CARGO_BUILD_TARGET`, `cargo -V`, `rustc -V`, and every member `Cargo.toml`. Repositories that share one runner share the slot-0 `target/` budget. A missing declaration, missing repository identity, tampered record, or fork pull request runs the job. A stored record whose repository field is missing or does not match the current repository is rejected and the job runs.

## Example caller

See [examples/cargo-self-hosted.yml](../examples/cargo-self-hosted.yml).
