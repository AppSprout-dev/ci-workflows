#!/usr/bin/env bash
# Prove runner-env .NET reuse rules on Linux:
# - an existing SDK is kept
# - a second call in the same job accepts this runner's isolated dotnet
# - a job that does not request .NET succeeds even if an isolated SDK exists
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
WORKDIR="$(mktemp -d)"
trap 'rm -rf "${WORKDIR}"' EXIT

write_dotnet() {
  local dest="$1"
  local version="$2"
  mkdir -p "$(dirname "${dest}")"
  cat > "${dest}" <<EOF
#!/bin/sh
echo "${version}"
EOF
  chmod +x "${dest}"
}

run_setup() {
  : > "${GITHUB_ENV}"
  : > "${GITHUB_PATH}"
  : > "${GITHUB_OUTPUT}"
  bash "${ROOT}/actions/runner-env/setup.sh"
}

export RUNNER_ENVIRONMENT="self-hosted"
export INPUT_RUST="false"
export INPUT_PYTHON_UV="false"
export INPUT_NODE="false"
export INPUT_FORCE_ISOLATION="true"
export INPUT_PYTHON_VERSION="3.12"
export INPUT_RUST_COMPONENTS=""
export INPUT_DOTNET_CHANNEL="8.0"

# --- keep an existing SDK ---
SYSBIN="${WORKDIR}/sys-bin"
write_dotnet "${SYSBIN}/dotnet" "10.0.100"
export PATH="${SYSBIN}:${PATH}"
export RUNNER_NAME="linux-keep-dotnet"
export CI_CACHE_ROOT="${WORKDIR}/keep-cache"
export GITHUB_ENV="${WORKDIR}/keep.env"
export GITHUB_PATH="${WORKDIR}/keep.path"
export GITHUB_OUTPUT="${WORKDIR}/keep.output"
export INPUT_CACHE_ROOT="${CI_CACHE_ROOT}"
export INPUT_DOTNET="true"

before_source="$(command -v dotnet)"
before_version="$(dotnet --version)"
run_setup
grep -q 'installs_skipped=true' "${GITHUB_OUTPUT}"
grep -q 'dotnet_ready=true' "${GITHUB_OUTPUT}"
if [ -x "${CI_CACHE_ROOT}/linux-keep-dotnet/dotnet/dotnet" ]; then
  echo "runner-env installed an isolated SDK over an existing PATH dotnet" >&2
  exit 1
fi
after_source="$(command -v dotnet)"
after_version="$(dotnet --version)"
if [ "${after_source}" != "${before_source}" ] || [ "${after_version}" != "${before_version}" ]; then
  echo "existing dotnet changed: ${before_source} ${before_version} -> ${after_source} ${after_version}" >&2
  exit 1
fi

# second call in the same job, still using the existing SDK
run_setup
grep -q 'installs_skipped=true' "${GITHUB_OUTPUT}"
grep -q 'dotnet_ready=true' "${GITHUB_OUTPUT}"
if [ "$(dotnet --version)" != "${before_version}" ]; then
  echo "second call changed the existing SDK" >&2
  exit 1
fi

# --- second call sees this runner's own isolated dotnet ---
ISO_CACHE="${WORKDIR}/iso-cache"
ISO_DOTNET="${ISO_CACHE}/linux-iso-dotnet/dotnet/dotnet"
write_dotnet "${ISO_DOTNET}" "8.0.400"
iso_bin="$(dirname "${ISO_DOTNET}")"
export PATH="${iso_bin}:${SYSBIN}:${PATH}"
export RUNNER_NAME="linux-iso-dotnet"
export CI_CACHE_ROOT="${ISO_CACHE}"
export GITHUB_ENV="${WORKDIR}/iso.env"
export GITHUB_PATH="${WORKDIR}/iso.path"
export GITHUB_OUTPUT="${WORKDIR}/iso.output"
export INPUT_CACHE_ROOT="${CI_CACHE_ROOT}"
export INPUT_DOTNET="true"

run_setup
grep -q 'dotnet_ready=true' "${GITHUB_OUTPUT}"
if [ "$(command -v dotnet)" != "${ISO_DOTNET}" ]; then
  echo "isolated dotnet was replaced on the second call" >&2
  exit 1
fi
if [ "$(dotnet --version)" != "8.0.400" ]; then
  echo "isolated dotnet version changed on the second call" >&2
  exit 1
fi

# a real second invocation against the same cache and PATH
run_setup
grep -q 'dotnet_ready=true' "${GITHUB_OUTPUT}"
if [ "$(dotnet --version)" != "8.0.400" ]; then
  echo "repeated isolated call changed dotnet" >&2
  exit 1
fi

# --- non-.NET job with dotnet on PATH and a leftover isolated SDK ---
LEFT_CACHE="${WORKDIR}/left-cache"
write_dotnet "${LEFT_CACHE}/linux-non-dotnet/dotnet/dotnet" "8.0.100"
export PATH="${SYSBIN}:/usr/bin:/bin"
export RUNNER_NAME="linux-non-dotnet"
export CI_CACHE_ROOT="${LEFT_CACHE}"
export GITHUB_ENV="${WORKDIR}/left.env"
export GITHUB_PATH="${WORKDIR}/left.path"
export GITHUB_OUTPUT="${WORKDIR}/left.output"
export INPUT_CACHE_ROOT="${CI_CACHE_ROOT}"
export INPUT_DOTNET="false"

run_setup
grep -q 'isolated=true' "${GITHUB_OUTPUT}"
grep -q 'installs_skipped=true' "${GITHUB_OUTPUT}"
if [ "$(dotnet --version)" != "10.0.100" ]; then
  echo "non-.NET job changed the existing SDK" >&2
  exit 1
fi

echo "runner-env Linux dotnet guard self-test passed"
