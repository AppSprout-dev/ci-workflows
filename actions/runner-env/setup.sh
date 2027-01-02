#!/usr/bin/env bash
# Per-runner cache isolation for Linux (and other Unix) GitHub Actions runners.
set -euo pipefail

parse_bool() {
  local name="$1"
  local raw="${2:-}"
  local text
  text="$(printf '%s' "${raw}" | tr '[:upper:]' '[:lower:]' | sed 's/^[[:space:]]*//;s/[[:space:]]*$//')"
  case "${text}" in
    ""|0|false|no|off) printf '0'; return 0 ;;
    1|true|yes|on) printf '1'; return 0 ;;
    *)
      echo "runner-env: ${name} must be true or false (aliases 1/yes/on and 0/no/off); got '${raw}'" >&2
      exit 1
      ;;
  esac
}

want_rust="$(parse_bool rust "${INPUT_RUST:-false}")"
want_python="$(parse_bool python-uv "${INPUT_PYTHON_UV:-false}")"
want_node="$(parse_bool node "${INPUT_NODE:-false}")"
want_dotnet="$(parse_bool dotnet "${INPUT_DOTNET:-false}")"

python_version="${INPUT_PYTHON_VERSION:-3.12}"
dotnet_channel="${INPUT_DOTNET_CHANNEL:-8.0}"
rust_components="${INPUT_RUST_COMPONENTS:-}"
force_isolation="$(parse_bool force-isolation "${INPUT_FORCE_ISOLATION:-false}")"
max_workers="${INPUT_MAX_WORKERS:-}"
cache_max_gb="${INPUT_CACHE_MAX_GB:-30}"
want_slot="${want_rust}"
if [ -n "${INPUT_CARGO_SLOT:-}" ] && [ "${INPUT_CARGO_SLOT}" != "auto" ]; then
  want_slot="$(parse_bool cargo-slot "${INPUT_CARGO_SLOT}")"
fi
skip_maintenance="$(parse_bool skip-cache-maintenance "${INPUT_SKIP_CACHE_MAINTENANCE:-false}")"

if [ -n "${max_workers}" ]; then
  if ! [[ "${max_workers}" =~ ^[1-9][0-9]*$ ]]; then
    echo "runner-env: max-workers must be empty or an integer >= 1; got '${max_workers}'" >&2
    exit 1
  fi
fi
if ! [[ "${cache_max_gb}" =~ ^[1-9][0-9]*$ ]]; then
  echo "runner-env: cache-max-gb must be an integer >= 1; got '${cache_max_gb}'" >&2
  exit 1
fi

apply_worker_cap() {
  if [ -z "${max_workers}" ]; then
    return 0
  fi
  append_env CARGO_BUILD_JOBS "${max_workers}"
  append_env RUST_TEST_THREADS "${max_workers}"
  append_env PYTEST_XDIST_AUTO_NUM_WORKERS "${max_workers}"
  append_env DOTNET_PROCESSOR_COUNT "${max_workers}"
  printf 'runner-env: max-workers=%s (CARGO_BUILD_JOBS, RUST_TEST_THREADS, PYTEST_XDIST_AUTO_NUM_WORKERS, DOTNET_PROCESSOR_COUNT)\n' "${max_workers}"
}

is_fork_pr() {
  if [ "${GITHUB_EVENT_NAME:-}" != "pull_request" ]; then
    return 1
  fi
  if [ "${CI_FORK_PR:-}" = "true" ]; then
    return 0
  fi
  if [ -n "${GITHUB_HEAD_REF_REPO:-}" ] && [ -n "${GITHUB_REPOSITORY:-}" ] && [ "${GITHUB_HEAD_REF_REPO}" != "${GITHUB_REPOSITORY}" ]; then
    return 0
  fi
  return 1
}

append_env() {
  local key="$1"
  local value="$2"
  export "${key}=${value}"
  if [ -n "${GITHUB_ENV:-}" ]; then
    printf '%s=%s\n' "${key}" "${value}" >> "${GITHUB_ENV}"
  fi
}

append_path() {
  local dir="$1"
  case ":${PATH:-}:" in
    *":${dir}:"*) ;;
    *) export PATH="${dir}:${PATH:-}" ;;
  esac
  if [ -n "${GITHUB_PATH:-}" ]; then
    printf '%s\n' "${dir}" >> "${GITHUB_PATH}"
  fi
}

write_output() {
  local key="$1"
  local value="$2"
  if [ -n "${GITHUB_OUTPUT:-}" ]; then
    printf '%s=%s\n' "${key}" "${value}" >> "${GITHUB_OUTPUT}"
  fi
}

have_cmd() {
  command -v "$1" >/dev/null 2>&1
}

same_path() {
  local left="$1"
  local right="$2"
  local left_real right_real
  [ -n "${left}" ] && [ -n "${right}" ] || return 1
  left_real="$(readlink -f "${left}" 2>/dev/null || printf '%s' "${left}")"
  right_real="$(readlink -f "${right}" 2>/dev/null || printf '%s' "${right}")"
  [ "${left_real}" = "${right_real}" ]
}

# True when rustc and cargo on PATH actually run in the current environment.
# rustup proxies can exist on PATH and still fail after RUSTUP_HOME is remapped.
rust_usable_on_path() {
  have_cmd rustc && have_cmd cargo || return 1
  rustc --version >/dev/null 2>&1 || return 1
  cargo --version >/dev/null 2>&1 || return 1
  if [ -n "${rust_components}" ]; then
    local component
    IFS=',' read -r -a components <<< "${rust_components}"
    for component in "${components[@]}"; do
      component="$(printf '%s' "${component}" | tr -d '[:space:]')"
      [ -z "${component}" ] && continue
      if [ "${component}" = "clippy" ]; then
        cargo clippy --version >/dev/null 2>&1 || return 1
      elif have_cmd rustup; then
        rustup component list --installed 2>/dev/null | grep -q "^${component}" || return 1
      fi
    done
  fi
  return 0
}

# GitHub-hosted runners are ephemeral and already isolated per job.
# Leave the environment alone so callers can use actions/cache.
runner_env="${RUNNER_ENVIRONMENT:-}"
if [ "${force_isolation}" -eq 0 ] && [ "${runner_env}" = "github-hosted" ]; then
  rust_ready="false"
  python_ready="false"
  node_ready="false"
  dotnet_ready="false"
  if [ "${want_rust}" -eq 0 ] || { have_cmd rustc && have_cmd cargo; }; then
    rust_ready="true"
  fi
  if [ "${want_python}" -eq 0 ] || have_cmd uv || have_cmd python3 || have_cmd python; then
    python_ready="true"
  fi
  if [ "${want_node}" -eq 0 ] || have_cmd node; then
    node_ready="true"
  fi
  if [ "${want_dotnet}" -eq 0 ] || have_cmd dotnet; then
    dotnet_ready="true"
  fi
  apply_worker_cap
  write_output isolated "false"
  write_output warm "false"
  write_output runner_key ""
  write_output cache_root ""
  write_output local_cache "false"
  write_output github_cache "true"
  write_output cache_slot ""
  write_output rust_ready "${rust_ready}"
  write_output python_ready "${python_ready}"
  write_output node_ready "${node_ready}"
  write_output dotnet_ready "${dotnet_ready}"
  write_output installs_skipped "true"
  printf 'runner-env: GitHub-hosted no-op (use actions/cache). rust_ready=%s python_ready=%s node_ready=%s dotnet_ready=%s\n' \
    "${rust_ready}" "${python_ready}" "${node_ready}" "${dotnet_ready}"
  exit 0
fi

raw_runner="${RUNNER_NAME:-local-runner}"
runner_key="$(printf '%s' "${raw_runner}" | tr -cs 'A-Za-z0-9._-' '_' | sed 's/^_*//;s/_*$//')"
if [ -z "${runner_key}" ] || [ "${runner_key}" = "." ] || [ "${runner_key}" = ".." ]; then
  runner_key="runner"
fi

if [ -n "${INPUT_CACHE_ROOT:-}" ]; then
  base_cache_root="${INPUT_CACHE_ROOT}"
else
  base_cache_root="${CI_CACHE_ROOT:-${HOME}/.ci-cache}"
fi
cache_root="${base_cache_root}/${runner_key}"
mkdir -p "${cache_root}"
# shellcheck source=actions/runner-env/local-cache.sh
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/local-cache.sh"
lock_file="${cache_root}/.setup.lock"
exec 9>"${lock_file}"
arm_cache_lock_traps
wait_for_setup_lock 9

# An unset bound inherits the one last enforced on this runner.
if [ -z "${INPUT_CACHE_MAX_GB:-}" ] && read_cache_size "${cache_root}" && [ "${RECORDED_BUDGET}" -ge 1073741824 ]; then
  cache_max_gb="$((RECORDED_BUDGET / 1073741824))"
fi

fork_scratch=""
cache_slot=""
held_slot=""
if [ -n "${CI_CACHE_SLOT:-}" ] && [ "${CI_RUNNER_CACHE_ROOT:-}" = "${cache_root}" ] &&
  [ -n "${CI_CACHE_CLAIM_TOKEN:-}" ] && [ "$(claim_token_for_slot "${cache_root}" "${CI_CACHE_SLOT}")" = "${CI_CACHE_CLAIM_TOKEN}" ]; then
  held_slot="${CI_CACHE_SLOT}"
fi
if is_fork_pr; then
  fork_scratch="${cache_root}/untrusted/${GITHUB_RUN_ID:-local}-${GITHUB_JOB:-job}"
  if [ -e "${fork_scratch}" ]; then
    fork_scratch="${fork_scratch}-$(new_claim_token | cut -c1-12)"
  fi
  mkdir -p "${fork_scratch}"
  write_scratch_owner "${fork_scratch}"
  printf 'runner-env: fork pull request uses scratch cache %s and does not write the trusted runner cache\n' "${fork_scratch}"
else
  if [ "${skip_maintenance}" -eq 0 ]; then
    prepare_local_cache "${cache_root}" "${cache_max_gb}"
  fi
  if [ -n "${held_slot}" ]; then
    cache_slot="${held_slot}"
  elif [ "${want_slot}" -eq 1 ]; then
    cache_slot="$(claim_target_slot "${cache_root}")"
  else
    printf 'runner-env: no Cargo target slot claimed; set rust or cargo-slot to true to claim one\n'
  fi
fi

lockfile_key() {
  local files=(
    uv.lock poetry.lock Pipfile.lock requirements.txt
  )
  local found=0
  local file
  for file in "${files[@]}"; do
    if [ -f "${GITHUB_WORKSPACE:-.}/${file}" ] || [ -f "${file}" ]; then
      found=1
    fi
  done
  if [ "${found}" -eq 0 ]; then
    printf 'nolock'
    return 0
  fi
  {
    for file in "${files[@]}"; do
      if [ -f "${GITHUB_WORKSPACE:-.}/${file}" ]; then
        printf '%s ' "${file}"
        sha256sum < "${GITHUB_WORKSPACE:-.}/${file}"
      elif [ -f "${file}" ]; then
        printf '%s ' "${file}"
        sha256sum < "${file}"
      fi
    done
    printf 'python=%s\n' "${python_version}"
  } | sha256sum | awk '{print substr($1,1,16)}'
}

# Save and probe the runner's original Rust homes before this script overwrites
# them. A plain assignment updates an exported CARGO_HOME/RUSTUP_HOME, and
# rustup proxies then fail even though rustc is still on PATH.
orig_rustup_home="${RUSTUP_HOME-}"
orig_rustup_home_set=0
if [ -n "${RUSTUP_HOME+x}" ]; then
  orig_rustup_home_set=1
fi
orig_rust_usable=0
if { [ "${want_rust}" -eq 1 ] || [ "${want_slot}" -eq 0 ]; } && rust_usable_on_path; then
  orig_rust_usable=1
  printf 'runner-env: existing Rust is usable with the runner original environment\n'
fi

if [ -n "${fork_scratch}" ]; then
  CARGO_HOME="${fork_scratch}/cargo"
  CARGO_TARGET_DIR="${fork_scratch}/target"
  UV_CACHE_DIR="${fork_scratch}/uv-cache"
  PIP_CACHE_DIR="${fork_scratch}/pip"
else
  CARGO_HOME="${cache_root}/cargo"
  if [ -z "${cache_slot}" ]; then
    CARGO_TARGET_DIR=""
  elif [ "${cache_slot}" = "0" ]; then
    CARGO_TARGET_DIR="${cache_root}/target"
  elif [[ "${cache_slot}" =~ ^[1-3]$ ]]; then
    CARGO_TARGET_DIR="${cache_root}/target-slot-${cache_slot}"
  else
    CARGO_TARGET_DIR="${cache_root}/target-${cache_slot}"
  fi
  UV_CACHE_DIR="${cache_root}/uv-cache"
  PIP_CACHE_DIR="${cache_root}/pip"
fi
if [ -n "${fork_scratch}" ]; then
  tool_root="${fork_scratch}"
else
  tool_root="${cache_root}"
fi
RUSTUP_HOME="${tool_root}/rustup"
venv_key="$(lockfile_key)"
UV_PROJECT_ENVIRONMENT="${tool_root}/venv-${venv_key}-py${python_version}"
UV_TOOL_DIR="${tool_root}/uv-tools"
UV_TOOL_BIN_DIR="${tool_root}/uv-bin"
UV_PYTHON_INSTALL_DIR="${tool_root}/uv-python"
NPM_CONFIG_CACHE="${tool_root}/npm"
YARN_CACHE_FOLDER="${tool_root}/yarn"
PNPM_STORE_DIR="${tool_root}/pnpm"
NUGET_PACKAGES="${tool_root}/nuget"
NUGET_HTTP_CACHE_PATH="${tool_root}/nuget-http"
DOTNET_CLI_HOME="${tool_root}/dotnet-home"
NODE_HOME="${tool_root}/node"
DOTNET_HOME="${tool_root}/dotnet"

mkdir -p \
  "${cache_root}" \
  "${CARGO_HOME}" \
  "${RUSTUP_HOME}" \
  "${UV_CACHE_DIR}" \
  "${UV_TOOL_DIR}" \
  "${UV_TOOL_BIN_DIR}" \
  "${UV_PYTHON_INSTALL_DIR}" \
  "${PIP_CACHE_DIR}" \
  "${UV_PROJECT_ENVIRONMENT}" \
  "${NPM_CONFIG_CACHE}" \
  "${YARN_CACHE_FOLDER}" \
  "${PNPM_STORE_DIR}" \
  "${NUGET_PACKAGES}" \
  "${NUGET_HTTP_CACHE_PATH}" \
  "${DOTNET_CLI_HOME}" \
  "${NODE_HOME}" \
  "${DOTNET_HOME}"
if [ -n "${CARGO_TARGET_DIR}" ]; then
  mkdir -p "${CARGO_TARGET_DIR}"
fi
# Marks the virtualenv as in use for eviction.
touch "${UV_PROJECT_ENVIRONMENT}"

exported_cache_root="${cache_root}"
exported_cache_base="${base_cache_root}"
if [ -n "${fork_scratch}" ]; then
  exported_cache_root="${fork_scratch}"
  exported_cache_base="${fork_scratch}"
  cache_slot="fork"
fi
append_env CI_CACHE_ROOT "${exported_cache_base}"
append_env CI_RUNNER_KEY "${runner_key}"
append_env CI_RUNNER_CACHE_ROOT "${exported_cache_root}"
append_env CI_CACHE_SLOT "${cache_slot}"
claim_token=""
if [ -z "${fork_scratch}" ]; then
  claim_token="$(claim_token_for_slot "${cache_root}" "${cache_slot}")"
fi
append_env CI_CACHE_CLAIM_TOKEN "${claim_token}"
write_output cache_claim_token "${claim_token}"
append_env CI_CACHE_MAX_GB "${cache_max_gb}"
append_env CI_CACHE_MAINT_ID "$(new_claim_token)"
if [ "${skip_maintenance}" -eq 1 ]; then
  append_env CI_CACHE_SKIP_MAINTENANCE "true"
else
  append_env CI_CACHE_SKIP_MAINTENANCE "false"
fi
append_env CI_LOCAL_CACHE "true"
write_output cache_root "${exported_cache_root}"
write_output cache_slot "${cache_slot}"
write_output isolated "true"
apply_worker_cap
append_env CARGO_HOME "${CARGO_HOME}"
if [ -n "${CARGO_TARGET_DIR}" ]; then
  append_env CARGO_TARGET_DIR "${CARGO_TARGET_DIR}"
fi
append_env UV_CACHE_DIR "${UV_CACHE_DIR}"
append_env UV_PROJECT_ENVIRONMENT "${UV_PROJECT_ENVIRONMENT}"
append_env UV_TOOL_DIR "${UV_TOOL_DIR}"
append_env UV_TOOL_BIN_DIR "${UV_TOOL_BIN_DIR}"
append_env UV_PYTHON_INSTALL_DIR "${UV_PYTHON_INSTALL_DIR}"
append_env PIP_CACHE_DIR "${PIP_CACHE_DIR}"
append_env NPM_CONFIG_CACHE "${NPM_CONFIG_CACHE}"
append_env npm_config_cache "${NPM_CONFIG_CACHE}"
append_env YARN_CACHE_FOLDER "${YARN_CACHE_FOLDER}"
append_env PNPM_STORE_DIR "${PNPM_STORE_DIR}"
append_env NUGET_PACKAGES "${NUGET_PACKAGES}"
append_env NUGET_HTTP_CACHE_PATH "${NUGET_HTTP_CACHE_PATH}"
append_env DOTNET_CLI_HOME "${DOTNET_CLI_HOME}"
append_env DOTNET_SKIP_FIRST_TIME_EXPERIENCE "1"
append_env DOTNET_NOLOGO "1"
append_env DOTNET_CLI_TELEMETRY_OPTOUT "1"

# Record PATH toolchains before any isolated bin is prepended. An existing
# command is reused only when it still runs. runner-env never installs over it.
path_had_rust=0
path_had_uv=0
path_had_node=0
path_had_dotnet=0
if [ "${orig_rust_usable}" -eq 1 ]; then
  # Keep the original RUSTUP_HOME so rustup proxies still resolve. CARGO_HOME
  # stays isolated for the per-runner registry and git checkouts.
  if [ "${orig_rustup_home_set}" -eq 1 ]; then
    export RUSTUP_HOME="${orig_rustup_home}"
  else
    unset RUSTUP_HOME
  fi
fi
if [ "${orig_rust_usable}" -eq 1 ] && rust_usable_on_path; then
  path_had_rust=1
  printf 'runner-env: reusing existing Rust on PATH\n'
else
  # Existing rustup proxies are not usable once isolation remaps their homes,
  # or Rust was never usable. Fall back to the isolated toolchain.
  append_env RUSTUP_HOME "${tool_root}/rustup"
fi
have_cmd uv && path_had_uv=1
have_cmd node && path_had_node=1
have_cmd dotnet && path_had_dotnet=1
path_dotnet_source=""
path_dotnet_version=""
if [ "${path_had_dotnet}" -eq 1 ]; then
  path_dotnet_source="$(command -v dotnet)"
  path_dotnet_version="$(dotnet --version 2>/dev/null || true)"
  printf 'runner-env: reusing existing dotnet on PATH (%s, version %s)\n' \
    "${path_dotnet_source}" "${path_dotnet_version}"
fi

stamp_file="${tool_root}/.runner-env-stamp"
warm="false"
if [ -f "${stamp_file}" ]; then
  warm="true"
fi

installs_done=0

rust_bin() {
  printf '%s' "${CARGO_HOME}/bin/$1"
}

rust_ready_now() {
  if [ "${path_had_rust}" -eq 1 ]; then
    rust_usable_on_path || return 1
    return 0
  fi
  local rustup_bin cargo_bin rustc_bin
  rustup_bin="$(rust_bin rustup)"
  cargo_bin="$(rust_bin cargo)"
  rustc_bin="$(rust_bin rustc)"
  [ -x "${rustup_bin}" ] && [ -x "${cargo_bin}" ] && [ -x "${rustc_bin}" ] || return 1
  "${rustup_bin}" --version >/dev/null 2>&1 || return 1
  "${rustc_bin}" --version >/dev/null 2>&1 || return 1
  "${cargo_bin}" --version >/dev/null 2>&1 || return 1
  if [ -n "${rust_components}" ]; then
    local component
    IFS=',' read -r -a components <<< "${rust_components}"
    for component in "${components[@]}"; do
      component="$(printf '%s' "${component}" | tr -d '[:space:]')"
      [ -z "${component}" ] && continue
      if [ "${component}" = "clippy" ]; then
        [ -x "$(rust_bin cargo-clippy)" ] || return 1
        "${cargo_bin}" clippy --version >/dev/null 2>&1 || return 1
      else
        "${rustup_bin}" component list --installed 2>/dev/null | grep -q "^${component}" || return 1
      fi
    done
  fi
  return 0
}

python_ready_now() {
  if [ "${path_had_uv}" -eq 1 ] && uv --version >/dev/null 2>&1; then
    return 0
  fi
  local uv_bin="${UV_TOOL_BIN_DIR}/uv"
  if [ -x "${uv_bin}" ] && "${uv_bin}" --version >/dev/null 2>&1; then
    return 0
  fi
  return 1
}

node_ready_now() {
  if [ "${path_had_node}" -eq 1 ] && node --version >/dev/null 2>&1; then
    return 0
  fi
  if [ -x "${NODE_HOME}/bin/node" ] && "${NODE_HOME}/bin/node" --version >/dev/null 2>&1; then
    return 0
  fi
  return 1
}

dotnet_ready_now() {
  if [ "${path_had_dotnet}" -eq 1 ] && dotnet --version >/dev/null 2>&1; then
    return 0
  fi
  if [ -x "${DOTNET_HOME}/dotnet" ] && "${DOTNET_HOME}/dotnet" --version >/dev/null 2>&1; then
    return 0
  fi
  return 1
}

install_rust() {
  printf 'runner-env: bootstrapping Rust into %s\n' "${CARGO_HOME}"
  curl --proto '=https' --tlsv1.2 -fsSL https://sh.rustup.rs \
    | sh -s -- --no-modify-path --default-toolchain stable --profile minimal -y
  if [ -n "${rust_components}" ]; then
    local component
    IFS=',' read -r -a components <<< "${rust_components}"
    for component in "${components[@]}"; do
      component="$(printf '%s' "${component}" | tr -d '[:space:]')"
      [ -z "${component}" ] && continue
      "${CARGO_HOME}/bin/rustup" component add "${component}"
    done
  fi
  installs_done=1
}

install_uv() {
  printf 'runner-env: bootstrapping uv into %s\n' "${UV_TOOL_BIN_DIR}"
  curl -LsSf https://astral.sh/uv/install.sh | env UV_INSTALL_DIR="${UV_TOOL_BIN_DIR}" UV_NO_MODIFY_PATH=1 sh
  if [ ! -x "${UV_TOOL_BIN_DIR}/uv" ]; then
    echo "runner-env: uv install did not produce ${UV_TOOL_BIN_DIR}/uv" >&2
    exit 1
  fi
  "${UV_TOOL_BIN_DIR}/uv" python install "${python_version}"
  installs_done=1
}

install_node() {
  printf 'runner-env: bootstrapping Node into %s\n' "${NODE_HOME}"
  local arch node_arch version tmp
  arch="$(uname -m)"
  case "${arch}" in
    x86_64|amd64) node_arch="x64" ;;
    aarch64|arm64) node_arch="arm64" ;;
    *)
      echo "runner-env: unsupported architecture for Node bootstrap: ${arch}" >&2
      exit 1
      ;;
  esac
  version="${INPUT_NODE_VERSION:-v22.14.0}"
  tmp="$(mktemp -d)"
  curl -fsSL "https://nodejs.org/dist/${version}/node-${version}-linux-${node_arch}.tar.xz" -o "${tmp}/node.tar.xz"
  tar -xJf "${tmp}/node.tar.xz" -C "${tmp}"
  rm -rf "${NODE_HOME}"
  mv "${tmp}/node-${version}-linux-${node_arch}" "${NODE_HOME}"
  rm -rf "${tmp}"
  installs_done=1
}

dotnet_installed=0

install_dotnet() {
  if [ "${path_had_dotnet}" -eq 1 ]; then
    echo "runner-env: refusing to install .NET because dotnet is already on PATH" >&2
    exit 1
  fi
  if [ -z "${dotnet_channel}" ]; then
    echo "runner-env: dotnet is missing and dotnet-channel is empty" >&2
    exit 1
  fi
  printf 'runner-env: bootstrapping .NET SDK channel %s into %s\n' "${dotnet_channel}" "${DOTNET_HOME}"
  local tmp
  tmp="$(mktemp)"
  curl -fsSL https://dot.net/v1/dotnet-install.sh -o "${tmp}"
  bash "${tmp}" --channel "${dotnet_channel}" --install-dir "${DOTNET_HOME}" --no-path
  rm -f "${tmp}"
  installs_done=1
  dotnet_installed=1
}

if [ "${want_rust}" -eq 1 ] && ! rust_ready_now; then
  install_rust
fi
if [ "${want_python}" -eq 1 ] && ! python_ready_now; then
  install_uv
fi
if [ "${want_node}" -eq 1 ] && ! node_ready_now; then
  install_node
fi
if [ "${want_dotnet}" -eq 1 ] && ! dotnet_ready_now; then
  install_dotnet
fi

# Prepend isolated toolchain bins only when PATH did not already provide them.
if [ "${want_rust}" -eq 1 ] && [ "${path_had_rust}" -eq 0 ]; then
  append_path "${CARGO_HOME}/bin"
fi
if [ "${want_python}" -eq 1 ] && [ "${path_had_uv}" -eq 0 ]; then
  append_path "${UV_TOOL_BIN_DIR}"
fi
if [ "${want_node}" -eq 1 ] && [ "${path_had_node}" -eq 0 ]; then
  append_path "${NODE_HOME}/bin"
fi
if [ "${want_dotnet}" -eq 1 ] && [ "${path_had_dotnet}" -eq 0 ]; then
  append_path "${DOTNET_HOME}"
fi

# Fail only when this invocation would replace an SDK that was already on PATH.
# A later call in the same job may see this runner's own isolated dotnet, and a
# job that did not request .NET must not fail just because an isolated SDK exists.
if [ "${want_dotnet}" -eq 1 ] && [ "${path_had_dotnet}" -eq 1 ]; then
  isolated_dotnet="${DOTNET_HOME}/dotnet"
  if same_path "${path_dotnet_source}" "${isolated_dotnet}"; then
    printf 'runner-env: reusing this runner isolated dotnet (%s)\n' "${path_dotnet_source}"
  else
    after_source="$(command -v dotnet || true)"
    after_version="$(dotnet --version 2>/dev/null || true)"
    if [ -n "${path_dotnet_source}" ] && [ -n "${after_source}" ] && ! same_path "${after_source}" "${path_dotnet_source}"; then
      echo "runner-env: existing dotnet was replaced (${path_dotnet_source} -> ${after_source})" >&2
      exit 1
    fi
    if [ -n "${path_dotnet_version}" ] && [ -n "${after_version}" ] && [ "${after_version}" != "${path_dotnet_version}" ]; then
      echo "runner-env: existing dotnet version changed (${path_dotnet_version} -> ${after_version})" >&2
      exit 1
    fi
    if [ "${dotnet_installed}" -eq 1 ]; then
      echo "runner-env: isolated SDK was installed even though dotnet was already on PATH" >&2
      exit 1
    fi
  fi
fi

rust_ready="true"
python_ready="true"
node_ready="true"
dotnet_ready="true"
if [ "${want_rust}" -eq 1 ]; then
  if rust_ready_now; then rust_ready="true"; else rust_ready="false"; fi
fi
if [ "${want_python}" -eq 1 ]; then
  if python_ready_now; then python_ready="true"; else python_ready="false"; fi
fi
if [ "${want_node}" -eq 1 ]; then
  if node_ready_now; then node_ready="true"; else node_ready="false"; fi
fi
if [ "${want_dotnet}" -eq 1 ]; then
  if dotnet_ready_now; then dotnet_ready="true"; else dotnet_ready="false"; fi
fi

if [ "${want_rust}" -eq 1 ] && [ "${rust_ready}" != "true" ]; then
  echo "runner-env: Rust was requested but is not ready" >&2
  exit 1
fi
if [ "${want_python}" -eq 1 ] && [ "${python_ready}" != "true" ]; then
  echo "runner-env: python-uv was requested but is not ready" >&2
  exit 1
fi
if [ "${want_node}" -eq 1 ] && [ "${node_ready}" != "true" ]; then
  echo "runner-env: Node was requested but is not ready" >&2
  exit 1
fi
if [ "${want_dotnet}" -eq 1 ] && [ "${dotnet_ready}" != "true" ]; then
  echo "runner-env: dotnet was requested but is not ready" >&2
  exit 1
fi

installs_skipped="false"
if [ "${installs_done}" -eq 0 ]; then
  installs_skipped="true"
fi
if [ "${warm}" = "true" ] && [ "${installs_skipped}" != "true" ]; then
  warm="false"
fi

{
  printf 'runner_key=%s\n' "${runner_key}"
  printf 'cache_root=%s\n' "${exported_cache_root}"
  printf 'rust=%s\n' "${want_rust}"
  printf 'python_uv=%s\n' "${want_python}"
  printf 'node=%s\n' "${want_node}"
  printf 'dotnet=%s\n' "${want_dotnet}"
} > "${stamp_file}"

write_output isolated "true"
write_output warm "${warm}"
write_output runner_key "${runner_key}"
write_output cache_root "${exported_cache_root}"
write_output local_cache "true"
write_output github_cache "false"
write_output cache_slot "${cache_slot}"
write_output rust_ready "${rust_ready}"
write_output python_ready "${python_ready}"
write_output node_ready "${node_ready}"
write_output dotnet_ready "${dotnet_ready}"
write_output installs_skipped "${installs_skipped}"

printf 'runner-env runner_key=%s cache_root=%s isolated=true warm=%s installs_skipped=%s rust_ready=%s python_ready=%s node_ready=%s dotnet_ready=%s\n' \
  "${runner_key}" "${exported_cache_root}" "${warm}" "${installs_skipped}" \
  "${rust_ready}" "${python_ready}" "${node_ready}" "${dotnet_ready}"
