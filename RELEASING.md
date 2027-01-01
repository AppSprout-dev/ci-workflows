# Releasing

The maintainer tags each release and then moves `v0`. This repository does not create those tags from a pull request.

## Move `v0` forward only

`v0` must not point at a lower semantic version than its current target. A move from `v0.4.2` to `v0.4.3` is allowed. A move from `v0.4.3` back to `v0.4.2` is refused.

Before moving the tag, run:

```bash
node tools/move-v0.js v0.4.3
```

The helper resolves the `vMAJOR.MINOR.PATCH` tag on the commit that `v0` currently names, compares semantic versions, and exits non-zero when the requested target is lower. If `v0` is missing from a shallow tagless checkout, the helper fetches tags from the remote and still fails closed when that release cannot be resolved. After that check passes, the maintainer moves `v0` to the new release tag. The helper does not move the tag.

Callers that pin `@v0` then resolve the new release. Release `N` still accepts artifacts written by release `N-1`. See [docs/cross-version.md](docs/cross-version.md).
