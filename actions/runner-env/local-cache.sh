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

CACHE_CLAIM_HOLDER_PIDS=""
CACHE_TRIM_TMP=""

setup_lock_timeout_sec() {
  local raw="${CI_SETUP_LOCK_TIMEOUT_SEC:-7200}"
  if [[ "${raw}" =~ ^[1-9][0-9]*$ ]]; then
    printf '%s' "${raw}"
    return 0
  fi
  printf '7200'
}

setup_lock_log_sec() {
  local raw="${CI_SETUP_LOCK_LOG_SEC:-15}"
  if [[ "${raw}" =~ ^[1-9][0-9]*$ ]]; then
    printf '%s' "${raw}"
    return 0
  fi
  printf '15'
}

# Wait for an exclusive flock. Logs while waiting. Timeout fails; never
# returns success without the lock when flock is available.
wait_for_setup_lock() {
  local fd="$1"
  local timeout log_every start now last_log
  if ! command -v flock >/dev/null 2>&1; then
    return 0
  fi
  if flock -n "${fd}"; then
    return 0
  fi
  timeout="$(setup_lock_timeout_sec)"
  log_every="$(setup_lock_log_sec)"
  printf 'runner-env: waiting for setup lock\n'
  start="$(date +%s)"
  last_log="${start}"
  while true; do
    if flock -w 1 -x "${fd}"; then
      return 0
    fi
    now="$(date +%s)"
    if [ $((now - start)) -ge "${timeout}" ]; then
      echo "runner-env: timed out after ${timeout}s waiting for setup lock" >&2
      return 1
    fi
    if [ $((now - last_log)) -ge "${log_every}" ]; then
      printf 'runner-env: still waiting for setup lock (%ss)\n' "$((now - start))"
      last_log="${now}"
    fi
  done
}

lock_cache_root() {
  local cache_root="$1"
  mkdir -p "${cache_root}"
  exec 8>"${cache_root}/.setup.lock"
  wait_for_setup_lock 8
}

list_child_pids() {
  local parent="$1"
  local proc ppid
  if command -v pgrep >/dev/null 2>&1; then
    pgrep -P "${parent}" || true
    return 0
  fi
  for proc in /proc/[0-9]*; do
    [ -r "${proc}/status" ] || continue
    ppid="$(awk '/^PPid:/ { print $2 }' "${proc}/status" 2>/dev/null || true)"
    if [ "${ppid}" = "${parent}" ]; then
      printf '%s\n' "${proc#/proc/}"
    fi
  done
}

is_claim_holder_pid() {
  local pid="$1"
  local holder
  for holder in ${CACHE_CLAIM_HOLDER_PIDS}; do
    if [ "${holder}" = "${pid}" ]; then
      return 0
    fi
  done
  return 1
}

kill_pid_tree() {
  local pid="$1"
  local child
  if [ -z "${pid}" ] || [ "${pid}" -le 1 ] 2>/dev/null; then
    return 0
  fi
  for child in $(list_child_pids "${pid}"); do
    kill_pid_tree "${child}"
  done
  kill "${pid}" 2>/dev/null || true
}

# Stop cleanup children so they cannot keep .setup.lock after cancel/exit.
# Claim holders stay alive so a slot remains claimed until the post step.
kill_cleanup_children() {
  local child
  for child in $(list_child_pids "$$"); do
    if is_claim_holder_pid "${child}"; then
      continue
    fi
    kill_pid_tree "${child}"
  done
  if [ -n "${CACHE_TRIM_TMP}" ]; then
    # shellcheck disable=SC2086
    rm -f ${CACHE_TRIM_TMP} 2>/dev/null || true
    CACHE_TRIM_TMP=""
  fi
}

release_setup_lock_fds() {
  { exec 8>&-; } 2>/dev/null || true
  { exec 9>&-; } 2>/dev/null || true
}

arm_cache_lock_traps() {
  trap 'kill_cleanup_children; release_setup_lock_fds' EXIT
  trap 'kill_cleanup_children; release_setup_lock_fds; exit 1' INT TERM
}

process_start_id() {
  local pid="$1"
  if [ -z "${pid}" ] || [ ! -r "/proc/${pid}/stat" ]; then
    return 0
  fi
  sed 's/.*) //' "/proc/${pid}/stat" 2>/dev/null | awk '{print $20}'
}

boot_id() {
  cat /proc/sys/kernel/random/boot_id 2>/dev/null || true
}

read_claim_file() {
  if [ -f "$1" ]; then
    tr -d '[:space:]' < "$1" 2>/dev/null || true
  fi
}

new_claim_token() {
  if [ -r /proc/sys/kernel/random/uuid ]; then
    tr -d '-' < /proc/sys/kernel/random/uuid
  else
    printf '%s%s%s' "$(date +%s)" "$$" "${RANDOM}"
  fi
}

# False when the claim was written during an earlier boot.
claim_same_boot() {
  local recorded current
  recorded="$(read_claim_file "$1/boot")"
  [ -n "${recorded}" ] || return 0
  current="$(boot_id)"
  [ -z "${current}" ] || [ "${recorded}" = "${current}" ]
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
    # An orphaned holder gives up after a day.
    deadline=$((SECONDS + 86400))
    while [ -d "${claim}" ] && [ "${SECONDS}" -lt "${deadline}" ]; do
      sleep 0.2
    done
  ) >/dev/null 2>&1 &
  holder_pid="$!"
  printf '%s\n' "${holder_pid}" > "${claim}/holder"
  process_start_id "${holder_pid}" > "${claim}/holder-start"
  CACHE_CLAIM_HOLDER_PIDS="${CACHE_CLAIM_HOLDER_PIDS} ${holder_pid}"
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
  if [ -n "${claim}" ] && [ -d "${claim}" ]; then
    boot_id > "${claim}/boot"
  fi
  printf '%s %s %s %s %s\n' "${GITHUB_RUN_ID:-local}" "${GITHUB_JOB:-job}" "${now}" "${pid}" "${start:-0}"
}

write_claim() {
  local claim="$1" now="$2" token="${3:-}"
  [ -n "${token}" ] || token="$(new_claim_token)"
  printf '%s\n' "${token}" > "${claim}/token"
  claim_owner_line "${now}" "${claim}" > "${claim}/owner"
}

owner_is_live() {
  local owner_file="$1"
  local run_id started pid start now current worker_state
  if [ ! -f "${owner_file}" ]; then
    return 1
  fi
  local claim_dir token
  claim_dir="$(dirname "${owner_file}")"
  claim_same_boot "${claim_dir}" || return 1
  token="$(read_claim_file "${claim_dir}/token")"
  if [ -n "${token}" ] && [ -e "${claim_dir}/released-${token}" ]; then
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
      if [ -z "${start}" ] || [ "${start}" = "0" ] || [ -z "${current}" ]; then
        # Without a start time the pid may be reused, so bound the claim's age.
        if [[ "${started}" =~ ^[0-9]+$ ]] && [ $((now - started)) -gt 86400 ]; then
          return 1
        fi
        return 0
      fi
      if [ "${current}" = "${start}" ]; then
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

# Days after which unused Cargo output counts as stale.
cache_prune_days() {
  local raw="${CI_CACHE_PRUNE_DAYS:-14}"
  if [[ "${raw}" =~ ^[1-9][0-9]*$ ]]; then
    printf '%s' "${raw}"
  else
    printf '14'
  fi
}

remove_abandoned_overflow() {
  local cache_root="$1" dir
  for dir in "${cache_root}"/target-overflow-*; do
    [ -e "${dir}" ] || continue
    if overflow_is_active "${cache_root}" "${dir##*/}"; then
      continue
    fi
    rm -rf "${dir}"
  done
}

# Remove incremental output older than the cutoff. With "units", also remove
# superseded build units, keeping the newest unit of each crate. Only call
# this for a target directory no other job is using.
prune_stale_target() {
  local target="$1" scope="${2:-incremental}"
  local days profile fp entry name crate hash
  [ -d "${target}" ] || return 0
  days="$(cache_prune_days)"
  while IFS= read -r -d '' fp; do
    profile="${fp%/.fingerprint}"
    if [ -d "${profile}/incremental" ]; then
      find "${profile}/incremental" -mindepth 1 -maxdepth 1 -mtime +"${days}" -exec rm -rf {} + 2>/dev/null || true
    fi
    [ "${scope}" = "units" ] || continue
    declare -A seen=()
    while IFS= read -r entry; do
      name="${entry##*/}"
      hash="${name##*-}"
      crate="${name%-*}"
      [[ "${hash}" =~ ^[0-9a-f]{16}$ ]] || continue
      if [ -z "${seen[${crate}]+x}" ]; then
        seen[${crate}]=1
        continue
      fi
      [ -n "$(find "${entry}" -maxdepth 0 -mtime +"${days}" 2>/dev/null)" ] || continue
      rm -rf "${entry}" "${profile}/build/${name}"
      find "${profile}/deps" -maxdepth 1 -name "*-${hash}*" -exec rm -rf {} + 2>/dev/null || true
    done < <(find "${fp}" -mindepth 1 -maxdepth 1 -type d -printf '%T@ %p\n' 2>/dev/null | sort -rn | cut -d' ' -f2-)
    unset seen
  done < <(find "${target}" -mindepth 2 -maxdepth 3 -type d -name .fingerprint -print0 2>/dev/null)
}

# At most one age-based prune per target directory per day.
prune_stale_target_daily() {
  local target="$1" stamp
  [ -d "${target}" ] || return 0
  stamp="${target}/.ci-pruned"
  if [ -f "${stamp}" ] && [ -z "$(find "${stamp}" -maxdepth 0 -mmin +1440 2>/dev/null)" ]; then
    return 0
  fi
  prune_stale_target "${target}"
  : > "${stamp}" 2>/dev/null || true
}

slot_target_dir() {
  if [ "$2" = "0" ]; then
    printf '%s/target' "$1"
  else
    printf '%s/target-slot-%s' "$1" "$2"
  fi
}

prune_before_overflow() {
  local cache_root="$1" i
  remove_abandoned_overflow "${cache_root}"
  collect_abandoned_scratch "${cache_root}"
  expire_stale_claims "${cache_root}"
  for i in 0 1 2 3; do
    if ! slot_is_claimed "${cache_root}" "${i}"; then
      prune_stale_target "$(slot_target_dir "${cache_root}" "${i}")" units
    fi
  done
  printf 'local-cache: all target slots are in use; pruned stale output before overflow\n' >&2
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
      write_claim "${claim}" "${now}"
      printf '%s' "${i}"
      return 0
    fi
    if [ -d "${claim}" ] && ! owner_is_live "${claim}/owner"; then
      rm -rf "${claim}"
      if mkdir "${claim}" 2>/dev/null; then
        write_claim "${claim}" "${now}"
        printf '%s' "${i}"
        return 0
      fi
    fi
  done
  # Every slot is taken. Reclaim what can be reclaimed before going cold.
  prune_before_overflow "${cache_root}"
  for i in 0 1 2 3; do
    claim="${claims}/slot-${i}"
    if mkdir "${claim}" 2>/dev/null; then
      write_claim "${claim}" "${now}"
      printf '%s' "${i}"
      return 0
    fi
  done
  local token
  token="$(new_claim_token)"
  overflow="overflow-${GITHUB_RUN_ID:-local}-${GITHUB_JOB:-job}-${token:0:12}"
  mkdir -p "${claims}/${overflow}"
  write_claim "${claims}/${overflow}" "${now}" "${token}"
  printf '%s' "${overflow}"
}

claim_dir_for_slot() {
  case "$2" in
    0|1|2|3) printf '%s/target-claims/slot-%s' "$1" "$2" ;;
    overflow-*/*|*..*) return 1 ;;
    overflow-*) printf '%s/target-claims/%s' "$1" "$2" ;;
    *) return 1 ;;
  esac
}

claim_token_for_slot() {
  local claim
  claim="$(claim_dir_for_slot "$1" "$2")" || return 0
  read_claim_file "${claim}/token"
}

# Signal the holder only when pid and start time both match, so a reused pid
# is never killed. An unverified holder exits by itself once the claim is gone.
stop_claim_holder() {
  local claim="$1"
  local pid start current owner_pid
  pid="$(read_claim_file "${claim}/holder")"
  if ! [[ "${pid}" =~ ^[0-9]+$ ]] || [ "${pid}" -le 1 ]; then
    return 0
  fi
  claim_same_boot "${claim}" || return 0
  start="$(read_claim_file "${claim}/holder-start")"
  if [ -z "${start}" ]; then
    owner_pid="$(awk '{print $4}' "${claim}/owner" 2>/dev/null || true)"
    if [ "${owner_pid}" = "${pid}" ]; then
      start="$(awk '{print $5}' "${claim}/owner" 2>/dev/null || true)"
    fi
  fi
  if [ -z "${start}" ] || [ "${start}" = "0" ]; then
    return 0
  fi
  current="$(process_start_id "${pid}")"
  if [ "${current}" = "${start}" ]; then
    kill "${pid}" 2>/dev/null || true
  fi
}

# True when the caller owns the claim. Claims from v0.5 carry a token. Older
# claims have none and are checked against the caller's Runner.Worker.
caller_owns_claim() {
  local claim="$1" token="${2:-}"
  local recorded owner_pid worker
  recorded="$(read_claim_file "${claim}/token")"
  if [ -n "${token}" ]; then
    [ "${token}" = "${recorded}" ]
    return $?
  fi
  owner_pid="$(awk '{print $4}' "${claim}/owner" 2>/dev/null || true)"
  worker="$(find_runner_worker_ancestor || true)"
  if [ -n "${recorded}" ]; then
    [ -n "${worker}" ] && [ "${worker}" = "${owner_pid}" ]
    return $?
  fi
  if [ -n "${worker}" ] && [ -n "${owner_pid}" ] && [ "${worker}" != "${owner_pid}" ] &&
    is_runner_worker_pid "${owner_pid}"; then
    return 1
  fi
  return 0
}

release_target_slot() {
  local cache_root="$1"
  local slot="${2:-}"
  local token="${3:-}"
  local claim
  if [ -z "${cache_root}" ] || [ -z "${slot}" ]; then
    return 0
  fi
  claim="$(claim_dir_for_slot "${cache_root}" "${slot}")" || return 0
  if [ -d "${claim}" ]; then
    if ! caller_owns_claim "${claim}" "${token}"; then
      printf 'local-cache: slot=%s is owned by another claim; not released\n' "${slot}"
      return 0
    fi
    stop_claim_holder "${claim}"
    case "${slot}" in
      0|1|2|3)
        if [ "${CI_CACHE_SKIP_MAINTENANCE:-}" != "true" ]; then
          prune_stale_target_daily "$(slot_target_dir "${cache_root}" "${slot}")"
        fi
        ;;
    esac
  fi
  case "${slot}" in
    overflow-*) rm -rf "${cache_root}/target-${slot}" ;;
  esac
  rm -rf "${claim}"
}

# Without the setup lock, a tokened claim is only marked released. The marker
# names this claim's token, so it cannot affect a later owner.
release_target_slot_unlocked() {
  local cache_root="$1"
  local slot="${2:-}"
  local token="${3:-}"
  local claim recorded
  claim="$(claim_dir_for_slot "${cache_root}" "${slot}")" || return 0
  [ -d "${claim}" ] || return 0
  recorded="$(read_claim_file "${claim}/token")"
  if [ -z "${recorded}" ]; then
    release_target_slot "${cache_root}" "${slot}" "${token}"
    return 0
  fi
  caller_owns_claim "${claim}" "${token}" || return 0
  : > "${claim}/released-${recorded}" 2>/dev/null || true
  stop_claim_holder "${claim}"
}

trim_dir_to_budget() {
  local dir="$1"
  local budget="$2"
  if [ ! -d "${dir}" ]; then
    return 0
  fi
  local size remaining rec rest ino sz mt fpath listing sorted
  size="$(cache_bytes "${dir}")"
  if [ "${size}" -le "${budget}" ]; then
    return 0
  fi
  # One metadata pass. Track remaining size in memory, counting each inode
  # once the way du does. Delete oldest first, then one final size check.
  local doomed
  listing="$(mktemp)"
  sorted="$(mktemp)"
  doomed="$(mktemp)"
  CACHE_TRIM_TMP="${listing} ${sorted} ${doomed}"
  find "${dir}" -type f -printf '%i\037%s\037%T@\037%p\0' > "${listing}" 2>/dev/null || true
  declare -A inode_bytes=()
  declare -A inode_left=()
  remaining=0
  while IFS= read -r -d '' rec || [ -n "${rec}" ]; do
    [ -n "${rec}" ] || continue
    ino="${rec%%$'\037'*}"
    rest="${rec#*$'\037'}"
    sz="${rest%%$'\037'*}"
    rest="${rest#*$'\037'}"
    mt="${rest%%$'\037'*}"
    fpath="${rest#*$'\037'}"
    : "${mt}"
    if [ -z "${ino}" ] || [ -z "${sz}" ] || [ -z "${fpath}" ]; then
      continue
    fi
    if [ -z "${inode_left[$ino]+x}" ]; then
      inode_bytes[$ino]="${sz}"
      inode_left[$ino]=1
      remaining=$((remaining + sz))
    else
      inode_left[$ino]=$((inode_left[$ino] + 1))
    fi
  done < "${listing}"
  sort -z -n -t $'\037' -k3,3 "${listing}" > "${sorted}" || true
  while IFS= read -r -d '' rec || [ -n "${rec}" ]; do
    if [ "${remaining}" -le "${budget}" ]; then
      break
    fi
    [ -n "${rec}" ] || continue
    ino="${rec%%$'\037'*}"
    rest="${rec#*$'\037'}"
    sz="${rest%%$'\037'*}"
    rest="${rest#*$'\037'}"
    mt="${rest%%$'\037'*}"
    fpath="${rest#*$'\037'}"
    : "${sz}" "${mt}"
    [ -n "${fpath}" ] || continue
    printf '%s\0' "${fpath}"
    if [ -n "${inode_left[$ino]+x}" ] && [ "${inode_left[$ino]}" -gt 0 ]; then
      inode_left[$ino]=$((inode_left[$ino] - 1))
      if [ "${inode_left[$ino]}" -le 0 ]; then
        remaining=$((remaining - inode_bytes[$ino]))
      fi
    fi
  done < "${sorted}" > "${doomed}"
  xargs -0 rm -f -- < "${doomed}"
  rm -f "${listing}" "${sorted}" "${doomed}"
  CACHE_TRIM_TMP=""
  size="$(cache_bytes "${dir}")"
  if [ "${size}" -gt "${budget}" ]; then
    printf 'local-cache: trim dir=%s size=%s budget=%s\n' "${dir}" "${size}" "${budget}"
  fi
}

# Drop whole extracted crates, oldest first. Removing single files would leave
# crates that Cargo still believes are complete.
trim_crates_to_budget() {
  local dir="$1" budget="$2" size crate bytes
  [ -d "${dir}" ] || return 0
  size="$(cache_bytes "${dir}")"
  [ "${size}" -gt "${budget}" ] || return 0
  while IFS= read -r crate; do
    [ "${size}" -gt "${budget}" ] || break
    bytes="$(cache_bytes "${crate}")"
    rm -rf "${crate}"
    size=$((size - bytes))
  done < <(find "${dir}" -mindepth 2 -maxdepth 2 -type d -printf '%T@ %p\n' 2>/dev/null | sort -n | cut -d' ' -f2-)
}

# Recorded by maintenance as "<bytes> <budget> <epoch> <id>".
record_cache_size() {
  local tmp="$1/.cache-size.$$"
  if printf '%s %s %s %s\n' "$2" "$3" "$(date +%s)" "${CI_CACHE_MAINT_ID:-none}" 2>/dev/null > "${tmp}"; then
    mv -f "${tmp}" "$1/.cache-size" 2>/dev/null || true
  fi
}

# Sets RECORDED_SIZE, RECORDED_BUDGET, RECORDED_AT, RECORDED_ID.
read_cache_size() {
  RECORDED_SIZE="" RECORDED_BUDGET="" RECORDED_AT="" RECORDED_ID=""
  [ -f "$1/.cache-size" ] || return 1
  read -r RECORDED_SIZE RECORDED_BUDGET RECORDED_AT RECORDED_ID < "$1/.cache-size" || true
  [[ "${RECORDED_SIZE}" =~ ^[0-9]+$ && "${RECORDED_BUDGET}" =~ ^[0-9]+$ && "${RECORDED_AT}" =~ ^[0-9]+$ ]]
}

# Setup-time maintenance. Uses the size recorded at the last release and
# never walks a cache that was within budget.
prepare_local_cache() {
  local cache_root="$1" max_gb="${2:-30}"
  local max_bytes=$((max_gb * 1024 * 1024 * 1024))
  expire_stale_claims "${cache_root}"
  collect_abandoned_scratch "${cache_root}"
  if ! read_cache_size "${cache_root}"; then
    printf 'local-cache: size=unrecorded budget=%s cleanup=deferred\n' "${max_bytes}"
    return 0
  fi
  if [ "${RECORDED_SIZE}" -gt "${max_bytes}" ] && [ "${max_bytes}" -lt "${RECORDED_BUDGET}" ]; then
    # The bound shrank since the last pass, so trim before a slot is claimed.
    maintain_local_cache "${cache_root}" "${max_gb}"
    return 0
  fi
  printf 'local-cache: size=%s budget=%s cleanup=deferred source=recorded\n' "${RECORDED_SIZE}" "${max_bytes}"
}

# True when this release can skip measuring.
release_can_skip() {
  local cache_root="$1" max_gb="$2" slot="${3:-}" age
  read_cache_size "${cache_root}" || return 1
  age=$(( $(date +%s) - RECORDED_AT ))
  [ "${age}" -ge 0 ] || return 1
  if [ -n "${CI_CACHE_MAINT_ID:-}" ] && [ "${RECORDED_ID}" = "${CI_CACHE_MAINT_ID}" ]; then
    return 0
  fi
  # Jobs without a Cargo slot grow the cache slowly, so an hourly check is enough.
  [ -z "${slot}" ] && [ "${age}" -lt 3600 ] &&
    [ "${RECORDED_SIZE}" -le $((max_gb * 1024 * 1024 * 1024)) ]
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
    record_cache_size "${cache_root}" "${size}" "${max_bytes}"
    printf 'local-cache: size=%s budget=%s cleanup=skipped\n' "${size}" "${max_bytes}"
    return 0
  fi
  printf 'local-cache: size=%s budget=%s cleanup=start\n' "${size}" "${max_bytes}"
  local slot_dir slot venv
  remove_abandoned_overflow "${cache_root}"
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
    prune_stale_target "${cache_root}/target" units
  fi
  # Virtualenvs no job has asked for in two weeks.
  for venv in "${cache_root}"/venv-*; do
    [ -d "${venv}" ] || continue
    [ "${venv}" != "${UV_PROJECT_ENVIRONMENT:-}" ] || continue
    if [ -n "$(find "${venv}" -maxdepth 0 -mtime +14 2>/dev/null)" ]; then
      rm -rf "${venv}"
    fi
  done
  size="$(cache_bytes "${cache_root}")"
  if [ "${size}" -gt "${max_bytes}" ]; then
    trim_dir_to_budget "${cache_root}/uv-cache" $((max_bytes / 8))
    trim_dir_to_budget "${cache_root}/pip" $((max_bytes / 8))
    trim_crates_to_budget "${cache_root}/cargo/registry/src" $((max_bytes / 6))
    size="$(cache_bytes "${cache_root}")"
  fi
  if [ "${size}" -gt "${max_bytes}" ] && [ -d "${cache_root}/target" ] && ! slot_is_claimed "${cache_root}" "0"; then
    # Last resort: drop compiled artifacts and keep the directory.
    find "${cache_root}/target" -mindepth 1 -maxdepth 1 -exec rm -rf {} + 2>/dev/null || true
    size="$(cache_bytes "${cache_root}")"
  fi
  record_cache_size "${cache_root}" "${size}" "${max_bytes}"
  printf 'local-cache: size=%s budget=%s cleanup=done\n' "${size}" "${max_bytes}"
}

if [ "${BASH_SOURCE[0]}" = "$0" ]; then
  set -euo pipefail
  arm_cache_lock_traps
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
      release_target_slot "${2:?cache root}" "${3:-}" "${4:-}"
      ;;
    *)
      echo "usage: local-cache.sh maintain|claim|release ..." >&2
      exit 1
      ;;
  esac
fi
