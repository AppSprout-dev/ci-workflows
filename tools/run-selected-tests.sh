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

# Split a command string into SHELL_ARGV, honoring quotes and escapes.
parse_shell_argv() {
  local input="$1"
  local token=""
  local quote=""
  local started=0
  local i=0
  local n=${#input}
  local c
  SHELL_ARGV=()
  while [ "${i}" -lt "${n}" ]; do
    c="${input:i:1}"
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
  fi
}

quote_shell_arg() {
  local arg="$1"
  if [ -z "${arg}" ]; then
    printf "''"
    return 0
  fi
  case "${arg}" in
    *[!A-Za-z0-9_./:=+-]*)
      printf "'%s'" "$(printf '%s' "${arg}" | sed "s/'/'\\\\''/g")"
      ;;
    *)
      printf '%s' "${arg}"
      ;;
  esac
}

join_shell_argv() {
  local first=1
  local arg
  for arg in "$@"; do
    if [ "${first}" -eq 1 ]; then
      first=0
    else
      printf ' '
    fi
    quote_shell_arg "${arg}"
  done
}

insert_cargo_args() {
  local cmd="$1"
  local args="$2"
  local dash=-1
  local i
  local -a head=()
  local -a tail=()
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
    tail=("${SHELL_ARGV[@]:dash}")
  else
    head=("${SHELL_ARGV[@]}")
  fi
  for i in "${!head[@]}"; do
    if [ "${head[$i]}" = "--workspace" ] || [ "${head[$i]}" = "--all" ]; then
      continue
    fi
    out+=("${head[$i]}")
  done
  # TEST_SELECT_ARGS is a space-separated list of -p flags and crate names.
  # shellcheck disable=SC2206
  extra=(${args})
  out+=("${extra[@]}")
  if [ "${#tail[@]}" -gt 0 ]; then
    out+=("${tail[@]}")
  fi
  join_shell_argv "${out[@]}"
}

if [ "${TEST_SELECT_MODE:-full}" = "subset" ] && [ -n "${TEST_SELECT_ARGS:-}" ]; then
  echo "run-selected-tests: subset ${TEST_SELECT_ARGS}"
  rewritten="${command_text}"
  case "${command_text}" in
    *cargo\ test*)
      rewritten="$(insert_cargo_args "${command_text}" "${TEST_SELECT_ARGS}")"
      ;;
    *)
      rewritten="${rewritten} ${TEST_SELECT_ARGS}"
      ;;
  esac
  bash -lc "${rewritten}"
  exit $?
fi

echo "run-selected-tests: full suite"
bash -lc "${command_text}"
