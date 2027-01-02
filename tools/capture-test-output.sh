#!/usr/bin/env bash
# Run TEST_COMMAND and copy stdout/stderr to CI_RUNNER_OUTPUT_PATH for work-count.
set -euo pipefail

command_text="${TEST_COMMAND:-}"
if [ -z "${command_text}" ]; then
  echo "capture-test-output: TEST_COMMAND is empty" >&2
  exit 1
fi

# Same flags GitHub uses for `shell: bash`, so wrapping never hides a failure.
strict_bash=(bash --noprofile --norc -eo pipefail -c)

out="${CI_RUNNER_OUTPUT_PATH:-}"
if [ -z "${out}" ]; then
  "${strict_bash[@]}" "${command_text}"
  exit $?
fi

mkdir -p "$(dirname "${out}")"
set +e
"${strict_bash[@]}" "${command_text}" 2>&1 | tee "${out}"
statuses=("${PIPESTATUS[@]}")
set -e
if [ "${statuses[0]}" -ne 0 ]; then
  exit "${statuses[0]}"
fi
exit "${statuses[1]}"
