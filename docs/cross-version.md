# Cross-version artifacts

Callers pin `@v0`. When that tag moves during a run, one job can resolve the previous release and another job can resolve the new one. Release `N` must accept artifacts written by release `N-1`.

That contract covers every file passed between jobs: work-count files, reuse records, test-select output, result-reuse output, ci-summary inputs, and any other artifact a later job reads. A new release may add optional fields. It must still read the previous release's files. Malformed input stays fail-closed.

`test/cross-version.test.js` feeds artifacts produced by `v0.4.3` (`955617a`), `v0.4.2` (`ab79f34`), and `v0.4.1` (`c3feff2`) into this tree's consumers. The same test checks that a v0.4.3 cargo-target claim can be released by the v0.4.4 post step, and that a v0.4.3 JUnit work-count still counts.

Do not change an artifact format in a way that rejects the previous release. If a format must change, keep a reader for `N-1` in the same release that writes `N`.
