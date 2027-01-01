"use strict";

const ACTIONLINT_VERSION = "1.7.12";
const SHELLCHECK_VERSION = "0.10.0";

/**
 * @param {string} machine
 * @returns {"amd64" | "arm64"}
 */
function linuxReleaseArch(machine) {
  const value = String(machine || "").trim().toLowerCase();
  if (value === "x86_64" || value === "amd64") {
    return "amd64";
  }
  if (value === "aarch64" || value === "arm64") {
    return "arm64";
  }
  throw new Error(`unsupported Linux architecture for downloaded binaries: ${JSON.stringify(machine)}`);
}

/**
 * @param {string} machine
 * @returns {{ version: string, arch: string, file: string, url: string }}
 */
function actionlintAsset(machine) {
  const arch = linuxReleaseArch(machine);
  const file = `actionlint_${ACTIONLINT_VERSION}_linux_${arch}.tar.gz`;
  return {
    version: ACTIONLINT_VERSION,
    arch,
    file,
    url: `https://github.com/rhysd/actionlint/releases/download/v${ACTIONLINT_VERSION}/${file}`,
  };
}

/**
 * @param {string} machine
 * @returns {{ version: string, arch: string, file: string, url: string }}
 */
function shellcheckAsset(machine) {
  const arch = linuxReleaseArch(machine);
  const shellcheckArch = arch === "arm64" ? "aarch64" : "x86_64";
  const file = `shellcheck-v${SHELLCHECK_VERSION}.linux.${shellcheckArch}.tar.xz`;
  return {
    version: SHELLCHECK_VERSION,
    arch,
    file,
    url: `https://github.com/koalaman/shellcheck/releases/download/v${SHELLCHECK_VERSION}/${file}`,
  };
}

module.exports = {
  ACTIONLINT_VERSION,
  SHELLCHECK_VERSION,
  linuxReleaseArch,
  actionlintAsset,
  shellcheckAsset,
};
