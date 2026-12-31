#!/usr/bin/env bash
# Build a throwaway git history whose only change is the requested kind.
# dorny/paths-filter ignores pull_request file lists when token is empty and
# base is set, so the self-test can diff this history instead of the real PR.
set -euo pipefail

kind="${1:?usage: prepare-path-history.sh docs-only|mixed <dir>}"
dir="${2:?usage: prepare-path-history.sh docs-only|mixed <dir>}"

rm -rf "$dir"
mkdir -p "$dir/docs" "$dir/src"
# Name the fixture branch main so a push-event default of refs/heads/main
# still resolves locally. dorny/paths-filter otherwise fetches origin main
# from a throwaway repo that has no origin.
git -C "$dir" init -q -b main
git -C "$dir" config user.email "ci@example.invalid"
git -C "$dir" config user.name "ci"
printf 'base\n' > "$dir/README.md"
printf 'base\n' > "$dir/CHANGELOG.md"
printf 'base\n' > "$dir/docs/guide.md"
printf 'fn main() {}\n' > "$dir/src/lib.rs"
git -C "$dir" add README.md CHANGELOG.md docs/guide.md src/lib.rs
git -C "$dir" commit -q -m "base"
base="$(git -C "$dir" rev-parse HEAD)"

case "$kind" in
  docs-only)
    printf 'docs only\n' > "$dir/README.md"
    git -C "$dir" add README.md
    ;;
  mixed)
    printf 'docs and source\n' > "$dir/README.md"
    printf 'fn main() { let _ = 1; }\n' > "$dir/src/lib.rs"
    git -C "$dir" add README.md src/lib.rs
    ;;
  *)
    echo "unknown history kind: $kind" >&2
    exit 1
    ;;
esac

git -C "$dir" commit -q -m "$kind"
ref="$(git -C "$dir" rev-parse HEAD)"
printf 'base=%s\n' "$base"
printf 'ref=%s\n' "$ref"
