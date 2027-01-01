#!/usr/bin/env bash
# Persistent per-runner local cache helpers. Sourced or executed by setup.sh.
# Isolated per runner, bounded, and safe when two jobs share one runner.

cache_bytes() {
  local root="$1"
  if [ ! -d "${root}" ]; then
    printf '0'
    return 0
  fi
  du -sb "${root}" 2>/dev/null | awk '{print $1}'
}

lock_cache_root() {
  local cache_root="$1"
  mkdir -p "${cache_root}"
  exec 8>"${cache_root}/.setup.lock"
  if command -v flock >/dev/null 2>&1; then
    flock -x 8
  fi
}

slot_is_claimed() {
  local cache_root="$1"
  local slot="$2"
  [ -d "${cache_root}/target-claims/slot-${slot}" ]
}

overflow_is_active() {
  local cache_root="$1"
  local dir_name="$2"
  local slot="${dir_name#target-}"
  local claim="${cache_root}/target-claims/${slot}"
  local started now
  if [ ! -d "${claim}" ]; then
    return 1
  fi
  if [ -f "${claim}/owner" ]; then
    started="$(awk '{print $3}' "${claim}/owner" 2>/dev/null || true)"
    now="$(date +%s)"
    if [ -n "${started}" ] && [ $((now - started)) -gt 21600 ]; then
      rm -rf "${claim}"
      return 1
    fi
  fi
  return 0
}

claim_target_slot() {
  local cache_root="$1"
  local claims="${cache_root}/target-claims"
  mkdir -p "${claims}"
  local i claim started now overflow
  now="$(date +%s)"
  for i in 0 1 2 3; do
    claim="${claims}/slot-${i}"
    if mkdir "${claim}" 2>/dev/null; then
      printf '%s %s %s\n' "${GITHUB_RUN_ID:-local}" "${GITHUB_JOB:-job}" "${now}" > "${claim}/owner"
      printf '%s' "${i}"
      return 0
    fi
    if [ -f "${claim}/owner" ]; then
      started="$(awk '{print $3}' "${claim}/owner" 2>/dev/null || true)"
      if [ -n "${started}" ] && [ $((now - started)) -gt 21600 ]; then
        rm -rf "${claim}"
        if mkdir "${claim}" 2>/dev/null; then
          printf '%s %s %s\n' "${GITHUB_RUN_ID:-local}" "${GITHUB_JOB:-job}" "${now}" > "${claim}/owner"
          printf '%s' "${i}"
          return 0
        fi
      fi
    fi
  done
  overflow="overflow-${GITHUB_RUN_ID:-local}-${GITHUB_JOB:-job}"
  mkdir -p "${claims}/${overflow}"
  printf '%s %s %s\n' "${GITHUB_RUN_ID:-local}" "${GITHUB_JOB:-job}" "${now}" > "${claims}/${overflow}/owner"
  printf '%s' "${overflow}"
}

release_target_slot() {
  local cache_root="$1"
  local slot="${2:-}"
  if [ -z "${cache_root}" ] || [ -z "${slot}" ]; then
    return 0
  fi
  case "${slot}" in
    0|1|2|3)
      rm -rf "${cache_root}/target-claims/slot-${slot}"
      ;;
    overflow-*)
      rm -rf "${cache_root}/target-${slot}"
      rm -rf "${cache_root}/target-claims/${slot}"
      ;;
  esac
}

trim_dir_to_budget() {
  local dir="$1"
  local budget="$2"
  if [ ! -d "${dir}" ]; then
    return 0
  fi
  local size
  size="$(cache_bytes "${dir}")"
  if [ "${size}" -le "${budget}" ]; then
    return 0
  fi
  # Drop oldest files first. Keep directories so later jobs can refill them.
  find "${dir}" -type f -printf '%T@ %p\n' 2>/dev/null | sort -n | awk '{print $2}' | while read -r file; do
    size="$(cache_bytes "${dir}")"
    if [ "${size}" -le "${budget}" ]; then
      break
    fi
    rm -f "${file}"
  done
}

maintain_local_cache() {
  local cache_root="$1"
  local max_gb="${2:-30}"
  if [ ! -d "${cache_root}" ]; then
    return 0
  fi
  local max_bytes=$((max_gb * 1024 * 1024 * 1024))
  local size
  size="$(cache_bytes "${cache_root}")"
  if [ "${size}" -le "${max_bytes}" ]; then
    printf 'local-cache: size=%s budget=%s cleanup=skipped\n' "${size}" "${max_bytes}"
    return 0
  fi
  printf 'local-cache: size=%s budget=%s cleanup=start\n' "${size}" "${max_bytes}"
  local overflow slot_dir slot
  for overflow in "${cache_root}"/target-overflow-*; do
    [ -e "${overflow}" ] || continue
    if overflow_is_active "${cache_root}" "$(basename "${overflow}")"; then
      continue
    fi
    rm -rf "${overflow}"
  done
  for slot in 1 2 3; do
    slot_dir="${cache_root}/target-slot-${slot}"
    if slot_is_claimed "${cache_root}" "${slot}"; then
      continue
    fi
    if [ -e "${slot_dir}" ]; then
      rm -rf "${slot_dir}"
    fi
  done
  if [ -d "${cache_root}/target" ] && ! slot_is_claimed "${cache_root}" "0"; then
    find "${cache_root}/target" -type d -name incremental -prune -exec rm -rf {} + 2>/dev/null || true
  fi
  size="$(cache_bytes "${cache_root}")"
  if [ "${size}" -gt "${max_bytes}" ]; then
    trim_dir_to_budget "${cache_root}/uv-cache" $((max_bytes / 8))
    trim_dir_to_budget "${cache_root}/pip" $((max_bytes / 8))
    trim_dir_to_budget "${cache_root}/cargo/registry/src" $((max_bytes / 6))
  fi
  size="$(cache_bytes "${cache_root}")"
  if [ "${size}" -gt "${max_bytes}" ] && [ -d "${cache_root}/target" ] && ! slot_is_claimed "${cache_root}" "0"; then
    # Last resort: drop compiled artifacts and keep the directory.
    find "${cache_root}/target" -mindepth 1 -maxdepth 1 -exec rm -rf {} + 2>/dev/null || true
  fi
  size="$(cache_bytes "${cache_root}")"
  printf 'local-cache: size=%s budget=%s cleanup=done\n' "${size}" "${max_bytes}"
}

if [ "${BASH_SOURCE[0]}" = "$0" ]; then
  set -euo pipefail
  cmd="${1:-}"
  case "${cmd}" in
    maintain)
      lock_cache_root "${2:?cache root}"
      maintain_local_cache "${2:?cache root}" "${3:-30}"
      ;;
    claim)
      claim_target_slot "${2:?cache root}"
      ;;
    release)
      release_target_slot "${2:?cache root}" "${3:-}"
      ;;
    *)
      echo "usage: local-cache.sh maintain|claim|release ..." >&2
      exit 1
      ;;
  esac
fi
