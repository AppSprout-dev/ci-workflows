"use strict";

const { countMap, fingerprintId } = require("./baseline");

/**
 * @typedef {{ rule: string, path: string, hash: string, count?: number }} BaselineEntry
 */

/**
 * @param {{ current: BaselineEntry[], base: BaselineEntry[] | null, override: { fingerprints: string[], baselineSha256: string, reason: string } | null, currentBaselineSha256: string, approval: { approved: boolean, reason: string }, local: boolean }} input
 */
function evaluateBaselineGrowth(input) {
  const currentCounts = countMap(input.current);
  const baseCounts = input.base == null ? new Map() : countMap(input.base);
  /** @type {string[]} */
  const added = [];
  for (const [key, count] of currentCounts.entries()) {
    const previous = baseCounts.get(key) || 0;
    if (count > previous) {
      const [rule, file, hash] = key.split("\0");
      added.push(fingerprintId(rule, file, hash));
    }
  }

  if (!added.length) {
    return { ok: true, added, pendingApproval: false, message: "baseline did not grow" };
  }

  const firstBaseline = input.base == null || input.base.length === 0;
  if (!input.override) {
    return {
      ok: false,
      added,
      pendingApproval: false,
      message: firstBaseline
        ? "initial baseline requires an override that names the baseline SHA-256"
        : "baseline grew without an approved override",
    };
  }

  if (firstBaseline) {
    if (!input.override.baselineSha256 || input.override.baselineSha256 !== input.currentBaselineSha256) {
      return {
        ok: false,
        added,
        pendingApproval: false,
        message: "initial baseline override must name the SHA-256 of the baseline file",
      };
    }
  } else {
    const listed = new Set(input.override.fingerprints);
    const missing = added.filter((item) => !listed.has(item));
    if (missing.length) {
      return {
        ok: false,
        added,
        pendingApproval: false,
        message: "baseline override does not list every added fingerprint",
      };
    }
  }

  if (input.local) {
    return {
      ok: true,
      added,
      pendingApproval: true,
      message: `baseline override still needs approval: ${input.override.reason}`,
    };
  }

  if (!input.approval.approved) {
    return {
      ok: false,
      added,
      pendingApproval: false,
      message: `baseline override is not approved: ${input.approval.reason}`,
    };
  }

  return {
    ok: true,
    added,
    pendingApproval: false,
    message: `baseline growth approved: ${input.override.reason}`,
  };
}

/**
 * @param {{ findings: { tool?: string, rule: string, severity?: string, file: string, line?: number, column?: number, message?: string, kind: string }[], hashes: string[], baselineEntries: BaselineEntry[], scope: string, changed: Set<string> }} input
 */
function applyBaseline(input) {
  const remaining = countMap(input.baselineEntries);
  let baselineFindings = 0;
  let newFindings = 0;
  const findings = input.findings.map((finding, index) => {
    const hash = input.hashes[index];
    const key = `${finding.rule}\0${finding.file}\0${hash}`;
    const available = remaining.get(key) || 0;
    const inBaseline = available > 0;
    if (inBaseline) {
      remaining.set(key, available - 1);
      baselineFindings += 1;
    }
    const unchangedLint =
      input.scope === "changed" &&
      finding.kind !== "type" &&
      input.changed.size > 0 &&
      !input.changed.has(finding.file);
    const countsAsNew = !inBaseline && !unchangedLint;
    if (countsAsNew) {
      newFindings += 1;
    }
    return { ...finding, baseline: inBaseline, fails: countsAsNew, hash };
  });
  return { findings, baselineFindings, newFindings };
}

module.exports = { evaluateBaselineGrowth, applyBaseline };
