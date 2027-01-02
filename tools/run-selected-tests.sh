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

# Split a command string into SHELL_ARGV (decoded) and SHELL_ARGV_RAW (original
# quoting). Rewrites must emit SHELL_ARGV_RAW so "$FILTER" still expands.
parse_shell_argv() {
  local input="$1"
  local token=""
  local quote=""
  local started=0
  local i=0
  local n=${#input}
  local c
  local start=0
  SHELL_ARGV=()
  SHELL_ARGV_RAW=()
  while [ "${i}" -lt "${n}" ]; do
    c="${input:i:1}"
    if [ "${started}" -eq 0 ]; then
      case "${c}" in
        ' '|$'\t'|$'\n')
          i=$((i + 1))
          continue
          ;;
      esac
      start="${i}"
    fi
    if [ -n "${quote}" ]; then
      if [ "${quote}" = "'" ]; then
        if [ "${c}" = "'" ]; then
          quote=""
        else
          token="${token}${c}"
        fi
      elif [ "${c}" = '"' ]; then
        quote=""
      elif [ "${c}" = "\\" ] && [ $((i + 1)) -lt "${n}" ]; then
        i=$((i + 1))
        token="${token}${input:i:1}"
      else
        token="${token}${c}"
      fi
      started=1
    else
      case "${c}" in
        ' '|$'\t'|$'\n')
          if [ "${started}" -eq 1 ]; then
            SHELL_ARGV+=("${token}")
            SHELL_ARGV_RAW+=("${input:start:i-start}")
            token=""
            started=0
          fi
          ;;
        "'")
          quote="'"
          started=1
          ;;
        '"')
          quote='"'
          started=1
          ;;
        \\)
          if [ $((i + 1)) -lt "${n}" ]; then
            i=$((i + 1))
            token="${token}${input:i:1}"
            started=1
          fi
          ;;
        *)
          token="${token}${c}"
          started=1
          ;;
      esac
    fi
    i=$((i + 1))
  done
  if [ "${started}" -eq 1 ]; then
    SHELL_ARGV+=("${token}")
    SHELL_ARGV_RAW+=("${input:start:n-start}")
  fi
}

join_shell_argv_raw() {
  local first=1
  local arg
  for arg in "$@"; do
    if [ "${first}" -eq 1 ]; then
      first=0
    else
      printf ' '
    fi
    printf '%s' "${arg}"
  done
}

insert_cargo_args() {
  local cmd="$1"
  local args="$2"
  local dash=-1
  local i
  local -a head=()
  local -a head_raw=()
  local -a tail_raw=()
  local -a extra=()
  local -a out=()
  parse_shell_argv "${cmd}"
  for i in "${!SHELL_ARGV[@]}"; do
    if [ "${SHELL_ARGV[$i]}" = "--" ]; then
      dash="${i}"
      break
    fi
  done
  if [ "${dash}" -ge 0 ]; then
    head=("${SHELL_ARGV[@]:0:dash}")
    head_raw=("${SHELL_ARGV_RAW[@]:0:dash}")
    tail_raw=("${SHELL_ARGV_RAW[@]:dash}")
  else
    head=("${SHELL_ARGV[@]}")
    head_raw=("${SHELL_ARGV_RAW[@]}")
  fi
  for i in "${!head[@]}"; do
    if [ "${head[$i]}" = "--workspace" ] || [ "${head[$i]}" = "--all" ]; then
      continue
    fi
    out+=("${head_raw[$i]}")
  done
  # TEST_SELECT_ARGS is a space-separated list of -p flags and crate names.
  # shellcheck disable=SC2206
  extra=(${args})
  out+=("${extra[@]}")
  if [ "${#tail_raw[@]}" -gt 0 ]; then
    out+=("${tail_raw[@]}")
  fi
  join_shell_argv_raw "${out[@]}"
}

# Same flags GitHub uses for `shell: bash`, so wrapping never hides a failure.
strict_bash=(bash --noprofile --norc -eo pipefail -c)

run_captured() {
  local cmd="$1"
  if [ -z "${CI_RUNNER_OUTPUT_PATH:-}" ]; then
    "${strict_bash[@]}" "${cmd}"
    return $?
  fi
  mkdir -p "$(dirname "${CI_RUNNER_OUTPUT_PATH}")"
  set +e
  "${strict_bash[@]}" "${cmd}" 2>&1 | tee "${CI_RUNNER_OUTPUT_PATH}"
  local statuses=("${PIPESTATUS[@]}")
  set -e
  if [ "${statuses[0]}" -ne 0 ]; then
    return "${statuses[0]}"
  fi
  return "${statuses[1]}"
}

# Only one simple command can take extra arguments safely.
is_simple_command() {
  local cmd="$1"
  case "${cmd}" in
    *$'\n'*|*';'*|*'|'*|*'&'*|*'<'*|*'>'*|*\`*|*\$\(*|*'#'*) return 1 ;;
  esac
  return 0
}

if [ "${TEST_SELECT_MODE:-full}" = "subset" ] && [ -n "${TEST_SELECT_ARGS:-}" ]; then
  # Drop trailing newlines left by YAML block scalars.
  trimmed="${command_text}"
  while [[ "${trimmed}" == *$'\n' ]]; do
    trimmed="${trimmed%$'\n'}"
  done
  if is_simple_command "${trimmed}"; then
    echo "run-selected-tests: subset ${TEST_SELECT_ARGS}"
    case "${trimmed}" in
      *cargo\ test*)
        rewritten="$(insert_cargo_args "${trimmed}" "${TEST_SELECT_ARGS}")"
        ;;
      *)
        rewritten="${trimmed} ${TEST_SELECT_ARGS}"
        ;;
    esac
    run_captured "${rewritten}"
    exit $?
  fi
  echo "run-selected-tests: command is not a single simple command; selection not applied"
fi

echo "run-selected-tests: full suite"
run_captured "${command_text}"
