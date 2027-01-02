#!/usr/bin/env bash
# Release the cargo target slot claimed by runner-env and enforce the size bound.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=actions/runner-env/local-cache.sh
. "${ROOT}/local-cache.sh"

cache_root="${CI_RUNNER_CACHE_ROOT:-}"
slot="${CI_CACHE_SLOT:-}"
token="${CI_CACHE_CLAIM_TOKEN:-}"
max_gb="${CI_CACHE_MAX_GB:-30}"
released=0

release_claim_on_exit() {
  if [ "${released}" -eq 0 ] && [ -n "${cache_root}" ] && [ -n "${slot}" ]; then
    release_target_slot_unlocked "${cache_root}" "${slot}" "${token}" || true
  fi
}

if [ -z "${cache_root}" ]; then
  echo "release-cache: no isolated cache root; nothing to release"
  exit 0
fi

if [ "${slot}" = "fork" ] || [[ "${cache_root}" == *"/untrusted/"* ]]; then
  rm -rf "${cache_root}"
  echo "release-cache: removed fork scratch ${cache_root}"
  exit 0
fi

trap 'kill_cleanup_children; release_setup_lock_fds; release_claim_on_exit' EXIT
trap 'kill_cleanup_children; release_setup_lock_fds; release_claim_on_exit; exit 1' INT TERM
lock_cache_root "${cache_root}"
release_target_slot "${cache_root}" "${slot}" "${token}"
released=1
if [ "${CI_CACHE_SKIP_MAINTENANCE:-}" = "true" ]; then
  echo "local-cache: cleanup=skipped reason=skip-cache-maintenance"
elif release_can_skip "${cache_root}" "${max_gb}" "${slot}"; then
  echo "local-cache: size=${RECORDED_SIZE} cleanup=skipped reason=recently-measured"
else
  maintain_local_cache "${cache_root}" "${max_gb}"
fi
echo "release-cache: released slot=${slot:-none} cache_root=${cache_root}"
