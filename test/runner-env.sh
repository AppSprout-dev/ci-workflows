#!/usr/bin/env bash
# Prove runner-env isolation is warm and idempotent on the second run.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
WORKDIR="$(mktemp -d)"
trap 'rm -rf "${WORKDIR}"' EXIT

export RUNNER_NAME="linux-test-runner"
export RUNNER_ENVIRONMENT="self-hosted"
export CI_CACHE_ROOT="${WORKDIR}/cache"
export GITHUB_ENV="${WORKDIR}/github.env"
export GITHUB_PATH="${WORKDIR}/github.path"
export GITHUB_OUTPUT="${WORKDIR}/github.output"
export INPUT_RUST="false"
export INPUT_PYTHON_UV="false"
export INPUT_NODE="false"
export INPUT_DOTNET="false"
export INPUT_FORCE_ISOLATION="true"
export INPUT_CACHE_ROOT="${CI_CACHE_ROOT}"
export INPUT_PYTHON_VERSION="3.12"
export INPUT_RUST_COMPONENTS=""

: > "${GITHUB_ENV}"
: > "${GITHUB_PATH}"
: > "${GITHUB_OUTPUT}"
bash "${ROOT}/actions/runner-env/setup.sh"
first_out="${WORKDIR}/first.output"
cp "${GITHUB_OUTPUT}" "${first_out}"
grep -q 'isolated=true' "${first_out}"
grep -q 'warm=false' "${first_out}"
grep -q 'installs_skipped=true' "${first_out}"
stamp="${CI_CACHE_ROOT}/linux-test-runner/.runner-env-stamp"
test -f "${stamp}"
first_stamp="$(cat "${stamp}")"

: > "${GITHUB_ENV}"
: > "${GITHUB_PATH}"
: > "${GITHUB_OUTPUT}"
bash "${ROOT}/actions/runner-env/setup.sh"
grep -q 'isolated=true' "${GITHUB_OUTPUT}"
grep -q 'warm=true' "${GITHUB_OUTPUT}"
grep -q 'installs_skipped=true' "${GITHUB_OUTPUT}"
grep -q 'installs_skipped=true' "${GITHUB_OUTPUT}"
second_stamp="$(cat "${stamp}")"
if [ "${first_stamp}" != "${second_stamp}" ]; then
  echo "stamp changed on warm rerun" >&2
  exit 1
fi

# GitHub-hosted path is a no-op unless isolation is forced.
export RUNNER_ENVIRONMENT="github-hosted"
export INPUT_FORCE_ISOLATION="false"
: > "${GITHUB_OUTPUT}"
bash "${ROOT}/actions/runner-env/setup.sh"
grep -q 'isolated=false' "${GITHUB_OUTPUT}"

export RUNNER_ENVIRONMENT="self-hosted"
export INPUT_FORCE_ISOLATION="true"
export INPUT_RUST="ture"
: > "${GITHUB_OUTPUT}"
if bash "${ROOT}/actions/runner-env/setup.sh"; then
  echo "runner-env accepted rust=ture" >&2
  exit 1
fi
echo "runner-env rejected rust=ture"

echo "runner-env Linux self-test passed"
