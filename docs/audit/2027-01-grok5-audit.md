# ci-workflows audit and agentic CI design (January 2027)

Audited commit: `3d1a9aec8141926b7481a04f4b1978fcc4b05562` (`main`, `v0`, and `v0.4.5` all point here).
Scope: read-only audit. No workflow was dispatched or rerun, and no issue or tag was changed. Line numbers refer to that commit.

## 1. Executive summary

ci-workflows has the right instincts for agentic CI: a single required gate, counted work, report-before-enforce rollout, planted failures, and a machine-readable summary. The weakness is that its unit of trust is still **the exit code of a GitHub job**. Everything built on top of that (selection, reuse, zero-work counting, summaries) is a side channel stitched through YAML conditions, artifact names, and shell wrappers. Most of the defects below sit in those seams.

The five findings that matter most:

1. **Turning on safety features can hide failures.** Enabling `zero-work-guard` or `test-select: enforce` moves the caller's command from GitHub's `bash -eo pipefail` into a bare `bash -lc`. A failing command inside a pipeline or before a later command then exits 0, and the gate accepts a report that contains failed tests. (F1)
2. **Result reuse can skip tests it should run.** Keys cover only hand-listed files, so new files are invisible. Records written by any pull request are trusted on the default branch, their integrity hash is unkeyed, and the standalone action defaults to `enforce` and treats `off` as `enforce`. (F2)
3. **Test selection misses real dependencies and cannot measure its own escapes.** Five ordinary dependency shapes were reproduced locally as silent misses. Escape evidence is scored per run and never aggregated. (F3)
4. **About half of caller runner time is overhead.** On the two measured callers, 46% and 49% of runner occupancy went to something other than lint, test, or build. For one caller, environment setup, most likely cache sizing, cost a median 23 s on each of the first two jobs. (F4, F5)
5. **This repository shows 86 checks per run and requires one.** Six copies of `fast-gate` and per-plant jobs produce 60 of them, and the same tree is verified three times per merge. (F6)

The proposed direction is a **proof-carrying CI system**. A repository declares *obligations* (what must be known to be true before merge). A deterministic planner turns obligations into tasks, workers produce signed *evidence* for each task, and one small verifier decides the merge. Agents may propose plans, orderings, diagnoses, and repairs, but they cannot discharge an obligation. The visible surface is one required check, backed by a queryable evidence bundle.

The first three v0.5 pull requests are: (1) cut this repository's visible checks with a coverage manifest that proves nothing was dropped, (2) preserve exit status and reject reports that contain failures, and (3) close the remaining fail-open edges in modes, `perf-gate`, and the default gate.

### Evidence conventions

- **Measured**: computed for this audit from existing GitHub runs or logs. Format is `median (min–max), n=…`. Step timings have 1 s resolution.
- **Local**: microbenchmark or probe on the audit VM (4 vCPU, ext4, Node 24, warm page cache). Absolute values will differ on caller hardware; ratios are the useful part.
- **Reported**: supplied by the maintainer or an issue and not independently reproduced.
- **Estimate**: a projection, with its basis stated.
- "Reproduced" means a local probe against the audited code showed the behavior.

Samples used:

| Sample | What it is | Runs |
| --- | --- | --- |
| Repo CI | This repository's `ci.yml` on GitHub-hosted runners | 12 successful runs (4 `pull_request`, 4 `merge_group`, 4 `push`) |
| Caller A | Custom workflow that calls the shared actions at `@v0` (v0.4.5), selection and reuse in report mode | 18 successful PR runs for wall time; 13 of them with step detail |
| Caller B | `fast-gate.yml` caller, observed on v0.4.3, selection and reuse in report mode | 5 successful runs (4 PR, 1 push) with step detail |

GitHub code search found 12 external repositories in the organization whose default-branch workflows reference this repository. Only one of them calls `fast-gate.yml`. The other eleven use individual actions or other workflows. That adoption split shapes the design in section 5.

## 2. Findings ranked by impact

Severity: **Critical** (a failing change can merge through a supported configuration), **High** (fail-open in a narrower case, or a large recurring cost), **Medium**, **Low**.

### F1. Critical: safety wrappers drop errexit and pipefail, and the gate ignores recorded failures

- The default test step runs under `shell: bash` (`.github/workflows/fast-gate.yml:566-573`), which GitHub invokes as `bash --noprofile --norc -eo pipefail`.
- With `zero-work-guard` on, the command goes through `tools/capture-test-output.sh:13` and `tools/capture-test-output.sh:19`. With `test-select: enforce`, it goes through `tools/run-selected-tests.sh:152` and `tools/run-selected-tests.sh:157`. Both use `bash -lc`. The wrapper's own `set -euo pipefail` does not reach the child shell.
- Reproduced: `false | cat` and `false; echo ok` exit 1 under GitHub's shell flags and 0 under both wrappers. Issue #30 covers only pipefail. Missing errexit is broader, because any multi-command script hides every failure except the last.
- The guard then accepts the result. `work-count` records `failed` (`lib/counts.js:185`), but `lib/zero-work.js:295-317` never reads it and `lib/zero-work.js:175-187` drops it. Reproduced: a successful job whose JUnit reports 3 failures out of 5 passes the gate in `enforce` mode.
- `result-reuse` records on job success (`.github/workflows/fast-gate.yml:623-624`) without inspecting the report (`lib/result-reuse.js:116-130`), so a masked failure can be stored and replayed.
- The same `bash -lc` pattern appears in `actions/perf-gate/src/index.js:57` and `lib/plants.js:396`. A login shell also sources profile files and can reset `PATH`.
- `tools/capture-test-output.ps1:22-26` keeps only the last native exit code and buffers all output until the command ends. This was read, not run.

Caller A avoids this by setting `shell: bash` and writing its own tests-ran assertion.

### F2. Critical: result reuse trusts incomplete keys and forgeable records

- **Incomplete inputs.** Only exact file paths are hashed (`lib/reuse.js:51-71`). A new file never enters the key (#16). Completeness is checked only for Cargo manifests and config (`lib/result-reuse.js:202-237`).
- **Caller workflow not hashed.** `fast-gate` passes no `workflow-path` (`.github/workflows/fast-gate.yml:542-553`), so the default `.github/workflows/fast-gate.yml` applies (`actions/result-reuse/src/index.js:120`). Callers rarely have that file, and the hash becomes empty (`lib/reuse.js:87`).
- **Coarse environment.** `runner_image` falls back to `RUNNER_OS` on self-hosted runners (`lib/reuse.js:92`). Toolchain probes omit `uv` and system libraries and silently skip failures (`lib/reuse.js:220-239`).
- **No trust tier.** Records store `event` and `ref` (`actions/result-reuse/src/index.js:224-225`) but lookup ignores them (`lib/reuse.js:150-172`). A same-repository pull request can write a record that the default branch later reuses. Records never expire.
- **Unkeyed integrity.** `recordHash` is a plain SHA-256 (`lib/reuse.js:124-128`). Reproduced: editing a record and recomputing the hash is accepted as a hit. The store is a shared per-runner directory (`.github/workflows/fast-gate.yml:550`) writable by every repository on that runner. Artifact hashes are optional on restore (`lib/result-reuse.js:148`, `lib/result-reuse.js:157`), and writes are not atomic (`lib/reuse.js:141`).
- **Unsafe defaults.** The standalone action defaults to `enforce` (`actions/result-reuse/action.yml:15`, `actions/result-reuse/src/index.js:110`), and `off` behaves as `enforce` (`actions/result-reuse/src/index.js:145-146`, `actions/result-reuse/src/index.js:161`). Reproduced: `reuse-mode: off` returned `skip=true`. `test-select` has the same default and the same `off` handling (`actions/test-select/action.yml:47`, `actions/test-select/src/index.js:102`, `actions/test-select/src/index.js:111`).
- **Key recomputed after the run.** Record mode hashes the tree again (`actions/result-reuse/src/index.js:196`) and never compares it with the lookup key. Inputs mutated by the tests are recorded under a key that was never tested.
- **Wrong fallback identity.** Without `ci-workflows-sha`, the key uses the caller's `GITHUB_SHA` (`actions/result-reuse/src/index.js:204`). This is safe but defeats reuse across commits, and Caller A works around it with `git ls-remote`.
- **Silent dead end for Cargo.** `fast-gate` always requests JUnit restore (`.github/workflows/fast-gate.yml:552`), and restore refuses when none was stored (`lib/result-reuse.js:143-147`). A plain `cargo test` caller can never hit in `enforce`, while report mode, which skips that check, still predicts `would-reuse`.

Both observed callers run reuse in report mode, which limits current exposure.

### F3. Critical: selection misses dependencies and has no escape-rate measurement

Each case below was reproduced with a fixture of three tests or crates and returned `subset` with `fail_closed: false`.

| Dependency shape | Cause |
| --- | --- |
| Test imports source through `tests/helpers.py` | Non-test files under test roots are excluded from the graph (`lib/test-select.js:213-224`) |
| Test imports another test file | Tests are not in the alias index (`lib/test-select.js:375-378`), and a changed test selects only itself (`lib/test-select.js:632-635`) |
| Chain passes through a module outside `source_roots` | Files outside the roots are not scanned (`lib/test-select.js:215-217`) |
| Test runs the module with `subprocess` | Only import statements create edges (`lib/pytest_imports.py:48-87`) |
| Cargo crate uses `include_str!` on another crate's file | Ownership is by directory (`lib/cargo-select.js:236-257`) and edges come only from member dependencies (`lib/cargo-select.js:127`) |

Other gaps:

- Any `importlib` import, including `importlib.metadata`, disables selection for the whole repository (`lib/pytest_imports.py:54-55`, `lib/pytest_imports.py:70-71`). `runpy`, `exec`, and entry-point loading are not detected at all. The scanner is too strict and too loose at once.
- `**/*.md` and `docs/**` are treated as inert (`lib/test-select.js:18`, `.github/workflows/fast-gate.yml:33`). Doctests in Markdown and fixtures under `docs/` are skipped. `.gitignore` is also classed as documentation.
- The persisted map lives at one path per runner, shared by all repositories (`.github/workflows/fast-gate.yml:510`, `.github/workflows/fast-gate.yml:672`), ignores a custom `map_path` (`lib/test-select.js:105`), and is written on any non-PR event (`.github/workflows/fast-gate.yml:657`, `.github/workflows/fast-gate.yml:667`). The selector rebuilds the graph on every run anyway (`lib/test-select.js:603`), so the stored map mostly adds staleness failures.
- Command rewriting is textual. Newlines are flattened (`tools/run-selected-tests.sh:33`, `tools/run-selected-tests.sh:58`); reproduced, a two-line command became one line. `-p` flags land after a pipe. For pytest, appending to `pytest tests/` keeps the whole directory (`tools/run-selected-tests.sh:171`). A second, test-only rewriter exists in `lib/cargo-select.js:536-551`.
- PowerShell ignores selection while the job still reports `subset` (`.github/workflows/fast-gate.yml:596-613`).

Escape measurement is not yet usable for promotion:

- Full-suite predictions score as "no miss" (`lib/report-mode.js:95-97`), which dilutes the rate. Passing runs carry no information about escapes either.
- Without JUnit the score is `unknown` (`lib/report-mode.js:80-82`). Caller B's inspected log shows exactly that.
- Cancelled jobs count as wrong reuse predictions (`lib/report-mode.js:143-152`).
- Scores live in per-run artifacts. The migration guide asks for "N pull requests" of clean evidence (`docs/migrate-pytest-caller.md:21`) without defining N. Statistically, zero misses in 30 failing runs still allows an escape rate near 10% at 95% confidence (rule of three).

### F4. High: fixed per-job overhead consumes about half of caller runner time

| Caller B (`fast-gate`, n=5) | Median (range) |
| --- | --- |
| Wall time | 168 s (167–542) |
| Runner occupancy | 160 s (155–324) |
| Lint, test, build steps | 75 s (74–190) |
| Everything else | 84 s (80–134); 465 of 1009 s total, 46% |
| `changes` + `ci-gate` + `ci-summary` | 32 s (28–36) |
| Checkout, including cleanup | 26 s (23–44) |
| Job setup and completion | 16 s (13–16) |
| `docs` job | 9 s (9–10) |

| Caller A (custom, n=13) | Median (range) |
| --- | --- |
| Wall time | 237 s (186–442); 228 s (178–442) over all 18 |
| Runner occupancy | 260 s (196–473) |
| Test, lint, build, and install steps | 113 s (80–347) |
| Everything else | 144 s (83–161); 1815 of 3720 s total, 49% |
| `runner-env` setup and post | 53 s (7–69) |
| `changes` + `ci-gate` + `ci-summary` | 24 s (21–43) |
| Artifact upload / download | 12 s (7–15) / 5 s (3–7) |
| `result-reuse` | 10 s (8–13) |

Limiters: on Caller B, four of five runs executed all seven jobs on one runner, so jobs queued behind each other (longest queue per run 118 s, range 116–440). On Caller A the critical path is two Rust jobs followed by a Python job; the Python test step alone is 100 s (77–264).

Structural causes in `fast-gate`:

- Every one of the eight jobs checks out this repository again (for example `.github/workflows/fast-gate.yml:198-203`).
- `docs` is a full job whose default work is checking that `README.md` exists (`.github/workflows/fast-gate.yml:318-367`), followed by a placeholder JUnit file that always reports success (`actions/docs-default/src/index.js:11-17`).
- `ci-summary` waits for `ci-gate` (`.github/workflows/fast-gate.yml:985`) and repeats its checkout and downloads.
- `runner-env` runs before the reuse lookup (`.github/workflows/fast-gate.yml:469`, `.github/workflows/fast-gate.yml:539`), so even a hit pays for setup.

### F5. High: cache maintenance is on the critical path and does not bound the cache

- `du -sb` walks the whole cache (`actions/runner-env/local-cache.sh:11`) during setup (`actions/runner-env/setup.sh:600`) and again at release (`actions/runner-env/release-cache.sh:36`). `fast-gate` releases twice, explicitly (`.github/workflows/fast-gate.yml:704-707`) and in the post step (`actions/runner-env/action.yml:96-97`), for three walks per job. Over budget, one call walks up to four times (`actions/runner-env/local-cache.sh:537`, `actions/runner-env/local-cache.sh:563`, `actions/runner-env/local-cache.sh:569`, `actions/runner-env/local-cache.sh:574`).
- Measured on Caller A: setup on the two jobs that start each run took 23 s (1–32), n=26. The job that follows took 1 s (1–2), n=13, and post took 1 s (1–2), n=39. In one inspected log, 24.8 s passed between the last setup line and the `local-cache` line on a 7.6 GiB cache, and the same cache was sized in about 1.4 s at release. Caller B showed one 26.9 s gap on a 17.4 GiB cache. Attributing the gap to `du` is an inference from log position, since the step has no internal timing.
- Every job claims a Cargo slot, whatever toolchains it asked for (`actions/runner-env/setup.sh:197`). Reproduced with `rust: false`. The same path remaps `RUSTUP_HOME` to the cache (`actions/runner-env/setup.sh:237`, `actions/runner-env/setup.sh:353-357`), which can break a working `rustc` on `PATH`.
- The claim happens before maintenance, so setup can never trim slot 0 (`actions/runner-env/local-cache.sh:560`, `actions/runner-env/local-cache.sh:570`).
- Only `uv-cache`, `pip`, and `cargo/registry/src` are trimmed by file (`actions/runner-env/local-cache.sh:565-567`). Virtualenvs, npm, pnpm, NuGet, toolchains, reuse records, and caller-created directories are never evicted. If those exceed the budget, every maintenance pass wipes the Cargo target and still ends over budget.
- Deleting individual files inside `cargo/registry/src` or a uv cache can leave half-populated package directories.
- Trim still starts one `rm` per file (`actions/runner-env/local-cache.sh:511`). Local: deleting 10,000 files took 8.7 s (8.6–8.8), n=3, against 0.16 s with batched `xargs rm`.
- Slots are assigned lowest-first with no affinity (`actions/runner-env/local-cache.sh:401`). A fifth concurrent job gets a cold overflow directory that is deleted at release (`actions/runner-env/local-cache.sh:417`, `actions/runner-env/local-cache.sh:451`).
- The virtualenv key reads only root lockfiles and includes `Cargo.lock` (`actions/runner-env/setup.sh:200-226`). `sha256sum` output includes the absolute path, so identical lockfiles in different workspaces get different keys. Caller A maintains its own key and eviction.
- `nightly`, `perf-gate`, and `paid-gpu` do not pass `cache-max-gb` (`.github/workflows/nightly.yml:100-109`, `.github/workflows/perf-gate.yml:100-108`, `.github/workflows/paid-gpu.yml:103-111`), so they enforce the 30 GiB default on a cache another workflow sized differently.

### F6. High: 86 visible checks, one required, and triple verification

- 15 of 18 inspected runs had 86 jobs (77 executed and 9 skipped in a typical run) and one had 85; the two smaller counts predate the current layout. The breakdown is 48 from six `fast-gate` calls (`.github/workflows/ci.yml:320`, `.github/workflows/ci.yml:349`, `.github/workflows/ci.yml:375`, `.github/workflows/ci.yml:402`, `.github/workflows/ci.yml:797`, `.github/workflows/ci.yml:810`), 12 from planted failures, and 26 top-level jobs. The branch ruleset requires only `ci-gate`.
- Measured, n=12: wall 118 s (85–161), runner time 1288 s (1098–1458). Longest queue per run was 21 s (18–22). The planted-failure aggregate finished last in 5 of 12 runs.
- Cost centers: planted failures 446 s (326–581), because each plant reruns the full suite (`tools/repo-gate.js:67-83`); six `fast-gate` calls 317 s (305–342); checkout 162 s (148–170).
- `npm test` runs twice (`.github/workflows/ci.yml:61`, `.github/workflows/ci.yml:236`) and subsets run again on Linux (`.github/workflows/ci.yml:593`, `.github/workflows/ci.yml:639`, `.github/workflows/ci.yml:908`, `.github/workflows/ci.yml:918`, `.github/workflows/ci.yml:930`). The six jobs that repeat them total 152 s (99–193), including some unique steps. Twelve small assertion jobs total 101 s (91–115).
- `pull_request`, `merge_group`, and `push` (`.github/workflows/ci.yml:3-7`) each run everything, about 3,900 runner-seconds per merged change (estimate: 3 × the measured median).
- No live self-test enables `test-select`, `result-reuse`, or `zero-work-guard: enforce` through `fast-gate`, which is where F1 and F8 live.
- A pull request that changes only documentation is classified docs-only, and `test/assert-mixed-self-test.js:10-33` then fails because the heavy jobs were skipped. This audit, opened alone, would hit that. The `force-full-ci` label is the workaround.

### F7. High: trust boundaries on shared self-hosted runners

- Private repositories default to `self-hosted` (`.github/workflows/fast-gate.yml:451`) with no refusal of fork pull requests (#3). `README.md:130` only warns.
- Fork detection fails open. A missing or unparsable event, or a deleted head repository, is treated as trusted (`actions/runner-env/src/index.js:85-104`); reproduced for a null head repository. `pull_request_target` and `workflow_run` are never examined. `result-reuse` relies on an environment variable the caller must set (`lib/result-reuse.js:19-30`).
- Fork scratch space sits inside the trusted cache under the same OS user (`actions/runner-env/setup.sh:192`). It prevents accidents only.
- All repositories and branches on a runner share one writable cache (`actions/runner-env/setup.sh:180`), including tool binaries placed on `PATH`.
- Policy files come from the pull request itself: `.ci/reuse.json`, `.ci/test-select.json`, and `.ci/zero-work-allow.json` (`.github/workflows/fast-gate.yml:980`). An agent optimizing for a green check can edit the rules that judge it.
- `static-check` reads approvers from the pull request's checkout (`actions/static-check/src/approval.js:57-76`, `actions/static-check/src/approval.js:109`) and prefers a root `CODEOWNERS` over `.github/CODEOWNERS`, the reverse of GitHub. Adding a root file can nominate a new approver.
- Toolchain installers run unverified (`actions/runner-env/setup.sh:445-446`, `actions/runner-env/setup.sh:461`, `actions/runner-env/setup.sh:484`, `actions/runner-env/setup.sh:506-507`), as do this repository's own linters (`.github/workflows/ci.yml:36-39`). `static-check` already verifies checksums (`actions/static-check/src/tools.js:124-128`).

### F8. High: validation and execution disagree about inputs

- Validators trim whitespace (`lib/action.js:20`, `lib/validate.js:283-289`), while step conditions compare the raw value (`.github/workflows/fast-gate.yml:567`, `.github/workflows/fast-gate.yml:575`, `.github/workflows/fast-gate.yml:585`). From reading the code, `test-select: " enforce"` passes validation and matches none of the three bash test steps. The job succeeds with no tests run unless the zero-work guard is enforcing. `shell` is also trimmed only during validation (`lib/validate.js:70`).
- Errors are classified by matching message text (`actions/result-reuse/src/index.js:309`, `actions/test-select/src/index.js:142`).
- `perf-gate` accepts non-numeric JSON values (`actions/perf-gate/src/index.js:31`). `NaN` fails no comparison (`actions/perf-gate/src/index.js:175-181`). Reproduced: `{"median_ms":"n/a"}` passed a 1 ms limit. An empty string parses as 0.
- The default gate ignores jobs it does not know (`actions/ci-gate/src/index.js:21-22`, `actions/ci-gate/src/index.js:205-296`). Reproduced: a failed custom job in `needs` still passes. `fast-gate` itself is unaffected, but custom callers are the majority. The strict mode rejects every skip (`actions/ci-gate/src/index.js:185`), so Caller A hand-wrote a gate that allows conditional skips.

### F9. Medium: claim ownership and locking

- Release ignores ownership (`actions/runner-env/local-cache.sh:438-455`, `actions/runner-env/local-cache.ps1:609`; #29). Because `fast-gate` releases twice, the second release can delete a claim taken by another job in between. Reproduced.
- The holder PID is killed without an identity check (`actions/runner-env/local-cache.sh:423-436`, `actions/runner-env/local-cache.ps1:596`; #28). Reproduced against an unrelated process. This applies only when no `Runner.Worker` ancestor is found.
- On lock timeout or cancellation, the exit trap releases without the lock (`actions/runner-env/release-cache.sh:14-18`, `actions/runner-env/release-cache.sh:31-32`; `actions/runner-env/release-cache.ps1:38-42`).
- A missing `flock` silently disables locking (`actions/runner-env/local-cache.sh:40-41`). The default wait of 7200 s (`actions/runner-env/local-cache.sh:18`) exceeds the 30-minute job timeout.
- `exec 8>&- 2>/dev/null` (`actions/runner-env/local-cache.sh:131-132`) permanently silences stderr for the rest of the shell. Reproduced.
- Liveness treats an unknown start time as a match and has no age limit for PID-owned claims (`actions/runner-env/local-cache.sh:295-299`). An orphaned holder keeps its slot indefinitely. Start time has no boot identifier.
- Matrix legs share `GITHUB_JOB`, so they collide on overflow and scratch names (`actions/runner-env/local-cache.sh:417`, `actions/runner-env/setup.sh:192`).
- `spawnSync` (`actions/runner-env/src/index.js:131`) does not forward cancellation to the child, so cleanup depends on which processes the runner signals.

### F10. Medium: work counting is brittle

- The documented caller count file (`README.md:103`) is unreachable under `fast-gate`, because captured output always exists and wins (`lib/counts.js:205-222`). Reproduced.
- The pytest pattern (`lib/runner-output.js:67`) misses quiet output (`5 passed in 0.12s`) and any run of 60 s or longer, where pytest appends `(0:01:15)`. It reads only the first summary and double counts `errors` (`lib/runner-output.js:80`). All reproduced.
- Counts are keyed by file name and the last duplicate wins (`lib/counts.js:300-305`), which breaks matrices (#17).
- JUnit is parsed with regular expressions and trusts header attributes (`lib/junit.js:97-130`).

### F11. Medium: the fixed job graph does not fit real callers

- `build` produces no artifact and `test-after-build` receives none (`.github/workflows/fast-gate.yml:720-806`, `.github/workflows/fast-gate.yml:808-811`). `test-after-build` also lacks selection and reuse. Caller A needs exactly this shape: build, hand off, then test.
- `static-check` compiler checks for Rust and C# run only in the `build` job (`actions/static-check/src/run.js:96-101`, `.github/workflows/fast-gate.yml:783-789`). With an empty `build-command` they never run, and their report is never uploaded.
- Five near-duplicate test steps (`.github/workflows/fast-gate.yml:566-613`) encode a feature matrix in `if` expressions.

### F12. Medium: summaries lose the information agents need

- `test-after-build` uploads `junit-test` (`.github/workflows/fast-gate.yml:920`) but lookup uses the job name (`actions/ci-summary/src/index.js:69-71`). Reproduced: the failing test ID is lost.
- Named downloads run even when the test job was skipped (`.github/workflows/fast-gate.yml:1036-1047`). A docs-only change with selection or reuse enabled is expected to fail `ci-summary` after the gate has passed. This is inferred from the code.
- Cancelled jobs, which is how GitHub commonly reports timeouts, produce no failure entry (`actions/ci-summary/src/index.js:195`).
- `log-dir` is never populated by `fast-gate` (`actions/ci-summary/src/index.js:390`), so non-test failures have an empty excerpt. Nightly omits the token (`.github/workflows/nightly.yml:193-198`).
- Report-only findings are listed as failed jobs (`actions/ci-summary/src/index.js:232-240`).
- Redaction misses `ghs_` and `gho_` tokens (`lib/redact.js:3-4`).
- There is no file location for test failures, no reproduction command, no history, and no flake signal. The bundled validator rejects unknown minor versions (`actions/ci-summary/src/index.js:360-366`).

### F13. Medium: smaller correctness and operations issues

- **Planted failures.** The serial job passes an empty `needs` to its summary (`.github/workflows/planted-failures.yml:78`), so the summary of a failed run has conclusion `success`. Signals match by substring (`lib/plants.js:340`). None of the eight plants in `plants/catalog.json` targets selection, reuse, wrappers, or caching.
- **paid-gpu.** The confirmation is checked after the paid runner starts (`.github/workflows/paid-gpu.yml:57-72`). PowerShell `-ne` is case-insensitive (`.github/workflows/paid-gpu.yml:79`). `actions/paid-guard` is not used by the workflow.
- **Fleet board.** Clearing depends on one event (`lib/fleet-board-sync.js:864-895`), and GitHub keeps a single pending run per group even with cancellation off (`.github/workflows/fleet-board-sync.yml:46-48`). The first option in #38 is already in place and does not help. API calls have no retry or timeout (`lib/fleet-board-sync.js:576-603`).
- **Release.** `tools/move-v0.js:159-167` only advises, trusts a possibly stale local tag (`tools/move-v0.js:112`), and accepts an override (`tools/move-v0.js:164`). The rollout steps try a caller after `v0` has moved (`README.md:121-123`). Forward-only movement leaves no fast rollback. `CHANGELOG.md:3` still says Unreleased and `package.json:3` says 0.4.4.
- **shadow-reuse** reads a directory nothing writes (`actions/shadow-reuse/src/index.js:34`) and runs one `git diff` per input (`lib/reuse.js:208-213`; local 1.7 s for 672 files, n=3). `README.md:177` says real reuse is not enabled.
- **Concurrency.** On the default branch a third queued run displaces the pending one (`.github/workflows/fast-gate.yml:172-174`). `if: always()` keeps gate and summary running after cancellation (`.github/workflows/fast-gate.yml:948`).
- **Timeouts.** `changes` may run 360 minutes (`.github/workflows/fast-gate.yml:184`); gate and summary set none.
- **Nightly** has no zero-work guard and does not persist the map on hosted runners (`.github/workflows/nightly.yml:143-160`).
- **.NET** falls back to SDK 8.0 and ignores `global.json` (`actions/runner-env/setup.sh:26`; #19).
- **Idempotency.** Re-running a single job depends on artifacts from the earlier attempt, and fixed artifact names assume platform support for reruns. Release is not idempotent (F9).

## 3. Architecture

### 3.1 How the pieces fit

`fast-gate.yml` is the hub. `changes` validates inputs and classifies paths. `docs`, `lint`, `test`, and `build` fan out. `ci-gate` reduces `needs` to one verdict, and `ci-summary` joins artifacts into JSON. Each job loads actions from a checkout of this repository at `job.workflow_sha`, which correctly keeps one run on one version. Cross-job state travels three ways: job outputs, artifacts found by name, and files in the per-runner cache.

### 3.2 Workflows

| Workflow | Role | Coupling and weak seams |
| --- | --- | --- |
| `fast-gate.yml` | PR gate with eight jobs and 29 inputs | Job names are a contract with `ci-gate` and `ci-summary`. Feature flags multiply steps. See F4, F8, F11. |
| `nightly.yml` | Full suite, refreshes the selection map | Shares map path and cache with `fast-gate` but not its budget or guard. |
| `perf-gate.yml` | Normalized performance check | Reference runs after all samples (`actions/perf-gate/src/index.js:160-164`), so drift is not cancelled. No contention awareness. |
| `paid-gpu.yml` | Confirmed paid run | Guard runs on the paid resource. |
| `planted-failures.yml` | Mutation test of a repository's gate | Good concept. Coupled to output substrings and to a full-suite gate command. |
| `planted-failures-nightly.yml`, `ci.yml` | This repository's own CI | Job list duplicated in `needs` and `INPUT_REQUIRED-JOBS` (`.github/workflows/ci.yml:932-977`). |
| `fleet-board-sync.yml` | Mirrors labels onto an organization board | Unrelated to verification, yet shares the release tag. It is the only workflow here that takes a write-capable secret. |

### 3.3 Actions and components

| Component | Role | Coupling and weak seams |
| --- | --- | --- |
| `runner-env` | Per-runner toolchains and cache directories | Node wrapper over 1,270 lines of bash and 1,400 of PowerShell that must stay twins. Exports about 25 environment variables. |
| `local-cache`, claims, slots, release | Locking, four Cargo slots, trimming | Liveness inferred from `/proc`. Two release paths. F5, F9. |
| `validate-inputs`, `lib/validate.js` | Rejects bad inputs | Validates a normalized copy that later steps do not use. |
| `path-filters`, `path-decide` | Docs-only decision | Sound fail-closed default. Depends on a third-party filter and loses labels in `merge_group` (`actions/path-decide/src/index.js:17`). |
| `docs-default`, `job-summary` | README check, step summary | Each costs a job or a step for trivial work. |
| `test-select` | Import and crate graph selection | Three phases, a persisted map, and a shell rewriter. F3. |
| `result-reuse`, `shadow-reuse` | Content-keyed skipping | Two implementations of one idea. F2. |
| `work-count`, `lib/zero-work.js` | Proves tests ran | Separate artifact per job, joined by file name. F10. |
| `ci-gate` | Final verdict | Hard-coded job model. |
| `ci-summary` | JSON report, schema 1.3.0 | Reconstructs facts after the event by naming convention. F12. |
| `static-check` | Pinned analyzers with a baseline ratchet | Strongest supply-chain hygiene here. Approval trust is misplaced (F7). |
| `perf-gate`, `paid-guard` | Timing and spend guards | See F8, F13. |
| `fleet-board-sync` | GraphQL board sync | Edge-triggered clearing. |
| Release tooling | `tools/move-v0.js`, `docs/cross-version.md` | The N-1 read contract is valuable and should be kept. |

### 3.4 Cleverness debt

- Inferring job liveness by scanning `/proc` for `Runner.Worker` and keeping background holder loops (`actions/runner-env/local-cache.sh:153-281`).
- Hand-written shell tokenizers in two languages to splice arguments into arbitrary commands.
- A stored, hashed selection map that is rebuilt on every use.
- `test-after-build` as a second copy of `test` to emulate a conditional edge.
- Scraping human console output for counts that the test runner can emit as data.
- A placeholder JUnit file so that a job with no tests has an artifact.
- Environment variables as hidden inputs (`CI_WRITE_PLACEHOLDER_JUNIT`) and error classes encoded in message text.
- Per-file eviction of caches whose owners (Cargo, uv) assume whole entries.

## 4. Verification of reported performance claims

| Claim | Verdict | Evidence |
| --- | --- | --- |
| v0.4.3 PR median 202 s (163–346), n=5 | Reported, not reproduced | The nearest sample found, Caller B on v0.4.3, measured 168 s (167–542), n=5. Caller A on v0.4.5 measured 228 s (178–442), n=18. |
| `du -sb` costs 2–29 s per job | Corroborated, with a bimodal shape | 23 s (1–32), n=26 on first jobs; about 1 s afterwards (F5). The 20 GiB, 23–29 s cold figure in #39 is reported. Local warm `du` over 100,000 files took 0.13 s (0.12–0.14), n=3, so file count and cold metadata dominate. |
| Per-file `git hash-object`, about 11 s | Corroborated | Caller A: 10 s (8–13), n=13; lookup 6 s (4–9), record 4 s (4–5). Caller B: 2 s (1–2), n=5. |
| Artifact handoff is serial | Confirmed, modest cost | Four sequential uploads (`.github/workflows/fast-gate.yml:676-703`) and up to five downloads. Caller A spends about 17 s per run, partly on duplicate uploads of its own. Caller B spends 7 s, with payloads near 400 bytes. |
| `rust: "false"` claims a Cargo slot | Confirmed | `actions/runner-env/setup.sh:197`, reproduced. |
| 83–86 checks per PR | Confirmed | 86 on current `main` (F6). |
| One 127 s cold overflow rebuild, 13 GiB stale | Reported | The mechanism exists (F5). Not observed in the sampled runs. |

Local hashing benchmark, 672 files of about 3.6 KB, n=5:

| Method | Median (range) |
| --- | --- |
| Current `computeKey` | 1197 ms (1143–1226) |
| `git hash-object --stdin-paths` | 12 ms (12–18) |
| In-process blob hashing | 6 ms (5–7) |
| `git rev-parse HEAD^{tree}` | 2 ms (2–3) |

Both alternatives produced identical blob IDs. In-process hashing skips Git clean filters, so `--stdin-paths` or tree objects are the safer replacement. Other local costs: selection map for 700 Python files, 777 ms (764–849), n=3; Ed25519 sign plus verify, about 0.15 ms per pair (100 pairs in 15 ms, n=5).

## 5. Target architecture

### 5.1 What agentic CI should mean

Assume that most changes are written, pushed, and repaired by software agents. An agent opens more revisions than a person, retries freely, reads whatever the system emits, and optimizes for the signal it is given. CI built for that user has five properties:

1. **The verdict is a proof.** A merge is allowed because a verifier checked evidence for every obligation. A green exit code alone proves nothing.
2. **Proposer and judge are separate.** Agents propose what to run, in what order, and how to fix it. A small deterministic kernel decides what counts. No model output can discharge an obligation.
3. **The interface is an API.** Agents ask for a plan, its cost, and its result before and after pushing, and receive typed answers.
4. **Work is never repeated without a reason.** Evidence is addressed by content and outlives the run, the commit, and the branch that produced it.
5. **The system audits itself.** Every optimization that skips work carries a measured error bound and turns itself off when the bound is exceeded.

Single-job mode and extra runners both treat the GitHub job as the unit of work. This design replaces that unit with the obligation and treats jobs as interchangeable carriers.

### 5.2 Verdict on the candidate ideas

| Candidate | Verdict | Reasoning |
| --- | --- | --- |
| Evidence-based merge | **Adopt as the core** | It removes the root cause behind F1, F8, F10, and F11. The proof must come from a verifier that is independent of the executor, and "why skipping is safe" must be a checkable statement. |
| Content-addressed reuse | **Adopt within a repository and across runners; defer across repositories** | Whole-job hits are rare on real code changes. Per-task and per-test-shard keys pay off far more, especially for reruns, rebases, and merge queues. Cross-repository test reuse has little hit potential and widens the poisoning radius. Share only immutable build outputs and toolchains across repositories. |
| Affected-test selection with escape rates | **Adopt, in a stricter form** | Use selection first to *order* tests. Allow skipping only per test shard, backed by recorded dependencies and a continuously measured bound. Natural failures are too rare to estimate escape rates, so add seeded faults. |
| Structured failure reports | **Adopt early** | Cheapest high-value change. Extend `ci-summary.json` with location, reproduction command, classification, and history. Keep logs as a fallback. |
| Few visible checks | **Adopt** | One required check. Detail belongs in the evidence bundle. Coverage is preserved by a manifest the verifier enforces. |
| Signed or attested results | **Adopt where a trust boundary exists** | Signing is nearly free (0.15 ms locally). A signature from a key the workload can read proves nothing, so the key must sit outside the job. Signing earns its cost for shared stores, cross-runner reuse, and agent-produced local evidence. |
| Self-tuning scheduling | **Adopt narrowly** | With two or three runners, a learned scheduler has little to learn and is hard to debug. Use admission control, affinity, and fair ordering with measured costs. Tune a few parameters offline. |
| Zero-waste reruns | **Adopt** | Falls out of per-shard evidence. Failures are never cached as passes, and a pass after a failure on the same key is recorded as flaky. |

### 5.3 Further ideas

1. **Pre-push planning API.** `ci plan` returns the obligations a diff triggers, what is already proven, the predicted cost, and the cheapest likely failure. Agents can run that subset locally and stop paying for doomed pushes.
2. **Evidence-carrying patches.** An agent attaches signed evidence from its own sandbox. Policy decides per obligation whether that evidence is sufficient, spot-checked, or ignored. Trusted-runner spot checks bound the risk.
3. **Counterexample-first execution.** Run the shards most likely to fail first and publish the first failure to the agent within seconds, while the remaining shards are cancelled or deprioritized by policy.
4. **Seeded-fault calibration.** Nightly, inject mutations or replay historical breaking commits to measure selector recall with useful sample sizes. This extends the existing planted-failure idea to selection and reuse.
5. **Differential diagnosis.** On failure, rerun only the failing shard on the merge base when that evidence is missing. The report then says "new", "pre-existing", or "flaky".
6. **Policy locked to the base revision.** Obligations, input sets, and exemptions are read from the target branch. Loosening them is a separate obligation that needs human approval.
7. **Speculative verification in idle time.** When the pool is idle, verify likely merges of open pull requests and refresh dependency traces. Idle capacity becomes lower merge latency with no new runners.
8. **Flake ledger keyed by content.** Two outcomes for one key is direct proof of nondeterminism. Quarantine requires an owner and an expiry and never covers a new failure silently.
9. **Bisect as a service.** Given a failing shard and a known good key, the engine bisects using cached evidence and returns the culprit commit.
10. **Shared engine for local and CI runs.** The same executor runs on an agent's machine, so "passes locally" and "passes in CI" differ only in trust level.

### 5.4 Components

```text
 agent ──> ci plan / ci run / ci why / ci bisect
                    │
   policy (base rev) ──> Planner ──> Plan ──> Scheduler ──> Executors (existing runners)
                           │                     │               │
                           └──────────> Evidence store <── Signer ┘
                                            │
                         Verifier ──> one required check + bundle
                            │
                     Auditor (samples skips, tracks bounds, trips breakers)
```

- **Policy.** A versioned file in each repository listing obligations. Read from the base revision.
- **Planner.** Pure function from tree, policy, and available evidence to a task graph. Its output digest is reproducible.
- **Executor.** One implementation in a single language for Linux and Windows. Runs a task under a fixed strict shell or argv, collects structured results, and enforces timeouts and cleanup by process group or cgroup.
- **Evidence store.** Content-addressed, append-only, namespaced by repository and trust tier. A directory on the shared host is enough to begin. Writes use rename.
- **Signer.** A small service under a separate OS user on the runner host. It signs only results produced by an executor it launched. Evidence produced elsewhere carries a lower tier.
- **Verifier.** A few hundred lines with no network access beyond reading the store. Checks signatures, policy digest, tree digest, completeness, and freshness.
- **Scheduler.** Admission and placement over the existing pool, using a host-level lease table.
- **Auditor.** Re-executes a random sample of skipped and reused tasks, runs seeded faults, and maintains error bounds.
- **Agent interface.** CLI plus the same functions over MCP or HTTP.

### 5.5 Data contracts

```json
{
  "policy": "ci/policy@1",
  "obligations": [
    {
      "id": "unit",
      "kind": "test",
      "runner": {"adapter": "pytest", "root": "tests"},
      "inputs": {"mode": "tree", "exclude": ["docs/**/*.md"]},
      "shard_by": "file",
      "min_executed": 1,
      "reuse": {"max_age_hours": 168, "accept_tiers": ["runner"]},
      "skip": {"allowed_when": ["inputs-unchanged"], "max_escape_rate": 0.01},
      "needs": ["build-native"]
    }
  ]
}
```

Inputs default to the whole tree. Exclusions are explicit, so a new file invalidates by default.

```json
{
  "evidence": "ci/evidence@1",
  "task_key": "sha256:…",
  "obligation": "unit",
  "shard": "tests/test_api.py",
  "inputs_digest": "sha256:…",
  "env_digest": "sha256:…",
  "engine_digest": "sha256:…",
  "outcome": "pass",
  "counts": {"executed": 42, "failed": 0, "skipped": 1},
  "observed_deps": "sha256:…",
  "artifacts": {"junit": "sha256:…"},
  "cost": {"wall_ms": 8120, "cpu_ms": 30100, "contended": false},
  "producer": {"tier": "runner", "run": "…", "attempt": 1},
  "created_at": "2027-01-02T00:00:00Z",
  "signature": {"key_id": "…", "sig": "…"}
}
```

```json
{
  "proof": "ci/proof@1",
  "tree": "git-tree:…",
  "policy_digest": "sha256:…",
  "plan_digest": "sha256:…",
  "discharged": [
    {"obligation": "unit", "shard": "tests/test_api.py", "by": "reused", "evidence": "sha256:…"},
    {"obligation": "unit", "shard": "tests/test_cli.py", "by": "unaffected",
     "basis": {"deps": "sha256:…", "prior": "sha256:…", "audit_bound": 0.004}}
  ],
  "verdict": "pass"
}
```

The verifier recomputes the required shard set from policy and tree. Any shard without exactly one valid discharge fails the proof. `unaffected` is valid only while the auditor's upper bound is below the policy limit.

```json
{
  "failure": "ci/failure@1",
  "fingerprint": "sha256:…",
  "class": "regression",
  "test_id": "tests/test_api.py::test_create",
  "location": {"path": "src/api.py", "line": 88},
  "expected": "201", "actual": "500",
  "repro": {"argv": ["ci", "run", "--shard", "tests/test_api.py"], "env_digest": "sha256:…"},
  "suspect_commits": ["…"],
  "history": {"last_pass": "sha256:…", "flake_rate_30d": 0.0},
  "log_ref": "sha256:…"
}
```

Text fields taken from test output are marked untrusted, length-limited, and redacted, because agents will read them.

### 5.6 Runtime on a fixed pool

- **Leases replace claims.** A host agent or a kernel lock held by the executor owns each workspace. The operating system releases it when the process dies, which removes PID tracking.
- **Workspaces have affinity.** Build directories are keyed by repository and task family and persist across runs. The scheduler prefers the runner that holds the warm copy.
- **One budget for the host.** Evict whole entries by cost to rebuild per byte. Keep a running size ledger, reconcile it in idle time, and never size the cache on the critical path.
- **Admission control.** CPU-heavy tasks take tokens from a host-wide pool, which prevents the contention reported in #32.
- **Few carriers.** A run starts at most as many worker jobs as it has parallel capacity. Workers pull tasks from the plan. This keeps parallelism while removing per-stage jobs.
- **Ordering.** Priority goes to the default branch and merge queue, then to the newest revision of each pull request. Superseded tasks are dropped individually, and shards that already finished stay proven.

### 5.7 Trust model

| Source | Tier | Can satisfy |
| --- | --- | --- |
| Executor on protected ref, signed | `protected` | Releases and protected obligations |
| Executor on same-repository PR, signed by host signer | `runner` | PR obligations with identical keys |
| Agent sandbox, signed by agent identity | `local` | Only obligations whose policy accepts it, with spot checks |
| Fork or unknown | `untrusted` | Nothing outside its own run; never on the shared pool |

Where a separate signer user is not yet available, records written by pull requests stay in a per-PR namespace and the default branch re-executes. That keeps today's exposure from growing.

### 5.8 Migration from v0.4.5 on floating `@v0`

1. **Additive engine.** Ship the engine as new actions. `fast-gate.yml` keeps its inputs and its `ci-gate` check name.
2. **Shadow proof.** `fast-gate` emits evidence and evaluates the new verifier beside the old gate. Disagreement fails nothing at first and is logged. Once it has been zero over an agreed window, both must pass.
3. **Swap internals.** Replace wrapper scripts and duplicate steps with the executor behind the same inputs. Each swap keeps N-1 readers, following `docs/cross-version.md`.
4. **Opt-in policy.** Repositories that add a policy file get planning, shard reuse, and scheduling. Others keep current behavior with the safety fixes applied.
5. **Staged float.** Add a `v0-next` channel for canary callers, then advance `v0`. Publish the resolved engine digest in every proof so that a floating ref is still traceable. Rollback is a forward release that restores the previous engine.
6. **Retire.** `shadow-reuse`, stored selection maps, and shell rewriters become no-ops that warn, then disappear at `v1`.

Custom callers, currently the large majority, adopt the same engine one action at a time.

## 6. Roadmap for v0.5.x

One pull request at a time, in order. All gains are estimates unless marked. Safety fixes that tighten behavior ship with a changelog entry and run on `v0-next` or a pinned canary first.

| # | Pull request | Expected gain |
| --- | --- | --- |
| 1 | **Consolidate repository checks.** Add a coverage manifest listing every current assertion. Fold the twelve small jobs and six repeat jobs into `lint`, pack plants into three shards plus a control, merge compatible scenarios among the six `fast-gate` calls, and force full CI in self-tests. The gate fails if any manifest entry lacks a result. | 86 checks to about 30. Saves an estimated 250–400 of 1288 runner-seconds, assuming part of the 253 s in folded jobs and part of the 210 s in four fewer `fast-gate` calls is recovered. Docs-only PRs go green. |
| 2 | **Preserve exit status.** Run wrapped commands with GitHub's strict flags and no login shell. Fail the guard and refuse to record when `failed > 0`. Add plants. Fixes #30. | Closes F1. |
| 3 | **Close fail-open edges.** Reject non-canonical enum inputs, make `off` mean off, reject non-finite perf values, fail on unknown jobs in the default gate, and use typed errors. | Closes F8 and the default-mode part of F2. |
| 4 | **Safe reuse keys.** Tree and glob inputs, whole-tree default, caller workflow hashed, lookup key reused at record, batched hashing, reuse without JUnit for counted runs. Fixes #16. | Reuse overhead on Caller A from 10 s to about 1–2 s per run. New files can no longer cause false hits. |
| 5 | **Cheap, bounded cache.** Size in post only and at most once per interval, claim slots only for Rust, evict whole entries including old virtualenvs, batch deletions, pass the budget everywhere. Fixes #39. | Saves an estimated 20–45 s of occupancy per Caller A run, and close to the 23 s median on its critical path. |
| 6 | **Owned leases.** Owner token checked on release, one release path, kernel-held locks, unique names per matrix leg, no release without the lock. Fixes #28, #29. | Closes F9. |
| 7 | **Trust defaults.** Refuse fork and unknown-origin runs on self-hosted runners, read exemptions and approvers from the base revision, verify downloads against published checksums for the resolved version. | Closes most of F7 while keeping floating versions. |
| 8 | **Work counting from data.** Prefer runner-native reports, accept the caller file, fix pytest parsing, aggregate matrix legs. Fixes #17, then #20. | Removes false reds on quiet and long pytest runs. |
| 9 | **One evidence artifact and one verdict job.** Bundle outputs per job, run gate and summary together, move the default docs check into `changes`. | Saves an estimated 10–20 s per Caller B run and two checks. |
| 10 | **Failure reports v2.** Location, reproduction command, class, timeouts, wider redaction, populated excerpts. | Agents get an actionable record for every red run. |
| 11 | **Timing and contention ledger.** Per-test JSONL, slowest tests, contended flag, report-only regressions. Covers #31, #32. | Makes the dominant test step explainable. In one Caller B log, 44 s passed before a single test reported its result. |
| 12 | **Engine and policy spec.** Planner, executor, evidence schema, and `ci plan`, with adapters for pytest, Cargo, and arbitrary commands. | Foundation. No runtime gain claimed. |
| 13 | **Shadow proof in `fast-gate`.** Emit evidence and compare verdicts. | Measures disagreement before any cutover. |
| 14 | **Host signer and shared store.** Namespaces, tiers, expiry. Covers #18. | Reuse across runners. Hit rate must be measured; none is assumed. |
| 15 | **Shard-level reuse and zero-waste reruns.** | A rerun after one flaky shard costs that shard. For illustration only, 1 of 20 equal shards of a 100 s step is 5 s. |
| 16 | **Tree-keyed reuse across `merge_group` and `push`** in this repository. | Up to one full run per reused stage when trees match: 1288 runner-seconds at today's median, less after step 1. |
| 17 | **Dependency-traced selection.** Close F3 gaps, record observed dependencies, support declared dynamic edges (#25), order tests by failure likelihood. | Faster first failure. Skipping stays off. |
| 18 | **Auditor.** Seeded faults, sampled re-execution, escape bounds, automatic breaker. Enables skipping per repository. | Skipping with a stated bound. Savings depend on each suite. |
| 19 | **Task-graph execution on existing runners.** Worker jobs pull from the plan, with artifact handoff between tasks. Replaces #22 and covers #6. | Caller B's 84 s overhead could fall to an estimated 30–40 s. Custom callers can drop hand-written glue. |
| 20 | **Admission control and affinity scheduling.** | Fewer cold builds and less contention. Measure before claiming a number. |
| 21 | **Agent interface.** `ci why`, `ci bisect`, pre-push plans, early failure streaming. | Shorter repair loops. Track pushes per merged change. |
| 22 | **Staged releases.** Automated canary on `v0-next`, provenance in proofs, generated changelog. | Keeps `@v0` floating with a real canary. |

Steps 2 and 3 are small. If a caller is about to enable `enforce` on any feature, land them before step 1.

## 7. Issue triage (#15–#39)

Numbers in this range not listed are pull requests. #34 and #35 are already closed.

| Issue | Decision | Roadmap step or reason |
| --- | --- | --- |
| #15 .NET selection | Defer | Add as an adapter after step 18. Project-level selection is coarse and the core must be sound first. |
| #16 Reuse globs | Fold in | 4 |
| #17 Matrix counts | Fold in | 8 |
| #18 Shared reuse store | Fold in | 14, after signing exists |
| #19 `global.json` | Fold in (small) | Attach to 5 or ship alone; fail closed when unsatisfiable. |
| #20 Enforce guard in docs | Fold in | 8, only after 2 |
| #21 Audit report-only jobs | Close as superseded | 9 and 19 remove the cause. A lint rule treats the symptom. |
| #22 Single-job mode | Close | Rejected by the maintainer. Step 19 addresses the measured cost. |
| #25 Dynamic imports | Fold in | 17 |
| #28 Holder PID reuse | Fold in | 6 |
| #29 Release ownership | Fold in | 6 |
| #30 pipefail | Fold in, expanded | 2 |
| #31 Test budget | Fold in | 11 |
| #32 Regression flag | Fold in | 11 |
| #33 Equivalence guidance | Defer | Useful guidance. The subset-coverage helper fits the auditor in 18. |
| #38 Stale board fields | Fold in (small, separate) | Reconcile from current labels plus a record of which values sync owns. |
| #39 Overhead | Fold in | 4 and 5 |

Root causes:

- **Job-shaped execution:** #17, #21, #22, and older #6.
- **Hand-maintained dependency sets:** #15, #16, #25.
- **Hand-rolled process supervision:** #28, #29, #35, and parts of #39.
- **No shared evidence or telemetry store:** #18, #31, #32.
- **Trust placed in exit codes and wrappers:** #20, #30.

Older open issues worth folding in: #3, #4, #5, and #7 into step 7; #6 into step 19; #9 into step 3. #8 conflicts with the preference for floating versions and can be closed in favor of step 22.

## 8. Risks

| Risk | Mitigation |
| --- | --- |
| Tightened checks turn callers red when `@v0` moves | Canary channel, changelog, one release of report-only output where the gap is not exploitable. |
| Consolidating checks drops coverage | Manifest generated from today's job list; the gate fails on any missing entry; plants prove it. |
| The verifier becomes the single point of failure | Keep it small and pure, test it exhaustively, mutation-test it, and run it beside the old gate first. |
| Shared store spreads a poisoned result | Separate signer, trust tiers, namespaces, expiry, sampled re-execution, revocation by key. |
| Signing keys readable by workloads | Separate OS user. Without that, do not grant cross-PR trust. |
| Selection misses hidden dependencies | Observed dependencies, conservative defaults, seeded faults, automatic fallback to the full suite. |
| Agents game the metrics or inject text into reports | Base-revision policy, untrusted-text marking, no model in the verdict path. |
| A host service is more to operate than scripts | Start as a library with file leases. Add a service only for signing and scheduling. |
| Hidden coupling to GitHub Actions | Keep the engine independent and the workflow layer thin. |
| Estimates here prove optimistic | Two callers and 18 detailed runs is a small sample. Step 11 should establish a baseline, and each later step should report before-and-after numbers. |
| Scope growth stalls delivery | Every step ships alone and leaves `@v0` releasable. |
