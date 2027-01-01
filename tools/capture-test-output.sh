#!/usr/bin/env bash
# Run TEST_COMMAND and copy stdout/stderr to CI_RUNNER_OUTPUT_PATH for work-count.
set -euo pipefail

command_text="${TEST_COMMAND:-}"
if [ -z "${command_text}" ]; then
  echo "capture-test-output: TEST_COMMAND is empty" >&2
  exit 1
fi

out="${CI_RUNNER_OUTPUT_PATH:-}"
if [ -z "${out}" ]; then
  bash -lc "${command_text}"
  exit $?
fi

mkdir -p "$(dirname "${out}")"
set +e
bash -lc "${command_text}" 2>&1 | tee "${out}"
status="${PIPESTATUS[0]}"
set -e
exit "${status}"
