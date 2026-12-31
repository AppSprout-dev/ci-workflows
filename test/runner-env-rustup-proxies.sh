#!/usr/bin/env bash
# Prove runner-env survives stubbed rustup proxies on Linux.
# Usable proxies are checked with the runner's original environment and reused.
# Proxies that cannot run fall back to an isolated toolchain on PATH.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
WORKDIR="$(mktemp -d)"
trap 'rm -rf "${WORKDIR}"' EXIT

write_proxy() {
  local dest="$1"
  local name="$2"
  local mode="$3"
  local orig_rustup="$4"
  cat > "${dest}/${name}" <<EOF
#!/bin/sh
if [ "${mode}" = "broken" ]; then
  echo "error: stub ${name} is not a usable toolchain" >&2
  exit 1
fi
rustup_home="\${RUSTUP_HOME:-}"
if [ "\${rustup_home}" != "${orig_rustup}" ]; then
  echo "error: stub ${name} lost its toolchain (RUSTUP_HOME=\${rustup_home})" >&2
  exit 1
fi
echo "${name} 1.99.0-stub"
EOF
  chmod +x "${dest}/${name}"
}

apply_github_env() {
  local file="$1"
  local line key value
  while IFS= read -r line || [ -n "${line}" ]; do
    [ -z "${line}" ] && continue
    key="${line%%=*}"
    value="${line#*=}"
    export "${key}=${value}"
  done < "${file}"
}

prepend_github_path() {
  local file="$1"
  local dir
  while IFS= read -r dir || [ -n "${dir}" ]; do
    [ -z "${dir}" ] && continue
    PATH="${dir}:${PATH}"
  done < "${file}"
  export PATH
}

run_setup() {
  : > "${GITHUB_ENV}"
  : > "${GITHUB_PATH}"
  : > "${GITHUB_OUTPUT}"
  bash "${ROOT}/actions/runner-env/setup.sh"
}

# --- usable rustup proxies are reused ---
STUB="${WORKDIR}/usable-bin"
ORIG_CARGO="${WORKDIR}/orig-cargo"
ORIG_RUSTUP="${WORKDIR}/orig-rustup"
mkdir -p "${STUB}" "${ORIG_CARGO}" "${ORIG_RUSTUP}"
write_proxy "${STUB}" rustc usable "${ORIG_RUSTUP}"
write_proxy "${STUB}" cargo usable "${ORIG_RUSTUP}"
write_proxy "${STUB}" rustup usable "${ORIG_RUSTUP}"

export PATH="${STUB}:${PATH}"
export CARGO_HOME="${ORIG_CARGO}"
export RUSTUP_HOME="${ORIG_RUSTUP}"
export RUNNER_NAME="linux-rustup-proxy"
export RUNNER_ENVIRONMENT="self-hosted"
export CI_CACHE_ROOT="${WORKDIR}/usable-cache"
export GITHUB_ENV="${WORKDIR}/usable.env"
export GITHUB_PATH="${WORKDIR}/usable.path"
export GITHUB_OUTPUT="${WORKDIR}/usable.output"
export INPUT_RUST="true"
export INPUT_PYTHON_UV="false"
export INPUT_NODE="false"
export INPUT_DOTNET="false"
export INPUT_FORCE_ISOLATION="true"
export INPUT_CACHE_ROOT="${CI_CACHE_ROOT}"
export INPUT_PYTHON_VERSION="3.12"
export INPUT_RUST_COMPONENTS=""
export INPUT_DOTNET_CHANNEL="8.0"

before="$(rustc --version)"
echo "usable proxy before: ${before}"
run_setup
grep -q 'isolated=true' "${GITHUB_OUTPUT}"
grep -q 'rust_ready=true' "${GITHUB_OUTPUT}"
grep -q 'installs_skipped=true' "${GITHUB_OUTPUT}"
if [ -x "${CI_CACHE_ROOT}/linux-rustup-proxy/cargo/bin/rustc" ]; then
  echo "runner-env bootstrapped Rust over a usable rustup proxy" >&2
  exit 1
fi

apply_github_env "${GITHUB_ENV}"
prepend_github_path "${GITHUB_PATH}"
after="$(rustc --version)"
echo "usable proxy after isolation: ${after}"
case "${after}" in
  *1.99.0-stub*) ;;
  *)
    echo "usable rustup proxy was not reused: ${after}" >&2
    exit 1
    ;;
esac

# --- unusable proxies fall back to the isolated toolchain ---
BROKEN="${WORKDIR}/broken-bin"
mkdir -p "${BROKEN}"
write_proxy "${BROKEN}" rustc broken "${ORIG_RUSTUP}"
write_proxy "${BROKEN}" cargo broken "${ORIG_RUSTUP}"
write_proxy "${BROKEN}" rustup broken "${ORIG_RUSTUP}"

export PATH="${BROKEN}:/usr/bin:/bin"
export CARGO_HOME="${ORIG_CARGO}"
export RUSTUP_HOME="${ORIG_RUSTUP}"
export RUNNER_NAME="linux-rustup-fallback"
export CI_CACHE_ROOT="${WORKDIR}/fallback-cache"
export GITHUB_ENV="${WORKDIR}/fallback.env"
export GITHUB_PATH="${WORKDIR}/fallback.path"
export GITHUB_OUTPUT="${WORKDIR}/fallback.output"
export INPUT_CACHE_ROOT="${CI_CACHE_ROOT}"

run_setup
grep -q 'isolated=true' "${GITHUB_OUTPUT}"
grep -q 'rust_ready=true' "${GITHUB_OUTPUT}"
isolated_bin="${CI_CACHE_ROOT}/linux-rustup-fallback/cargo/bin"
if [ ! -x "${isolated_bin}/rustc" ]; then
  echo "fallback did not install an isolated rustc" >&2
  exit 1
fi
if ! grep -qx "${isolated_bin}" "${GITHUB_PATH}"; then
  echo "fallback did not put the isolated Rust bin on PATH" >&2
  cat "${GITHUB_PATH}" >&2
  exit 1
fi

apply_github_env "${GITHUB_ENV}"
prepend_github_path "${GITHUB_PATH}"
fallback_version="$(rustc --version)"
echo "fallback rustc: ${fallback_version}"
case "${fallback_version}" in
  *1.99.0-stub*)
    echo "fallback left the broken rustup proxy in front of PATH" >&2
    exit 1
    ;;
esac

echo "runner-env Linux rustup proxy self-test passed"
