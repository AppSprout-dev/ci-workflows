"use strict";

const fs = require("node:fs");
const path = require("node:path");
/** @type {(patterns: string[], options?: { dot?: boolean }) => (input: string) => boolean} */
const picomatch = require("picomatch");
const { errorMessage } = require("../../../lib/errors");
const { writeJson } = require("../../../lib/io");
const { loadConfig, loadOverride } = require("./config");
const {
  lineHash,
  readBaseline,
  readGitFile,
  commitExists,
  changedFiles,
  mergeBase,
  sha256,
} = require("./baseline");
const { applyBaseline, evaluateBaselineGrowth } = require("./ratchet");
const { verifyApproval } = require("./approval");
const { ensureTool, runTool, findTsc, commandExists } = require("./tools");
const { parseTy, parseRuff, parseAstGrep, parseTsc } = require("./parse");

/**
 * @typedef {import("./parse").Finding} Finding
 */

/**
 * @param {string} value
 * @param {string} name
 * @param {string[]} allowed
 * @param {string} fallback
 */
function parseEnum(value, name, allowed, fallback) {
  const text = String(value || "").trim() || fallback;
  if (!allowed.includes(text)) {
    throw new Error(`${name} must be ${allowed.join("|")}; got ${JSON.stringify(value)}`);
  }
  return text;
}

/**
 * @param {string} workdir
 * @param {string[]} patterns
 * @returns {(file: string) => boolean}
 */
function excludeMatcher(workdir, patterns) {
  if (!patterns.length) {
    return () => false;
  }
  const match = picomatch(patterns, { dot: true });
  return (file) => match(file.replace(/\\/g, "/"));
}

/**
 * @param {string} dir
 * @returns {string[]}
 */
function listRuleFiles(dir) {
  if (!fs.existsSync(dir)) {
    throw new Error(`rules path is missing: ${dir}`);
  }
  const stat = fs.statSync(dir);
  if (stat.isFile()) {
    return [dir];
  }
  /** @type {string[]} */
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...listRuleFiles(full));
    } else if (entry.name.endsWith(".yml") || entry.name.endsWith(".yaml")) {
      out.push(full);
    }
  }
  return out.sort();
}

/**
 * @param {string} language
 * @param {string} stage
 * @returns {boolean}
 */
function runFastChecks(language, stage) {
  if (stage === "build") {
    return false;
  }
  return true;
}

/**
 * @param {string} language
 * @param {string} stage
 */
function runBuildChecks(language, stage) {
  if (language !== "csharp" && language !== "rust") {
    return false;
  }
  return stage === "build" || stage === "all";
}

/**
 * @param {{ workdir: string, configPath: string, mode: string, scope: string, stage: string, baseSha: string, local: boolean, token?: string, repo?: string, pullNumber?: string, headSha?: string, owner?: string, apiUrl?: string, fetchImpl?: typeof fetch, reportPath?: string }} options
 */
async function runStaticCheck(options) {
  const workdir = path.resolve(options.workdir || ".");
  const mode = parseEnum(options.mode, "mode", ["enforce", "report"], "enforce");
  const stage = parseEnum(options.stage, "stage", ["auto", "fast", "build", "all"], "auto");
  const resolvedStage = stage === "auto" ? "all" : stage;
  const config = loadConfig(workdir, options.configPath || ".ci/static-check.json");
  const scope = parseEnum(options.scope || config.scope, "scope", ["all", "changed"], config.scope);
  const excluded = excludeMatcher(workdir, config.exclude);
  /** @type {Finding[]} */
  const findings = [];
  /** @type {{ name: string, version: string }[]} */
  const tools = [];

  const languages = Object.keys(config.languages);
  if (!languages.length) {
    throw new Error("static-check found no languages to check");
  }

  for (const language of languages) {
    const lang = /** @type {{ typecheck?: { tool: string, args: string[] } | null, lint?: { tool: string, args: string[] } | null, fast?: { tool: string, args?: string[] } | null, build?: { tool: string, args: string[] } | null, rules?: string[] }} */ (
      config.languages[language]
    );
    if (runFastChecks(language, resolvedStage)) {
      if (lang.typecheck) {
        findings.push(...(await runTypecheck(language, lang.typecheck, workdir, tools)));
      }
      if (lang.lint && lang.lint.tool !== "ast-grep") {
        findings.push(...(await runLint(language, lang.lint, workdir, tools)));
      }
      const wantsAstGrep =
        (lang.lint && lang.lint.tool === "ast-grep") ||
        Boolean(lang.fast) ||
        (Array.isArray(lang.rules) && lang.rules.length > 0);
      if (wantsAstGrep) {
        findings.push(...(await runAstGrep(lang, workdir, tools)));
      }
    }
    if (runBuildChecks(language, resolvedStage) && lang.build) {
      findings.push(...runCompiler(language, lang.build, workdir, tools));
    }
  }

  const visible = findings.filter((item) => !excluded(item.file));
  const hashes = visible.map((item) => lineHash(item, workdir));
  const baselinePath = path.resolve(workdir, config.baseline);
  const baseline = readBaseline(fs.existsSync(baselinePath) ? baselinePath : "");
  const requestedBase = options.baseSha || "";
  const baseSha = mergeBase(workdir, requestedBase);
  const baselineExists = fs.existsSync(baselinePath);
  if (baselineExists && (!baseSha || !commitExists(workdir, baseSha))) {
    throw new Error(
      `static-check cannot read base commit ${requestedBase || "(missing)"}; fetch that commit before checking a repository that already has a baseline`,
    );
  }
  /** @type {{ rule: string, path: string, hash: string, count?: number }[] | null} */
  let baseEntries = null;
  if (baseSha && commitExists(workdir, baseSha)) {
    const baseText = readGitFile(workdir, config.baseline, baseSha);
    if (baseText != null) {
      const parsed = JSON.parse(baseText);
      baseEntries = Array.isArray(parsed.entries) ? parsed.entries : [];
    }
  }
  const changed = new Set(changedFiles(workdir, baseSha));
  const applied = applyBaseline({
    findings: visible,
    hashes,
    baselineEntries: baseline.entries,
    scope,
    changed,
  });

  const override = loadOverride(workdir, config.baselineOverride);
  const currentSha = baselineExists ? sha256(fs.readFileSync(baselinePath)) : "";
  let growth = {
    ok: true,
    added: /** @type {string[]} */ ([]),
    pendingApproval: false,
    message: "no baseline file",
  };
  if (baselineExists) {
    const approval = options.local
      ? { approved: false, reason: "local run" }
      : await verifyApproval({
          token: options.token,
          repo: options.repo,
          pullNumber: options.pullNumber,
          headSha: options.headSha,
          owner: options.owner,
          overrideRel: config.baselineOverride,
          workdir,
          baseSha,
          apiUrl: options.apiUrl,
          fetchImpl: options.fetchImpl,
        });
    growth = evaluateBaselineGrowth({
      current: baseline.entries,
      base: baseEntries,
      override,
      currentBaselineSha256: currentSha,
      approval,
      local: Boolean(options.local),
    });
  }

  const failing = applied.findings.filter((item) => item.fails);
  let result = "pass";
  if (!growth.ok) {
    result = "fail";
  } else if (failing.length) {
    result = "fail";
  }

  const report = {
    schema_version: "1.0.0",
    result,
    mode,
    scope,
    stage: resolvedStage,
    tools,
    findings: applied.findings.map((item) => {
      const finding = /** @type {Finding & { baseline: boolean }} */ (item);
      return {
        tool: finding.tool,
        rule: finding.rule,
        severity: finding.severity,
        file: finding.file,
        line: finding.line,
        column: finding.column,
        message: finding.message,
        baseline: finding.baseline,
      };
    }),
    new_findings: applied.newFindings,
    baseline_findings: applied.baselineFindings,
    baseline_growth: growth,
  };
  const reportPath = path.resolve(workdir, options.reportPath || "static-check.json");
  writeJson(reportPath, report);

  const enforceFail = mode === "enforce" && (failing.length > 0 || !growth.ok);
  return {
    result,
    findings: applied.findings.length,
    newFindings: applied.newFindings,
    baselineFindings: applied.baselineFindings,
    reportPath,
    report,
    enforceFail,
    growth,
  };
}

/**
 * @param {string} language
 * @param {{ tool: string, args: string[] }} spec
 * @param {string} workdir
 * @param {{ name: string, version: string }[]} tools
 * @returns {Promise<Finding[]>}
 */
async function runTypecheck(language, spec, workdir, tools) {
  if (spec.tool === "ty") {
    const tool = await ensureTool("ty");
    tools.push({ name: "ty", version: tool.version });
    const args = ["check", "--output-format", "gitlab", ...(spec.args.filter((item) => item !== "check"))];
    const ran = runTool(tool.path, args, workdir);
    if (ran.error) {
      throw new Error(`ty failed to start: ${errorMessage(ran.error)}`);
    }
    if (ran.status !== 0 && ran.status !== 1) {
      throw new Error(`ty errored: ${ran.stderr || ran.stdout || `exit ${ran.status}`}`);
    }
    return parseTy(ran.stdout, workdir);
  }
  if (spec.tool === "tsc") {
    if (!fs.existsSync(path.join(workdir, "tsconfig.json"))) {
      return [];
    }
    const tsc = findTsc(workdir);
    if (!tsc) {
      throw new Error("missing tool tsc: install the project's TypeScript before running static-check");
    }
    tools.push({ name: "tsc", version: "project" });
    const ran = runTool(tsc.command, [...tsc.prefix, "--noEmit", "--pretty", "false", ...spec.args.filter((item) => item !== "--noEmit")], workdir);
    if (ran.error) {
      throw new Error(`tsc failed to start: ${errorMessage(ran.error)}`);
    }
    const parsed = parseTsc(ran.stdout, ran.stderr, workdir);
    if (ran.status !== 0 && !parsed.length) {
      throw new Error(`tsc errored: ${ran.stderr || ran.stdout || `exit ${ran.status}`}`);
    }
    return parsed;
  }
  throw new Error(`unsupported typecheck tool ${spec.tool} for ${language}`);
}

/**
 * @param {string} language
 * @param {{ tool: string, args: string[] }} spec
 * @param {string} workdir
 * @param {{ name: string, version: string }[]} tools
 * @returns {Promise<Finding[]>}
 */
async function runLint(language, spec, workdir, tools) {
  if (spec.tool === "ruff") {
    const tool = await ensureTool("ruff");
    tools.push({ name: "ruff", version: tool.version });
    const args = ["check", "--output-format", "json", ...(spec.args.filter((item) => item !== "check"))];
    const ran = runTool(tool.path, args, workdir);
    if (ran.error) {
      throw new Error(`ruff failed to start: ${errorMessage(ran.error)}`);
    }
    if (ran.status !== 0 && ran.status !== 1) {
      throw new Error(`ruff errored: ${ran.stderr || ran.stdout || `exit ${ran.status}`}`);
    }
    return parseRuff(ran.stdout || "[]", workdir);
  }
  if (spec.tool === "ast-grep") {
    return runAstGrep({ rules: [] }, workdir, tools);
  }
  throw new Error(`unsupported lint tool ${spec.tool} for ${language}`);
}

/**
 * @param {{ rules?: string[] }} lang
 * @param {string} workdir
 * @param {{ name: string, version: string }[]} tools
 * @returns {Promise<Finding[]>}
 */
async function runAstGrep(lang, workdir, tools) {
  const rules = Array.isArray(lang.rules) ? lang.rules : [];
  if (!rules.length) {
    return [];
  }
  const tool = await ensureTool("ast-grep");
  if (!tools.some((item) => item.name === "ast-grep")) {
    tools.push({ name: "ast-grep", version: tool.version });
  }
  /** @type {Finding[]} */
  const findings = [];
  for (const rulePath of rules) {
    const files = listRuleFiles(path.resolve(workdir, rulePath));
    for (const file of files) {
      const ran = runTool(tool.path, ["scan", "--json", "--rule", file, workdir], workdir);
      if (ran.error) {
        throw new Error(`ast-grep failed to start: ${errorMessage(ran.error)}`);
      }
      if (ran.status !== 0 && ran.status !== 1) {
        throw new Error(`ast-grep errored: ${ran.stderr || ran.stdout || `exit ${ran.status}`}`);
      }
      findings.push(...parseAstGrep(ran.stdout || "[]", workdir));
    }
  }
  return findings;
}

/**
 * @param {string} language
 * @param {{ tool: string, args: string[] }} spec
 * @param {string} workdir
 * @param {{ name: string, version: string }[]} tools
 * @returns {Finding[]}
 */
function runCompiler(language, spec, workdir, tools) {
  if (language === "csharp") {
    if (!commandExists("dotnet")) {
      throw new Error("missing tool dotnet");
    }
    tools.push({ name: "dotnet", version: "path" });
    const ran = runTool("dotnet", spec.args.length ? spec.args : ["build"], workdir);
    if (ran.error) {
      throw new Error(`dotnet failed to start: ${errorMessage(ran.error)}`);
    }
    if (ran.status !== 0) {
      return [
        {
          tool: "dotnet",
          rule: "build",
          severity: "error",
          file: ".",
          line: 1,
          column: 1,
          message: (ran.stdout || ran.stderr || "dotnet build failed").split(/\r?\n/).filter(Boolean).slice(-1)[0],
          baseline: false,
          kind: "type",
        },
      ];
    }
    return [];
  }
  if (language === "rust") {
    if (!commandExists("cargo")) {
      throw new Error("missing tool cargo");
    }
    tools.push({ name: "clippy", version: "path" });
    const ran = runTool("cargo", spec.args.length ? spec.args : ["clippy", "--all-targets", "--", "-D", "warnings"], workdir);
    if (ran.error) {
      throw new Error(`cargo failed to start: ${errorMessage(ran.error)}`);
    }
    if (ran.status !== 0) {
      return [
        {
          tool: "clippy",
          rule: "clippy",
          severity: "error",
          file: ".",
          line: 1,
          column: 1,
          message: (ran.stderr || ran.stdout || "cargo clippy failed").split(/\r?\n/).filter(Boolean).slice(-1)[0],
          baseline: false,
          kind: "type",
        },
      ];
    }
    return [];
  }
  return [];
}

/**
 * @param {unknown} err
 * @param {string} reportPath
 */
function writeErrorReport(err, reportPath) {
  const report = {
    schema_version: "1.0.0",
    result: "error",
    findings: [],
    message: errorMessage(err),
  };
  writeJson(reportPath, report);
  return report;
}

module.exports = { runStaticCheck, writeErrorReport, parseEnum };
