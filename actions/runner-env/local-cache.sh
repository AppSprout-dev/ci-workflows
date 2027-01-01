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

process_start_id() {
  local pid="$1"
  if [ -z "${pid}" ] || [ ! -r "/proc/${pid}/stat" ]; then
    return 0
  fi
  sed 's/.*) //' "/proc/${pid}/stat" 2>/dev/null | awk '{print $20}'
}

process_cmdline() {
  local pid="$1"
  tr '\0' ' ' < "/proc/${pid}/cmdline" 2>/dev/null || true
}

is_runner_worker_pid() {
  local pid="$1"
  local cmd
  cmd="$(process_cmdline "${pid}")"
  case "${cmd}" in
    *Runner.Worker*|*runner.worker*)
      return 0
      ;;
  esac
  return 1
}

find_runner_worker_ancestor() {
  local pid="$$"
  local parent
  while [ -n "${pid}" ] && [ "${pid}" -gt 1 ]; do
    if is_runner_worker_pid "${pid}"; then
      printf '%s' "${pid}"
      return 0
    fi
    parent="$(awk '/^PPid:/ { print $2 }' "/proc/${pid}/status" 2>/dev/null || true)"
    if [ -z "${parent}" ] || [ "${parent}" -le 1 ]; then
      break
    fi
    pid="${parent}"
  done
  return 1
}

find_runner_worker_for_run() {
  local run_id="$1"
  local proc pid
  if [ -z "${run_id}" ] || [ ! -d /proc ]; then
    return 1
  fi
  for proc in /proc/[0-9]*; do
    pid="${proc#/proc/}"
    if ! is_runner_worker_pid "${pid}"; then
      continue
    fi
    if [ -r "${proc}/environ" ] && tr '\0' '\n' < "${proc}/environ" 2>/dev/null | grep -qx "GITHUB_RUN_ID=${run_id}"; then
      printf '%s' "${pid}"
      return 0
    fi
  done
  return 1
}

# 0 = a matching Worker is live, 1 = scan completed and no matching Worker,
# 2 = cannot prove the job is gone.
legacy_run_worker_state() {
  local run_id="$1"
  local proc pid saw_worker=0 inspected=0
  if [ -z "${run_id}" ] || ! [[ "${run_id}" =~ ^[0-9]+$ ]] || [ ! -d /proc ]; then
    return 2
  fi
  for proc in /proc/[0-9]*; do
    pid="${proc#/proc/}"
    if ! is_runner_worker_pid "${pid}"; then
      continue
    fi
    saw_worker=1
    if [ -r "${proc}/environ" ]; then
      inspected=1
      if tr '\0' '\n' < "${proc}/environ" 2>/dev/null | grep -qx "GITHUB_RUN_ID=${run_id}"; then
        return 0
      fi
    fi
  done
  if [ "${saw_worker}" -eq 1 ] && [ "${inspected}" -eq 0 ]; then
    return 2
  fi
  return 1
}

start_claim_holder() {
  local claim="$1"
  local holder_pid
  (
    set +e
    # Close inherited fds, including the setup lock and the command-substitution
    # pipe. Leaving that pipe open blocks setup after the claim is written.
    for fd_path in "/proc/${BASHPID}/fd/"*; do
      fd="${fd_path##*/}"
      case "${fd}" in
        0|1|2) ;;
        *) eval "exec ${fd}>&-" 2>/dev/null || true ;;
      esac
    done
    while [ -d "${claim}" ]; do
      sleep 0.2
    done
  ) >/dev/null 2>&1 &
  holder_pid="$!"
  printf '%s\n' "${holder_pid}" > "${claim}/holder"
  disown "${holder_pid}" 2>/dev/null || true
  printf '%s' "${holder_pid}"
}

claim_owner_pid() {
  local claim="${1:-}"
  local pid=""
  pid="$(find_runner_worker_ancestor || true)"
  if [ -n "${pid}" ]; then
    printf '%s' "${pid}"
    return 0
  fi
  if [ -n "${GITHUB_RUN_ID:-}" ]; then
    pid="$(find_runner_worker_for_run "${GITHUB_RUN_ID}" || true)"
    if [ -n "${pid}" ]; then
      printf '%s' "${pid}"
      return 0
    fi
  fi
  if [ -n "${claim}" ] && [ -d "${claim}" ]; then
    start_claim_holder "${claim}"
    return 0
  fi
  printf '%s' "$$"
}

claim_owner_line() {
  local now="$1"
  local claim="${2:-}"
  local pid start
  pid="$(claim_owner_pid "${claim}")"
  start="$(process_start_id "${pid}")"
  printf '%s %s %s %s %s\n' "${GITHUB_RUN_ID:-local}" "${GITHUB_JOB:-job}" "${now}" "${pid}" "${start:-0}"
}

owner_is_live() {
  local owner_file="$1"
  local run_id started pid start now current worker_state
  if [ ! -f "${owner_file}" ]; then
    return 1
  fi
  run_id="$(awk '{print $1}' "${owner_file}" 2>/dev/null || true)"
  started="$(awk '{print $3}' "${owner_file}" 2>/dev/null || true)"
  pid="$(awk '{print $4}' "${owner_file}" 2>/dev/null || true)"
  start="$(awk '{print $5}' "${owner_file}" 2>/dev/null || true)"
  now="$(date +%s)"
  if [ -n "${pid}" ] && [ "${pid}" -gt 1 ] 2>/dev/null; then
    if [ -d "/proc/${pid}" ] || kill -0 "${pid}" 2>/dev/null; then
      current="$(process_start_id "${pid}")"
      if [ -z "${start}" ] || [ "${start}" = "0" ] || [ -z "${current}" ] || [ "${current}" = "${start}" ]; then
        return 0
      fi
    fi
    return 1
  fi
  worker_state=0
  legacy_run_worker_state "${run_id}" || worker_state=$?
  if [ "${worker_state}" -eq 0 ]; then
    return 0
  fi
  if [ "${worker_state}" -eq 1 ]; then
    return 1
  fi
  if [ -n "${started}" ] && [ $((now - started)) -le 21600 ]; then
    return 0
  fi
  return 1
}

expire_stale_claims() {
  local cache_root="$1"
  local claims="${cache_root}/target-claims"
  local claim
  if [ ! -d "${claims}" ]; then
    return 0
  fi
  for claim in "${claims}"/*; do
    [ -e "${claim}" ] || continue
    if owner_is_live "${claim}/owner"; then
      continue
    fi
    rm -rf "${claim}"
  done
}

collect_abandoned_scratch() {
  local cache_root="$1"
  local scratch="${cache_root}/untrusted"
  local dir now mtime
  if [ ! -d "${scratch}" ]; then
    return 0
  fi
  now="$(date +%s)"
  for dir in "${scratch}"/*; do
    [ -e "${dir}" ] || continue
    if [ -f "${dir}/owner" ] && owner_is_live "${dir}/owner"; then
      continue
    fi
    if [ ! -f "${dir}/owner" ]; then
      mtime="$(stat -c %Y "${dir}" 2>/dev/null || echo 0)"
      if [ -n "${mtime}" ] && [ $((now - mtime)) -le 21600 ]; then
        continue
      fi
    fi
    rm -rf "${dir}"
  done
}

write_scratch_owner() {
  local scratch="$1"
  local now
  now="$(date +%s)"
  mkdir -p "${scratch}"
  claim_owner_line "${now}" "${scratch}" > "${scratch}/owner"
}

slot_is_claimed() {
  local cache_root="$1"
  local slot="$2"
  local claim="${cache_root}/target-claims/slot-${slot}"
  if [ ! -d "${claim}" ]; then
    return 1
  fi
  if owner_is_live "${claim}/owner"; then
    return 0
  fi
  rm -rf "${claim}"
  return 1
}

overflow_is_active() {
  local cache_root="$1"
  local dir_name="$2"
  local slot="${dir_name#target-}"
  local claim="${cache_root}/target-claims/${slot}"
  if [ ! -d "${claim}" ]; then
    return 1
  fi
  if owner_is_live "${claim}/owner"; then
    return 0
  fi
  rm -rf "${claim}"
  return 1
}

claim_target_slot() {
  local cache_root="$1"
  local claims="${cache_root}/target-claims"
  mkdir -p "${claims}"
  expire_stale_claims "${cache_root}"
  local i claim now overflow
  now="$(date +%s)"
  for i in 0 1 2 3; do
    claim="${claims}/slot-${i}"
    if mkdir "${claim}" 2>/dev/null; then
      claim_owner_line "${now}" "${claim}" > "${claim}/owner"
      printf '%s' "${i}"
      return 0
    fi
    if [ -d "${claim}" ] && ! owner_is_live "${claim}/owner"; then
      rm -rf "${claim}"
      if mkdir "${claim}" 2>/dev/null; then
        claim_owner_line "${now}" "${claim}" > "${claim}/owner"
        printf '%s' "${i}"
        return 0
      fi
    fi
  done
  overflow="overflow-${GITHUB_RUN_ID:-local}-${GITHUB_JOB:-job}"
  mkdir -p "${claims}/${overflow}"
  claim_owner_line "${now}" "${claims}/${overflow}" > "${claims}/${overflow}/owner"
  printf '%s' "${overflow}"
}

stop_claim_holder() {
  local claim="$1"
  local pid
  if [ ! -f "${claim}/holder" ]; then
    return 0
  fi
  pid="$(tr -d '[:space:]' < "${claim}/holder" 2>/dev/null || true)"
  if [ -z "${pid}" ] || [ "${pid}" -le 1 ] 2>/dev/null; then
    return 0
  fi
  if [ -d "/proc/${pid}" ]; then
    kill "${pid}" 2>/dev/null || true
  fi
}

release_target_slot() {
  local cache_root="$1"
  local slot="${2:-}"
  if [ -z "${cache_root}" ] || [ -z "${slot}" ]; then
    return 0
  fi
  case "${slot}" in
    0|1|2|3)
      stop_claim_holder "${cache_root}/target-claims/slot-${slot}"
      rm -rf "${cache_root}/target-claims/slot-${slot}"
      ;;
    overflow-*)
      stop_claim_holder "${cache_root}/target-claims/${slot}"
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
  expire_stale_claims "${cache_root}"
  collect_abandoned_scratch "${cache_root}"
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
