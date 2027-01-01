#!/usr/bin/env bash
# Run the caller test command, appending selected pytest files or cargo packages.
set -euo pipefail

command_text="${TEST_COMMAND:-}"
if [ -z "${command_text}" ]; then
  echo "run-selected-tests: TEST_COMMAND is empty" >&2
  exit 1
fi

if [ "${RESULT_REUSE_SKIP:-false}" = "true" ]; then
  echo "run-selected-tests: reused a previous passing result; command not run"
  exit 0
fi

insert_cargo_args() {
  local cmd="$1"
  local args="$2"
  case "${cmd}" in
    *" -- "*)
      printf '%s %s -- %s' "${cmd%% -- *}" "${args}" "${cmd#* -- }"
      ;;
    *" --")
      printf '%s %s --' "${cmd% --}" "${args}"
      ;;
    *)
      printf '%s %s' "${cmd}" "${args}"
      ;;
  esac
}

if [ "${TEST_SELECT_MODE:-full}" = "subset" ] && [ -n "${TEST_SELECT_ARGS:-}" ]; then
  echo "run-selected-tests: subset ${TEST_SELECT_ARGS}"
  rewritten="${command_text}"
  case "${command_text}" in
    *cargo\ test*)
      rewritten="$(printf '%s' "${command_text}" | sed -E 's/(^|[[:space:]])--workspace([[:space:]]|$)/ /g; s/(^|[[:space:]])--all([[:space:]]|$)/ /g; s/[[:space:]]+/ /g; s/^[[:space:]]+//; s/[[:space:]]+$//')"
      rewritten="$(insert_cargo_args "${rewritten}" "${TEST_SELECT_ARGS}")"
      ;;
    *)
      rewritten="${rewritten} ${TEST_SELECT_ARGS}"
      ;;
  esac
  # shellcheck disable=SC2086
  bash -lc "${rewritten}"
  exit $?
fi

echo "run-selected-tests: full suite"
bash -lc "${command_text}"
