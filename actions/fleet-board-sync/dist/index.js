/******/ (() => { // webpackBootstrap
/******/ 	"use strict";
/******/ 	var __webpack_modules__ = ({

/***/ 183
(module, __unused_webpack_exports, __nccwpck_require__) {



const fs = __nccwpck_require__(24);
const core = __nccwpck_require__(536);
const { errorMessage } = __nccwpck_require__(357);
const { parseBoolean } = __nccwpck_require__(844);
const {
  MISSING_CONFIG_MESSAGE,
  MISSING_TOKEN_MESSAGE,
  parseBoardConfig,
  parseSkipList,
  parseWorkstreamMap,
  syncFleetBoard,
} = __nccwpck_require__(349);

/**
 * @param {unknown} value
 * @returns {string}
 */
function textOf(value) {
  return value == null ? "" : String(value).trim();
}

/**
 * @param {string[]} argv
 * @returns {Record<string, string>}
 */
function parseArgs(argv) {
  /** @type {Record<string, string>} */
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      out.help = "true";
      continue;
    }
    if (arg === "--dry-run") {
      out["dry-run"] = "true";
      continue;
    }
    if (arg === "--auto-add") {
      out["auto-add"] = "true";
      continue;
    }
    if (!arg.startsWith("--")) {
      throw new Error(`unexpected argument ${arg}`);
    }
    const key = arg.slice(2);
    const value = argv[i + 1];
    if (!value || value.startsWith("--")) {
      throw new Error(`missing value for --${key}`);
    }
    out[key] = value;
    i += 1;
  }
  return out;
}

/**
 * @param {string} eventPath
 * @returns {{ owner: string, repo: string, number: number, action: string, removedLabel: string } | null}
 */
function targetFromEvent(eventPath) {
  if (!eventPath || !fs.existsSync(eventPath)) {
    return null;
  }
  const payload = JSON.parse(fs.readFileSync(eventPath, "utf8"));
  const repository = payload.repository || {};
  const fullName = textOf(repository.full_name);
  const [ownerFromRepo, repoFromRepo] = fullName.split("/");
  const owner = textOf(repository.owner && repository.owner.login) || ownerFromRepo;
  const repo = textOf(repository.name) || repoFromRepo;
  const issueNumber = payload.issue && payload.issue.number;
  const pullNumber = payload.pull_request && payload.pull_request.number;
  const number = Number(issueNumber || pullNumber || 0);
  if (!owner || !repo || !number) {
    return null;
  }
  return {
    owner,
    repo,
    number,
    action: textOf(payload.action),
    removedLabel: textOf(payload.label && payload.label.name),
  };
}

/**
 * @param {string} raw
 * @returns {string}
 */
function resolveConfigText(raw) {
  const text = textOf(raw);
  if (!text) {
    return "";
  }
  if (fs.existsSync(text)) {
    return fs.readFileSync(text, "utf8");
  }
  return text;
}

/**
 * @param {Record<string, string>} [cli]
 */
async function run(cli = {}) {
  if (cli.help) {
    process.stdout.write(
      "Usage: fleet-board-sync [--dry-run] [--auto-add] [--event-action opened] [--removed-label NAME] --owner OWNER --repo REPO --number N --config JSON_OR_PATH\n",
    );
    return;
  }

  const token =
    textOf(cli.token) ||
    textOf(core.getInput("token")) ||
    textOf(process.env.FLEET_PROJECT_TOKEN);
  if (!token) {
    throw new Error(MISSING_TOKEN_MESSAGE);
  }

  const configText = resolveConfigText(
    textOf(cli.config) || textOf(core.getInput("config")) || textOf(process.env.FLEET_BOARD_CONFIG),
  );
  if (!configText) {
    throw new Error(MISSING_CONFIG_MESSAGE);
  }
  const config = parseBoardConfig(configText);

  const eventTarget = targetFromEvent(process.env.GITHUB_EVENT_PATH || "");
  const owner = textOf(cli.owner) || textOf(core.getInput("owner")) || (eventTarget && eventTarget.owner) || "";
  const repo = textOf(cli.repo) || textOf(core.getInput("repo")) || (eventTarget && eventTarget.repo) || "";
  const number = Number(
    textOf(cli.number) || textOf(core.getInput("number")) || (eventTarget && eventTarget.number) || 0,
  );
  const dryRun = parseBoolean(
    textOf(cli["dry-run"]) || textOf(core.getInput("dry-run")) || "false",
    "dry-run",
    { defaultValue: false },
  );
  const autoAdd = parseBoolean(
    textOf(cli["auto-add"]) || textOf(core.getInput("auto-add")) || "false",
    "auto-add",
    { defaultValue: false },
  );
  const skipRaw = textOf(cli["auto-add-skip"]) || textOf(core.getInput("auto-add-skip"));
  const workstreamRaw = textOf(cli["workstream-map"]) || textOf(core.getInput("workstream-map"));
  const eventAction =
    textOf(cli["event-action"]) ||
    textOf(core.getInput("event-action")) ||
    (eventTarget && eventTarget.action) ||
    textOf(process.env.GITHUB_EVENT_ACTION);
  const removedLabel =
    textOf(cli["removed-label"]) ||
    textOf(core.getInput("removed-label")) ||
    (eventTarget && eventTarget.removedLabel) ||
    "";

  const result = await syncFleetBoard({
    token,
    config,
    owner,
    repo,
    number,
    workstreamMap: workstreamRaw ? parseWorkstreamMap(workstreamRaw) : "",
    dryRun,
    autoAdd,
    autoAddSkip: skipRaw ? parseSkipList(skipRaw) : "",
    eventAction,
    removedLabel,
    log: (message) => core.info(message),
  });
  core.setOutput("dry-run", dryRun ? "true" : "false");
  core.setOutput("intent-count", String(result.intents.length));
  core.setOutput("item-id", result.itemId || "");
}

if (require.main === require.cache[eval('__filename')]) {
  const argv = process.argv.slice(2);
  const startedAsCli = argv.length > 0;
  const cli = startedAsCli ? parseArgs(argv) : {};
  run(cli).catch((err) => {
    const message = errorMessage(err);
    if (startedAsCli) {
      process.stderr.write(`${message}\n`);
      process.exitCode = 1;
      return;
    }
    core.setFailed(message);
  });
}

module.exports = { parseArgs, resolveConfigText, run, targetFromEvent };


/***/ },

/***/ 536
(module, __unused_webpack_exports, __nccwpck_require__) {



const fs = __nccwpck_require__(24);

/**
 * @param {string} name
 * @returns {string}
 */
function inputName(name) {
  return `INPUT_${String(name).replace(/ /g, "_").toUpperCase()}`;
}

/**
 * @param {string} name
 * @param {{ required?: boolean }} [options]
 * @returns {string}
 */
function getInput(name, options = {}) {
  const value = process.env[inputName(name)];
  const text = value == null ? "" : String(value).trim();
  if (options.required && !text) {
    throw new Error(`Input required and not supplied: ${name}`);
  }
  return text;
}

/**
 * The input exactly as given, for checks that must match raw `if:` comparisons.
 *
 * @param {string} name
 * @returns {string}
 */
function getRawInput(name) {
  const value = process.env[inputName(name)];
  return value == null ? "" : String(value);
}

/**
 * @param {string} envName
 * @param {string} line
 */
function appendFile(envName, line) {
  const target = process.env[envName];
  if (!target) {
    return;
  }
  fs.appendFileSync(target, `${line}\n`, "utf8");
}

/**
 * @param {string} name
 * @param {unknown} value
 */
function setOutput(name, value) {
  const text = String(value);
  if (process.env.GITHUB_OUTPUT) {
    if (text.includes("\n")) {
      const delimiter = `ghadelimiter_${Date.now()}`;
      fs.appendFileSync(
        process.env.GITHUB_OUTPUT,
        `${name}<<${delimiter}\n${text}\n${delimiter}\n`,
        "utf8",
      );
    } else {
      appendFile("GITHUB_OUTPUT", `${name}=${text}`);
    }
  }
}

/**
 * @param {string} message
 */
function info(message) {
  process.stdout.write(`${message}\n`);
}

/**
 * @param {string} message
 */
function error(message) {
  process.stdout.write(`::error::${message}\n`);
}

/**
 * @param {string} name
 * @param {unknown} value
 */
function saveState(name, value) {
  const text = String(value);
  process.env[`STATE_${name}`] = text;
  if (process.env.GITHUB_STATE) {
    appendFile("GITHUB_STATE", `${name}=${text}`);
  }
}

/**
 * @param {string} name
 * @returns {string}
 */
function getState(name) {
  const value = process.env[`STATE_${name}`];
  return value == null ? "" : String(value);
}

/**
 * @param {string} message
 */
function setFailed(message) {
  error(message);
  process.exitCode = 1;
}

const summary = {
  /** @type {string[]} */
  chunks: [],
  /**
   * @param {string} text
   * @param {number} [level]
   */
  addHeading(text, level = 1) {
    this.chunks.push(`<h${level}>${text}</h${level}>\n`);
    return this;
  },
  /**
   * @param {string[]} items
   */
  addList(items) {
    this.chunks.push(`<ul>${items.map((item) => `<li>${item}</li>`).join("")}</ul>\n`);
    return this;
  },
  /**
   * @param {string} text
   */
  addRaw(text) {
    this.chunks.push(String(text));
    return this;
  },
  async write() {
    const body = this.chunks.join("");
    this.chunks = [];
    if (process.env.GITHUB_STEP_SUMMARY) {
      fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, body, "utf8");
    } else {
      process.stdout.write(body);
    }
  },
};

module.exports = { getInput, getRawInput, setOutput, setFailed, info, error, saveState, getState, summary };


/***/ },

/***/ 357
(module) {



/**
 * @param {unknown} err
 * @returns {string}
 */
function errorMessage(err) {
  return err instanceof Error ? err.message : String(err);
}

/** An invalid input or config value. Actions fail on these instead of falling back. */
class InputError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = "InputError";
  }
}

/**
 * @param {unknown} err
 * @returns {boolean}
 */
function isInputError(err) {
  return err instanceof InputError;
}

module.exports = { errorMessage, InputError, isInputError };


/***/ },

/***/ 349
(module) {



const TOKEN_SECRET_NAME = "FLEET_PROJECT_TOKEN";
const CONFIG_VAR_NAME = "FLEET_BOARD_CONFIG";
const FIELD_STATUS = "Status";
const AUTO_ADD_ACTIONS = ["opened", "reopened"];
const MISSING_TOKEN_MESSAGE =
  "fleet-board-sync: FLEET_PROJECT_TOKEN is missing. Pass the organization secret FLEET_PROJECT_TOKEN to this workflow. A fine-grained PAT needs organization Projects: Read and write, plus repository Issues: Read and Pull requests: Read on the selected repositories (Metadata: Read is required). A GitHub App needs organization Projects: Read and write, plus repository Issues: Read and Pull requests: Read, installed on the selected repositories.";
const MISSING_CONFIG_MESSAGE =
  "fleet-board-sync: board config is missing. Pass the config input or set the organization variable FLEET_BOARD_CONFIG. Defaults are empty and missing config fails closed.";

const PROJECT_QUERY = `
query($organization: String!, $number: Int!) {
  organization(login: $organization) {
    projectV2(number: $number) {
      id
      title
      fields(first: 50) {
        pageInfo { hasNextPage }
        nodes {
          ... on ProjectV2SingleSelectField {
            id
            name
            options { id name color description }
          }
        }
      }
    }
  }
}`;

const CONTENT_FIELDS = `
        id
        labels(first: 100) {
          pageInfo { hasNextPage }
          nodes { name }
        }
        timelineItems(last: 100, itemTypes: [UNLABELED_EVENT]) {
          nodes {
            ... on UnlabeledEvent {
              createdAt
              label { name }
            }
          }
        }
        projectItems(first: 30) {
          pageInfo { hasNextPage }
          nodes {
            id
            project { id }
            fieldValues(first: 30) {
              pageInfo { hasNextPage }
              nodes {
                ... on ProjectV2ItemFieldSingleSelectValue {
                  name
                  optionId
                  updatedAt
                  field { ... on ProjectV2FieldCommon { id name } }
                }
              }
            }
          }
        }`;

const CONTENT_QUERY = `
query($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) {
    issueOrPullRequest(number: $number) {
      ... on Issue {
${CONTENT_FIELDS}
      }
      ... on PullRequest {
${CONTENT_FIELDS}
      }
    }
  }
}`;

const ADD_ITEM_MUTATION = `
mutation($projectId: ID!, $contentId: ID!) {
  addProjectV2ItemById(input: { projectId: $projectId, contentId: $contentId }) {
    item { id }
  }
}`;

const SET_FIELD_MUTATION = `
mutation($projectId: ID!, $itemId: ID!, $fieldId: ID!, $optionId: String!) {
  updateProjectV2ItemFieldValue(input: {
    projectId: $projectId
    itemId: $itemId
    fieldId: $fieldId
    value: { singleSelectOptionId: $optionId }
  }) {
    projectV2Item { id }
  }
}`;

const CLEAR_FIELD_MUTATION = `
mutation($projectId: ID!, $itemId: ID!, $fieldId: ID!) {
  clearProjectV2ItemFieldValue(input: {
    projectId: $projectId
    itemId: $itemId
    fieldId: $fieldId
  }) {
    projectV2Item { id }
  }
}`;

const UPDATE_FIELD_MUTATION = `
mutation($fieldId: ID!, $options: [ProjectV2SingleSelectFieldOptionInput!]!) {
  updateProjectV2Field(input: { fieldId: $fieldId, singleSelectOptions: $options }) {
    projectV2Field {
      ... on ProjectV2SingleSelectField {
        id
        options { id name color description }
      }
    }
  }
}`;

/**
 * @typedef {{ id: string, name: string, color?: string, description?: string }} SelectOption
 * @typedef {{ id: string, name: string, options: SelectOption[] }} SelectField
 * @typedef {{ fieldId: string, fieldName: string, optionId: string | null, optionName: string | null, updatedAt?: number }} FieldValue
 * @typedef {{ id: string, projectId: string, values: Record<string, FieldValue> }} ProjectItem
 * @typedef {{ label: string, at: number }} LabelRemoval
 * @typedef {{ id: string, labels: string[], items: ProjectItem[], removals: LabelRemoval[] }} ContentNode
 * @typedef {{
 *   organization: string,
 *   projectNumber: number,
 *   projectId: string,
 *   projectTitle: string,
 *   needsHumanField: string,
 *   needsHumanFieldId: string,
 *   needsHumanLabels: string[],
 *   needsHumanYes: string,
 *   needsHumanNo: string,
 *   ownerField: string,
 *   ownerFieldId: string,
 *   ownerLabelPrefix: string,
 *   ownerSlugDisplay: Record<string, string>,
 *   workstreamField: string,
 *   workstreamFieldId: string,
 *   fieldIds: Record<string, string>,
 *   optionMaps: Record<string, Record<string, string>>,
 *   autoAddSkip: string[],
 *   workstreamMap: Record<string, string>
 * }} BoardConfig
 * @typedef {{
 *   kind: "add",
 *   projectId: string,
 *   contentId: string
 * } | {
 *   kind: "set",
 *   projectId: string,
 *   itemId: string,
 *   fieldId: string,
 *   fieldName: string,
 *   optionId: string,
 *   optionName: string
 * } | {
 *   kind: "clear",
 *   projectId: string,
 *   itemId: string,
 *   fieldId: string,
 *   fieldName: string
 * } | {
 *   kind: "create-option",
 *   fieldId: string,
 *   fieldName: string,
 *   optionName: string,
 *   existing: SelectOption[]
 * }} Intent
 */

/**
 * @param {unknown} value
 * @returns {string}
 */
function textOf(value) {
  return value == null ? "" : String(value).trim();
}

/**
 * @param {string} token
 * @returns {string}
 */
function requireToken(token) {
  const value = textOf(token);
  if (!value) {
    throw new Error(MISSING_TOKEN_MESSAGE);
  }
  return value;
}

/**
 * @param {unknown} value
 * @param {string} label
 * @returns {Record<string, unknown>}
 */
function asObject(value, label) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`fleet-board-sync: ${label} must be a JSON object`);
  }
  return /** @type {Record<string, unknown>} */ (value);
}

/**
 * @param {unknown} value
 * @returns {Record<string, string>}
 */
function stringMap(value) {
  if (value == null || value === "") {
    return {};
  }
  const object = asObject(value, "map");
  /** @type {Record<string, string>} */
  const out = {};
  for (const [key, mapped] of Object.entries(object)) {
    const left = textOf(key);
    const right = textOf(mapped);
    if (left && right) {
      out[left] = right;
    }
  }
  return out;
}

/**
 * @param {unknown} raw
 * @returns {string[]}
 */
function parseSkipList(raw) {
  if (raw == null || raw === "") {
    return [];
  }
  if (Array.isArray(raw)) {
    return raw.map((entry) => textOf(entry)).filter(Boolean);
  }
  const text = textOf(raw);
  if (!text) {
    return [];
  }
  if (text.startsWith("[")) {
    const parsed = JSON.parse(text);
    if (!Array.isArray(parsed)) {
      throw new Error("fleet-board-sync: auto-add skip list must be a JSON array");
    }
    return parsed.map((entry) => textOf(entry)).filter(Boolean);
  }
  return text
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
}

/**
 * @param {unknown} raw
 * @returns {Record<string, string>}
 */
function parseWorkstreamMap(raw) {
  if (raw == null || raw === "") {
    return {};
  }
  if (typeof raw === "object") {
    return stringMap(raw);
  }
  const text = textOf(raw);
  if (!text) {
    return {};
  }
  if (text.startsWith("{")) {
    return stringMap(JSON.parse(text));
  }
  /** @type {Record<string, string>} */
  const out = {};
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }
    const colon = trimmed.indexOf(":");
    if (colon <= 0) {
      throw new Error(`fleet-board-sync: invalid workstream map line: ${trimmed}`);
    }
    const key = trimmed.slice(0, colon).trim().replace(/^["']|["']$/g, "");
    const value = trimmed.slice(colon + 1).trim().replace(/^["']|["']$/g, "");
    if (key && value) {
      out[key] = value;
    }
  }
  return out;
}

/**
 * @param {unknown} raw
 * @returns {BoardConfig}
 */
function parseBoardConfig(raw) {
  const text = typeof raw === "string" ? raw.trim() : "";
  if (raw == null || raw === "" || (typeof raw === "string" && !text)) {
    throw new Error(MISSING_CONFIG_MESSAGE);
  }
  const parsed = typeof raw === "string" ? JSON.parse(text) : raw;
  const root = asObject(parsed, "board config");
  const organization = textOf(root.organization);
  const projectId = textOf(root.projectId);
  const projectNumber = Number(root.projectNumber);
  if (!organization || !projectId || !Number.isInteger(projectNumber) || projectNumber <= 0) {
    throw new Error(
      "fleet-board-sync: board config needs organization, projectId, and a positive projectNumber",
    );
  }

  const fields = root.fields == null ? {} : asObject(root.fields, "fields");
  const needsHuman = asObject(
    root.needsHuman || fields.needsHuman || {},
    "needsHuman",
  );
  const owner = asObject(root.owner || fields.owner || {}, "owner");
  const workstream = asObject(root.workstream || fields.workstream || {}, "workstream");

  const needsHumanField = textOf(needsHuman.fieldName || needsHuman.name || root.needsHumanField);
  const ownerField = textOf(owner.fieldName || owner.name || root.ownerField);
  const workstreamField = textOf(workstream.fieldName || workstream.name || root.workstreamField);
  if (!needsHumanField || !ownerField || !workstreamField) {
    throw new Error(
      "fleet-board-sync: board config needs needsHuman.fieldName, owner.fieldName, and workstream.fieldName",
    );
  }
  for (const fieldName of [needsHumanField, ownerField, workstreamField]) {
    if (fieldName.toLowerCase() === FIELD_STATUS.toLowerCase()) {
      throw new Error("fleet-board-sync: refusing to configure Status as a writable field");
    }
  }

  const labelsRaw = needsHuman.labels || needsHuman.triggerLabels || root.needsHumanLabels;
  if (!Array.isArray(labelsRaw) || !labelsRaw.map((entry) => textOf(entry)).filter(Boolean).length) {
    throw new Error("fleet-board-sync: board config needs a non-empty needsHuman.labels list");
  }

  const fieldIds = {
    ...stringMap(root.fieldIds),
    ...(textOf(needsHuman.fieldId || needsHuman.id)
      ? { [needsHumanField]: textOf(needsHuman.fieldId || needsHuman.id) }
      : {}),
    ...(textOf(owner.fieldId || owner.id) ? { [ownerField]: textOf(owner.fieldId || owner.id) } : {}),
    ...(textOf(workstream.fieldId || workstream.id)
      ? { [workstreamField]: textOf(workstream.fieldId || workstream.id) }
      : {}),
  };

  const optionMapsRoot = root.optionMaps == null ? {} : asObject(root.optionMaps, "optionMaps");
  /** @type {Record<string, Record<string, string>>} */
  const optionMaps = {};
  for (const [fieldName, mapped] of Object.entries(optionMapsRoot)) {
    optionMaps[fieldName] = stringMap(mapped);
  }
  if (needsHuman.options) {
    optionMaps[needsHumanField] = { ...(optionMaps[needsHumanField] || {}), ...stringMap(needsHuman.options) };
  }
  if (owner.options) {
    optionMaps[ownerField] = { ...(optionMaps[ownerField] || {}), ...stringMap(owner.options) };
  }
  if (workstream.options) {
    optionMaps[workstreamField] = {
      ...(optionMaps[workstreamField] || {}),
      ...stringMap(workstream.options),
    };
  }

  return {
    organization,
    projectNumber,
    projectId,
    projectTitle: textOf(root.projectTitle),
    needsHumanField,
    needsHumanFieldId: textOf(fieldIds[needsHumanField]),
    needsHumanLabels: labelsRaw.map((entry) => textOf(entry)).filter(Boolean),
    needsHumanYes: textOf(needsHuman.yesOption || needsHuman.yes) || "Yes",
    needsHumanNo: textOf(needsHuman.noOption || needsHuman.no) || "No",
    ownerField,
    ownerFieldId: textOf(fieldIds[ownerField]),
    ownerLabelPrefix: textOf(owner.labelPrefix || root.ownerLabelPrefix) || "owner:",
    ownerSlugDisplay: stringMap(owner.slugDisplay || root.ownerSlugDisplay),
    workstreamField,
    workstreamFieldId: textOf(fieldIds[workstreamField]),
    fieldIds,
    optionMaps,
    autoAddSkip: parseSkipList(root.autoAddSkip || root.skipList),
    workstreamMap: parseWorkstreamMap(root.workstreamMap),
  };
}

/**
 * @param {string} label
 * @returns {string}
 */
function normalizeLabel(label) {
  return textOf(label).toLowerCase();
}

/**
 * @param {string[]} labels
 * @param {string[]} triggerLabels
 * @returns {boolean}
 */
function needsHuman(labels, triggerLabels) {
  const wanted = new Set(triggerLabels.map((label) => normalizeLabel(label)));
  return labels.some((label) => wanted.has(normalizeLabel(label)));
}

/**
 * @param {string[]} labels
 * @param {string} prefix
 * @param {string[]} triggerLabels
 * @returns {string[]}
 */
function ownerSlugs(labels, prefix, triggerLabels) {
  const skip = new Set(triggerLabels.map((label) => normalizeLabel(label)));
  const needle = normalizeLabel(prefix);
  /** @type {string[]} */
  const slugs = [];
  for (const label of labels) {
    const name = normalizeLabel(label);
    if (skip.has(name) || !needle || !name.startsWith(needle)) {
      continue;
    }
    const slug = name.slice(needle.length).trim();
    if (slug) {
      slugs.push(slug);
    }
  }
  return slugs.sort();
}

/**
 * @param {string} slug
 * @param {Record<string, string>} slugDisplay
 * @returns {string}
 */
function ownerDisplayName(slug, slugDisplay = {}) {
  const key = textOf(slug).toLowerCase();
  if (slugDisplay[key]) {
    return slugDisplay[key];
  }
  for (const [mapped, display] of Object.entries(slugDisplay)) {
    if (textOf(mapped).toLowerCase() === key) {
      return display;
    }
  }
  return key
    .split("-")
    .filter(Boolean)
    .map((part, index) => {
      if (index > 0 && (part === "of" || part === "the" || part === "and")) {
        return part;
      }
      return part.charAt(0).toUpperCase() + part.slice(1);
    })
    .join(" ");
}

/**
 * @param {SelectOption[]} options
 * @param {string} name
 * @returns {SelectOption | null}
 */
function findOptionByName(options, name) {
  const wanted = textOf(name).toLowerCase();
  for (const option of options) {
    if (textOf(option.name).toLowerCase() === wanted) {
      return option;
    }
  }
  return null;
}

/**
 * @param {SelectField[]} fields
 * @param {string} name
 * @returns {SelectField}
 */
function findFieldByName(fields, name) {
  const wanted = textOf(name).toLowerCase();
  const field = fields.find((entry) => textOf(entry.name).toLowerCase() === wanted);
  if (!field) {
    throw new Error(`fleet-board-sync: project field "${name}" was not found`);
  }
  return field;
}

/**
 * @param {string} fieldName
 * @param {string[]} allowed
 */
function assertWritableField(fieldName, allowed) {
  const name = textOf(fieldName);
  if (name.toLowerCase() === FIELD_STATUS.toLowerCase()) {
    throw new Error("fleet-board-sync: refusing to write the Status field; built-in project workflows own Status");
  }
  if (!allowed.some((entry) => entry.toLowerCase() === name.toLowerCase())) {
    throw new Error(`fleet-board-sync: refusing to write field "${name}"`);
  }
}

/**
 * @param {string} repo
 * @param {string[]} skipList
 * @returns {boolean}
 */
function isAutoAddSkipped(repo, skipList) {
  const wanted = textOf(repo).toLowerCase();
  return skipList.some((entry) => textOf(entry).toLowerCase() === wanted);
}

/**
 * @param {boolean} autoAdd
 * @param {string} eventAction
 * @param {string} repo
 * @param {string[]} skipList
 * @returns {boolean}
 */
function shouldAutoAdd(autoAdd, eventAction, repo, skipList) {
  if (!autoAdd) {
    return false;
  }
  const action = textOf(eventAction).toLowerCase();
  if (!AUTO_ADD_ACTIONS.includes(action)) {
    return false;
  }
  return !isAutoAddSkipped(repo, skipList);
}

/**
 * @param {{ hasNextPage?: boolean } | null | undefined} pageInfo
 * @param {string} label
 * @param {number} limit
 */
function assertSinglePage(pageInfo, label, limit) {
  if (pageInfo && pageInfo.hasNextPage) {
    throw new Error(
      `fleet-board-sync: ${label} has more than ${limit} entries; refusing to sync a truncated page`,
    );
  }
}

/**
 * @param {string} fieldName
 * @param {string} resolvedId
 * @param {Record<string, string>} expectedIds
 * @param {(message: string) => void} log
 */
function noteExpectedId(fieldName, resolvedId, expectedIds, log) {
  const expected = expectedIds[fieldName];
  if (expected && resolvedId !== expected) {
    log(`fleet-board-sync: field ${fieldName} resolved to ${resolvedId} (expected ${expected})`);
  }
}

/**
 * @param {string} fieldName
 * @param {string} optionName
 * @param {string} resolvedId
 * @param {Record<string, Record<string, string>>} optionMaps
 * @param {(message: string) => void} log
 */
function noteExpectedOptionId(fieldName, optionName, resolvedId, optionMaps, log) {
  const expectedMap = optionMaps[fieldName];
  if (!expectedMap) {
    return;
  }
  const expected = expectedMap[optionName];
  if (expected && resolvedId !== expected) {
    log(
      `fleet-board-sync: option ${fieldName}/${optionName} resolved to ${resolvedId} (expected ${expected})`,
    );
  }
}

/**
 * @param {string} token
 * @param {typeof fetch} [fetchImpl]
 * @returns {(query: string, variables?: Record<string, unknown>) => Promise<any>}
 */
function createGraphqlClient(token, fetchImpl = fetch) {
  const auth = requireToken(token);
  return async function graphql(query, variables = {}) {
    const response = await fetchImpl("https://api.github.com/graphql", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${auth}`,
        "Content-Type": "application/json",
        Accept: "application/json",
        "User-Agent": "ci-workflows-fleet-board-sync",
      },
      body: JSON.stringify({ query, variables }),
    });
    const payload = await response.json();
    if (!response.ok) {
      throw new Error(
        `fleet-board-sync: GitHub GraphQL HTTP ${response.status}: ${textOf(payload && payload.message) || response.statusText}`,
      );
    }
    if (payload.errors && payload.errors.length) {
      const message = payload.errors
        .map(/** @param {{ message?: string }} err */ (err) => textOf(err && err.message) || "GraphQL error")
        .join("; ");
      throw new Error(`fleet-board-sync: ${message}`);
    }
    return payload.data;
  };
}

/**
 * @param {any} node
 * @returns {ContentNode | null}
 */
function contentFromNode(node) {
  if (!node || !node.id) {
    return null;
  }
  assertSinglePage(node.labels && node.labels.pageInfo, "labels", 100);
  assertSinglePage(node.projectItems && node.projectItems.pageInfo, "projectItems", 30);
  const labels = (((node.labels || {}).nodes) || [])
    .map(/** @param {{ name?: string } | null} item */ (item) => textOf(item && item.name))
    .filter(Boolean);
  /** @type {ProjectItem[]} */
  const items = [];
  for (const item of ((node.projectItems || {}).nodes) || []) {
    if (!item || !item.id) {
      continue;
    }
    assertSinglePage(item.fieldValues && item.fieldValues.pageInfo, "fieldValues", 30);
    /** @type {Record<string, FieldValue>} */
    const values = {};
    for (const value of ((item.fieldValues || {}).nodes) || []) {
      const fieldName = textOf(value && value.field && value.field.name);
      if (!fieldName) {
        continue;
      }
      values[fieldName] = {
        fieldId: textOf(value.field && value.field.id),
        fieldName,
        optionId: value.optionId == null ? null : textOf(value.optionId),
        optionName: value.name == null ? null : textOf(value.name),
        updatedAt: Date.parse(textOf(value.updatedAt)),
      };
    }
    items.push({
      id: textOf(item.id),
      projectId: textOf(item.project && item.project.id),
      values,
    });
  }
  /** @type {LabelRemoval[]} */
  const removals = [];
  for (const event of ((node.timelineItems || {}).nodes) || []) {
    const label = textOf(event && event.label && event.label.name);
    const at = Date.parse(textOf(event && event.createdAt));
    if (label && Number.isFinite(at)) {
      removals.push({ label, at });
    }
  }
  return { id: textOf(node.id), labels, items, removals };
}

/**
 * @param {(query: string, variables?: Record<string, unknown>) => Promise<any>} graphql
 * @param {BoardConfig} config
 */
async function loadProject(graphql, config) {
  const data = await graphql(PROJECT_QUERY, {
    organization: config.organization,
    number: config.projectNumber,
  });
  const project = data && data.organization && data.organization.projectV2;
  if (!project || !project.id) {
    throw new Error(
      `fleet-board-sync: could not resolve project ${config.organization}#${config.projectNumber}`,
    );
  }
  if (config.projectId && project.id !== config.projectId) {
    throw new Error(
      `fleet-board-sync: project ${config.organization}#${config.projectNumber} resolved to ${project.id}, expected ${config.projectId}`,
    );
  }
  if (config.projectTitle && textOf(project.title) !== config.projectTitle) {
    throw new Error(
      `fleet-board-sync: project ${config.organization}#${config.projectNumber} title is "${textOf(project.title)}", expected "${config.projectTitle}"`,
    );
  }
  assertSinglePage(project.fields && project.fields.pageInfo, "fields", 50);
  /** @type {SelectField[]} */
  const fields = [];
  for (const node of ((project.fields || {}).nodes) || []) {
    if (!node || !node.id || !node.name || !Array.isArray(node.options)) {
      continue;
    }
    fields.push({
      id: textOf(node.id),
      name: textOf(node.name),
      options: node.options.map(
        /** @param {{ id?: string, name?: string, color?: string, description?: string }} option */ (
          option,
        ) => ({
          id: textOf(option.id),
          name: textOf(option.name),
          color: textOf(option.color) || "GRAY",
          description: option.description == null ? "" : String(option.description),
        }),
      ),
    });
  }
  return { id: textOf(project.id), title: textOf(project.title), fields };
}

/**
 * @param {(query: string, variables?: Record<string, unknown>) => Promise<any>} graphql
 * @param {string} owner
 * @param {string} repo
 * @param {number} number
 * @returns {Promise<ContentNode>}
 */
async function loadContent(graphql, owner, repo, number) {
  const data = await graphql(CONTENT_QUERY, { owner, repo, number });
  const repository = data && data.repository;
  if (!repository) {
    throw new Error(`fleet-board-sync: repository ${owner}/${repo} was not found`);
  }
  const content = contentFromNode(repository.issueOrPullRequest);
  if (!content) {
    throw new Error(`fleet-board-sync: issue or pull request ${owner}/${repo}#${number} was not found`);
  }
  return content;
}

/**
 * @param {Intent} intent
 * @returns {string}
 */
function formatIntent(intent) {
  switch (intent.kind) {
    case "add":
      return `addProjectV2ItemById project=${intent.projectId} content=${intent.contentId}`;
    case "set":
      return `updateProjectV2ItemFieldValue field=${intent.fieldName} option=${intent.optionName} optionId=${intent.optionId} item=${intent.itemId || "(new)"}`;
    case "clear":
      return `clearProjectV2ItemFieldValue field=${intent.fieldName} item=${intent.itemId}`;
    case "create-option":
      return `updateProjectV2Field field=${intent.fieldName} addOption=${intent.optionName}`;
    default: {
      const neverIntent = /** @type {never} */ (intent);
      throw new Error(`fleet-board-sync: unhandled intent ${JSON.stringify(neverIntent)}`);
    }
  }
}

/**
 * @param {ProjectItem | null} item
 * @param {string} fieldName
 * @returns {FieldValue | null}
 */
function currentValue(item, fieldName) {
  if (!item) {
    return null;
  }
  return item.values[fieldName] || null;
}

/**
 * Labels removed at or after a field value was written. A value in that state
 * outlived the removal, which happens when the `unlabeled` run was cancelled.
 * A value written on the board after the removal is newer and is kept.
 *
 * @param {FieldValue | null} value
 * @param {LabelRemoval[]} removals
 * @returns {string[]}
 */
function removalsSince(value, removals) {
  if (!value || value.updatedAt == null || !Number.isFinite(value.updatedAt)) {
    return [];
  }
  const writtenAt = value.updatedAt;
  return removals.filter((removal) => removal.at >= writtenAt).map((removal) => removal.label);
}

/**
 * @param {{
 *   token: string,
 *   config?: unknown,
 *   owner: string,
 *   repo: string,
 *   number: number,
 *   workstreamMap?: Record<string, string> | string,
 *   dryRun?: boolean,
 *   autoAdd?: boolean,
 *   autoAddSkip?: string[] | string,
 *   eventAction?: string,
 *   removedLabel?: string,
 *   graphql?: (query: string, variables?: Record<string, unknown>) => Promise<any>,
 *   log?: (message: string) => void
 * }} input
 */
async function syncFleetBoard(input) {
  const log = input.log || ((message) => process.stdout.write(`${message}\n`));
  const token = requireToken(input.token);
  const config = parseBoardConfig(input.config);
  const owner = textOf(input.owner);
  const repo = textOf(input.repo);
  const number = Number(input.number);
  const dryRun = Boolean(input.dryRun);
  const autoAdd = Boolean(input.autoAdd);
  const autoAddSkip =
    input.autoAddSkip == null || input.autoAddSkip === ""
      ? config.autoAddSkip
      : parseSkipList(input.autoAddSkip);
  const eventAction = textOf(input.eventAction);
  const removedLabel = textOf(input.removedLabel);
  const workstreamMap =
    input.workstreamMap == null || input.workstreamMap === ""
      ? config.workstreamMap
      : parseWorkstreamMap(input.workstreamMap);
  if (!owner || !repo || !Number.isInteger(number) || number <= 0) {
    throw new Error("fleet-board-sync: owner, repo, and a positive issue or pull request number are required");
  }

  const allowedFields = [config.needsHumanField, config.ownerField, config.workstreamField];
  const graphql = input.graphql || createGraphqlClient(token);
  const project = await loadProject(graphql, config);
  const content = await loadContent(graphql, owner, repo, number);
  const needsHumanField = findFieldByName(project.fields, config.needsHumanField);
  const ownerField = findFieldByName(project.fields, config.ownerField);
  const workstreamField = findFieldByName(project.fields, config.workstreamField);
  noteExpectedId(config.needsHumanField, needsHumanField.id, config.fieldIds, log);
  noteExpectedId(config.ownerField, ownerField.id, config.fieldIds, log);
  noteExpectedId(config.workstreamField, workstreamField.id, config.fieldIds, log);

  let item = content.items.find((entry) => entry.projectId === project.id) || null;
  const wantsHuman = needsHuman(content.labels, config.needsHumanLabels);
  const slugs = ownerSlugs(content.labels, config.ownerLabelPrefix, config.needsHumanLabels);
  const ownerName = slugs.length ? ownerDisplayName(slugs[0], config.ownerSlugDisplay) : "";
  const workstreamName = textOf(workstreamMap[repo]);

  /** @type {Intent[]} */
  const intents = [];

  const autoAddNow = shouldAutoAdd(autoAdd, eventAction, repo, autoAddSkip);
  if ((wantsHuman || autoAddNow) && !item) {
    intents.push({ kind: "add", projectId: project.id, contentId: content.id });
  }

  /**
   * @param {SelectField} field
   * @param {string} optionName
   * @param {boolean} createIfMissing
   */
  const planSelect = (field, optionName, createIfMissing) => {
    const current = currentValue(item, field.name);
    if (current && textOf(current.optionName).toLowerCase() === optionName.toLowerCase()) {
      return;
    }
    assertWritableField(field.name, allowedFields);
    const existing = findOptionByName(field.options, optionName);
    if (existing) {
      noteExpectedOptionId(field.name, existing.name, existing.id, config.optionMaps, log);
      intents.push({
        kind: "set",
        projectId: project.id,
        itemId: item ? item.id : "",
        fieldId: field.id,
        fieldName: field.name,
        optionId: existing.id,
        optionName: existing.name,
      });
      return;
    }
    if (!createIfMissing) {
      throw new Error(`fleet-board-sync: option "${optionName}" was not found on field ${field.name}`);
    }
    intents.push({
      kind: "create-option",
      fieldId: field.id,
      fieldName: field.name,
      optionName,
      existing: field.options.slice(),
    });
    intents.push({
      kind: "set",
      projectId: project.id,
      itemId: item ? item.id : "",
      fieldId: field.id,
      fieldName: field.name,
      optionId: "",
      optionName,
    });
  };

  const itemWillExist = Boolean(item) || wantsHuman || autoAddNow;
  const newlyAdded = !item && itemWillExist;
  const unlabeledEvent = eventAction.toLowerCase() === "unlabeled";
  const humanValue = currentValue(item, needsHumanField.name);
  const ownerValue = currentValue(item, ownerField.name);
  const staleHuman =
    Boolean(humanValue) &&
    textOf(humanValue && humanValue.optionName).toLowerCase() === config.needsHumanYes.toLowerCase() &&
    needsHuman(removalsSince(humanValue, content.removals), config.needsHumanLabels);
  const currentOwner = textOf(ownerValue && ownerValue.optionName).toLowerCase();
  const staleOwner = ownerSlugs(
    removalsSince(ownerValue, content.removals),
    config.ownerLabelPrefix,
    config.needsHumanLabels,
  ).some((slug) => ownerDisplayName(slug, config.ownerSlugDisplay).toLowerCase() === currentOwner);
  const removedTrigger =
    (unlabeledEvent && Boolean(removedLabel) && needsHuman([removedLabel], config.needsHumanLabels)) || staleHuman;
  const removedOwner =
    (unlabeledEvent &&
      Boolean(removedLabel) &&
      ownerSlugs([removedLabel], config.ownerLabelPrefix, config.needsHumanLabels).length > 0) ||
    staleOwner;
  if (itemWillExist) {
    if (wantsHuman) {
      planSelect(needsHumanField, config.needsHumanYes, false);
    } else if (newlyAdded || (removedTrigger && !wantsHuman)) {
      planSelect(needsHumanField, config.needsHumanNo, false);
    }

    if (ownerName) {
      planSelect(ownerField, ownerName, true);
    } else if (
      removedOwner &&
      slugs.length === 0 &&
      item &&
      currentValue(item, config.ownerField) &&
      currentValue(item, config.ownerField)?.optionId
    ) {
      assertWritableField(ownerField.name, allowedFields);
      intents.push({
        kind: "clear",
        projectId: project.id,
        itemId: item.id,
        fieldId: ownerField.id,
        fieldName: ownerField.name,
      });
    }

    if (workstreamName) {
      planSelect(workstreamField, workstreamName, true);
    }
  }

  for (const intent of intents) {
    if (intent.kind === "set" || intent.kind === "clear" || intent.kind === "create-option") {
      assertWritableField(intent.fieldName, allowedFields);
    }
  }

  if (dryRun) {
    log("fleet-board-sync: dry-run");
    log(
      `fleet-board-sync: ${owner}/${repo}#${number} labels=${content.labels.join(",") || "(none)"} onProject=${item ? "yes" : "no"}`,
    );
    if (!intents.length) {
      log("fleet-board-sync: no-op");
    }
    for (const intent of intents) {
      log(`intent: ${formatIntent(intent)}`);
    }
    return { dryRun: true, intents, labels: content.labels, itemId: item ? item.id : null };
  }

  for (const intent of intents) {
    if (intent.kind === "set" || intent.kind === "clear" || intent.kind === "create-option") {
      assertWritableField(intent.fieldName, allowedFields);
    }
    switch (intent.kind) {
      case "add": {
        const data = await graphql(ADD_ITEM_MUTATION, {
          projectId: intent.projectId,
          contentId: intent.contentId,
        });
        const addedId = textOf(
          data && data.addProjectV2ItemById && data.addProjectV2ItemById.item && data.addProjectV2ItemById.item.id,
        );
        if (!addedId) {
          throw new Error("fleet-board-sync: addProjectV2ItemById did not return an item id");
        }
        item = { id: addedId, projectId: project.id, values: item ? item.values : {} };
        log(`fleet-board-sync: added item ${addedId}`);
        break;
      }
      case "create-option": {
        /** @type {{ id?: string, name: string, color: string, description: string }[]} */
        const options = intent.existing.map((option) => ({
          id: option.id,
          name: option.name,
          color: option.color || "GRAY",
          description: option.description || "",
        }));
        options.push({
          name: intent.optionName,
          color: "GRAY",
          description: "",
        });
        const data = await graphql(UPDATE_FIELD_MUTATION, {
          fieldId: intent.fieldId,
          options,
        });
        const updated =
          data &&
          data.updateProjectV2Field &&
          data.updateProjectV2Field.projectV2Field &&
          data.updateProjectV2Field.projectV2Field.options;
        if (!Array.isArray(updated)) {
          throw new Error(`fleet-board-sync: failed to add option ${intent.optionName} on ${intent.fieldName}`);
        }
        const field = findFieldByName(project.fields, intent.fieldName);
        field.options = updated.map(
          /** @param {{ id?: string, name?: string, color?: string, description?: string }} option */ (
            option,
          ) => ({
            id: textOf(option.id),
            name: textOf(option.name),
            color: textOf(option.color) || "GRAY",
            description: option.description == null ? "" : String(option.description),
          }),
        );
        log(`fleet-board-sync: added option ${intent.optionName} on ${intent.fieldName}`);
        break;
      }
      case "set": {
        if (!item) {
          throw new Error("fleet-board-sync: cannot set a field before the item is on the project");
        }
        let optionId = intent.optionId;
        if (!optionId) {
          const field = findFieldByName(project.fields, intent.fieldName);
          const created = findOptionByName(field.options, intent.optionName);
          if (!created) {
            throw new Error(
              `fleet-board-sync: option "${intent.optionName}" was not found on field ${intent.fieldName} after update`,
            );
          }
          optionId = created.id;
        }
        await graphql(SET_FIELD_MUTATION, {
          projectId: intent.projectId,
          itemId: item.id,
          fieldId: intent.fieldId,
          optionId,
        });
        item.values[intent.fieldName] = {
          fieldId: intent.fieldId,
          fieldName: intent.fieldName,
          optionId,
          optionName: intent.optionName,
        };
        log(`fleet-board-sync: set ${intent.fieldName}=${intent.optionName}`);
        break;
      }
      case "clear": {
        if (!item) {
          throw new Error("fleet-board-sync: cannot clear a field when the item is not on the project");
        }
        await graphql(CLEAR_FIELD_MUTATION, {
          projectId: intent.projectId,
          itemId: item.id,
          fieldId: intent.fieldId,
        });
        delete item.values[intent.fieldName];
        log(`fleet-board-sync: cleared ${intent.fieldName}`);
        break;
      }
      default: {
        const neverIntent = /** @type {never} */ (intent);
        throw new Error(`fleet-board-sync: unhandled intent ${JSON.stringify(neverIntent)}`);
      }
    }
  }

  if (!intents.length) {
    log("fleet-board-sync: no-op");
  }
  return { dryRun: false, intents, labels: content.labels, itemId: item ? item.id : null };
}

module.exports = {
  TOKEN_SECRET_NAME,
  CONFIG_VAR_NAME,
  MISSING_TOKEN_MESSAGE,
  MISSING_CONFIG_MESSAGE,
  FIELD_STATUS,
  CONTENT_QUERY,
  PROJECT_QUERY,
  requireToken,
  parseBoardConfig,
  parseSkipList,
  parseWorkstreamMap,
  needsHuman,
  ownerSlugs,
  ownerDisplayName,
  findOptionByName,
  shouldAutoAdd,
  assertWritableField,
  createGraphqlClient,
  formatIntent,
  loadContent,
  syncFleetBoard,
};


/***/ },

/***/ 844
(module, __unused_webpack_exports, __nccwpck_require__) {



const { errorMessage, InputError } = __nccwpck_require__(357);

const TRUE_ALIASES = ["1", "true", "yes", "on"];
const FALSE_ALIASES = ["0", "false", "no", "off"];
const KNOWN_TOOLCHAINS = ["rust", "python-uv", "node", "dotnet"];
const KNOWN_SHELLS = ["bash", "pwsh"];

/**
 * @param {unknown} value
 * @returns {string}
 */
function textOf(value) {
  return value == null ? "" : String(value);
}

/**
 * @param {unknown} raw
 * @param {string} name
 * @param {{ required?: boolean, defaultValue?: boolean }} [options]
 * @returns {boolean}
 */
function parseBoolean(raw, name, options) {
  const opts = options || {};
  const original = textOf(raw);
  const text = original.trim().toLowerCase();
  if (!text) {
    if (opts.required) {
      throw new InputError(`${name} is required and must be true or false`);
    }
    return Boolean(opts.defaultValue);
  }
  if (TRUE_ALIASES.includes(text)) {
    return true;
  }
  if (FALSE_ALIASES.includes(text)) {
    return false;
  }
  throw new InputError(
    `${name} must be true or false (aliases 1/yes/on and 0/no/off); got ${JSON.stringify(original)}`,
  );
}

/**
 * @param {unknown} raw
 * @param {string} name
 * @param {string[]} allowed
 * @param {string} fallback
 * @returns {string}
 */
function parseEnum(raw, name, allowed, fallback) {
  const text = textOf(raw).trim();
  if (!text) {
    return fallback;
  }
  if (!allowed.includes(text)) {
    throw new InputError(`${name} must be ${allowed.join(", ")}; got ${JSON.stringify(raw)}`);
  }
  return text;
}

/**
 * @param {unknown} raw
 * @param {string} [name]
 * @returns {string}
 */
function parseShell(raw, name) {
  const label = name || "shell";
  const text = textOf(raw).trim();
  const value = text || "bash";
  if (!KNOWN_SHELLS.includes(value)) {
    throw new InputError(`${label} must be bash or pwsh; got ${JSON.stringify(textOf(raw))}`);
  }
  return value;
}

/**
 * @param {unknown} raw
 * @param {string} [name]
 * @returns {string[]}
 */
function parseToolchains(raw, name) {
  const label = name || "toolchains";
  const text = textOf(raw).trim();
  if (!text) {
    return [];
  }
  const items = text.split(",").map((item) => item.trim());
  const seen = new Set();
  /** @type {string[]} */
  const out = [];
  for (const item of items) {
    if (!item) {
      throw new InputError(`${label} contains an empty name`);
    }
    if (!KNOWN_TOOLCHAINS.includes(item)) {
      throw new InputError(
        `${label} contains unknown name ${JSON.stringify(item)}; allowed: ${KNOWN_TOOLCHAINS.join(",")}`,
      );
    }
    if (seen.has(item)) {
      throw new InputError(`${label} repeats ${JSON.stringify(item)}`);
    }
    seen.add(item);
    out.push(item);
  }
  return out;
}

/**
 * @param {unknown} raw
 * @param {string} [name]
 * @returns {string[] | null}
 */
function parseRunsOn(raw, name) {
  const label = name || "runs-on";
  const text = textOf(raw).trim();
  if (!text) {
    return null;
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new InputError(`${label} must be a JSON array of runner labels: ${errorMessage(err)}`);
  }
  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new InputError(`${label} must be a non-empty JSON array of runner labels`);
  }
  for (const item of parsed) {
    if (typeof item !== "string" || !item.trim()) {
      throw new InputError(`${label} must be a non-empty JSON array of non-empty strings`);
    }
  }
  return parsed.map((item) => String(item).trim());
}

/**
 * @param {{ light?: boolean, lightRunsOn?: unknown, runsOn?: unknown, isPrivate?: boolean }} input
 * @returns {string}
 */
function resolveJobRunsOn(input) {
  const lightRunsOn = textOf(input.lightRunsOn).trim();
  const runsOn = textOf(input.runsOn).trim();
  if (input.light && lightRunsOn) {
    parseRunsOn(lightRunsOn, "light-runs-on");
    return lightRunsOn;
  }
  if (runsOn) {
    parseRunsOn(runsOn, "runs-on");
    return runsOn;
  }
  return input.isPrivate ? '["self-hosted"]' : '["ubuntu-latest"]';
}

/**
 * @param {unknown} raw
 * @param {string} name
 * @returns {boolean}
 */
function parseTrueFalse(raw, name) {
  const original = textOf(raw);
  const text = original.trim();
  if (!text || text === "false") {
    return false;
  }
  if (text === "true") {
    return true;
  }
  throw new InputError(`${name} must be true or false; got ${JSON.stringify(original)}`);
}

/**
 * @param {unknown} raw
 * @param {string} name
 * @param {number | null} [defaultValue]
 * @returns {number}
 */
function parseNonNegativeInt(raw, name, defaultValue) {
  const original = textOf(raw).trim();
  if (!original) {
    if (defaultValue == null) {
      throw new InputError(`${name} is required and must be an integer >= 0`);
    }
    return defaultValue;
  }
  if (!/^[0-9]+$/.test(original)) {
    throw new InputError(`${name} must be an integer >= 0; got ${JSON.stringify(textOf(raw))}`);
  }
  return Number(original);
}

/**
 * @param {unknown} raw
 * @param {string} name
 * @param {number | null} [defaultValue]
 * @returns {number}
 */
function parsePositiveInt(raw, name, defaultValue) {
  const value = parseNonNegativeInt(raw, name, defaultValue);
  if (value < 1) {
    throw new InputError(`${name} must be an integer >= 1; got ${JSON.stringify(textOf(raw))}`);
  }
  return value;
}

/**
 * @param {Record<string, unknown> | null | undefined} inputs
 * @returns {Record<string, unknown>}
 */
function validateProvided(inputs) {
  const src = inputs || {};
  /** @type {Record<string, unknown>} */
  const checked = {};
  if (Object.prototype.hasOwnProperty.call(src, "shell") && textOf(src.shell).trim()) {
    checked.shell = parseShell(src.shell, "shell");
  }
  if (Object.prototype.hasOwnProperty.call(src, "toolchains")) {
    checked.toolchains = parseToolchains(src.toolchains, "toolchains");
  }
  if (Object.prototype.hasOwnProperty.call(src, "runs-on") || Object.prototype.hasOwnProperty.call(src, "runsOn")) {
    checked.runsOn = parseRunsOn(src["runs-on"] != null ? src["runs-on"] : src.runsOn, "runs-on");
  }
  if (Object.prototype.hasOwnProperty.call(src, "fail-closed") || Object.prototype.hasOwnProperty.call(src, "failClosed")) {
    const raw = src["fail-closed"] != null ? src["fail-closed"] : src.failClosed;
    checked.failClosed = parseBoolean(raw, "fail-closed", { defaultValue: false });
  }
  if (Object.prototype.hasOwnProperty.call(src, "require-all-needs") || Object.prototype.hasOwnProperty.call(src, "requireAllNeeds")) {
    const raw = src["require-all-needs"] != null ? src["require-all-needs"] : src.requireAllNeeds;
    checked.requireAllNeeds = parseBoolean(raw, "require-all-needs", { defaultValue: false });
  }
  for (const key of ["rust", "python-uv", "node", "dotnet", "force-isolation"]) {
    if (Object.prototype.hasOwnProperty.call(src, key)) {
      checked[key] = parseBoolean(src[key], key, { defaultValue: false });
    }
  }
  if (Object.prototype.hasOwnProperty.call(src, "warmup")) {
    checked.warmup = parseNonNegativeInt(src.warmup, "warmup", 12);
  }
  if (Object.prototype.hasOwnProperty.call(src, "repeats")) {
    checked.repeats = parsePositiveInt(src.repeats, "repeats", 200);
  }
  if (Object.prototype.hasOwnProperty.call(src, "static-check") || Object.prototype.hasOwnProperty.call(src, "staticCheck")) {
    const raw = src["static-check"] != null ? src["static-check"] : src.staticCheck;
    checked.staticCheck = parseStaticCheck(raw);
  }
  if (Object.prototype.hasOwnProperty.call(src, "zero-work-guard") || Object.prototype.hasOwnProperty.call(src, "zeroWorkGuard")) {
    const raw = src["zero-work-guard"] != null ? src["zero-work-guard"] : src.zeroWorkGuard;
    checked.zeroWorkGuard = parseZeroWorkGuard(raw);
  }
  return checked;
}

/**
 * @param {unknown} raw
 * @returns {string}
 */
function parseStaticCheck(raw) {
  const text = textOf(raw).trim() || "off";
  if (text !== "off" && text !== "enforce" && text !== "report") {
    throw new InputError(`static-check must be off, enforce, or report; got ${JSON.stringify(raw)}`);
  }
  return text;
}

/**
 * @param {unknown} raw
 * @returns {string}
 */
function parseZeroWorkGuard(raw) {
  const text = textOf(raw).trim() || "off";
  if (text !== "off" && text !== "enforce" && text !== "report") {
    throw new InputError(`zero-work-guard must be off, enforce, or report; got ${JSON.stringify(raw)}`);
  }
  return text;
}

/**
 * @param {unknown} raw
 * @returns {string}
 */
function parseTestSelect(raw) {
  const text = textOf(raw).trim() || "off";
  if (text !== "off" && text !== "enforce" && text !== "report") {
    throw new InputError(`test-select must be off, enforce, or report; got ${JSON.stringify(raw)}`);
  }
  return text;
}

/**
 * @param {unknown} raw
 * @returns {string}
 */
function parseResultReuse(raw) {
  const text = textOf(raw).trim() || "off";
  if (text !== "off" && text !== "enforce" && text !== "report") {
    throw new InputError(`result-reuse must be off, enforce, or report; got ${JSON.stringify(raw)}`);
  }
  return text;
}

/**
 * Empty keeps tool defaults. Any other value must be an integer >= 1.
 * @param {unknown} raw
 * @returns {string}
 */
function parseMaxWorkers(raw) {
  const text = textOf(raw).trim();
  if (!text) {
    return "";
  }
  if (!/^[1-9][0-9]*$/.test(text)) {
    throw new InputError(`max-workers must be empty or an integer >= 1; got ${JSON.stringify(raw)}`);
  }
  return text;
}

/**
 * Workflow `if:` expressions compare raw input values, so a value that only
 * validates after trimming would select no step at all.
 *
 * @param {unknown} raw
 * @param {string} name
 * @param {(raw: unknown) => string} parse
 * @param {{ allowEmpty?: boolean }} [options]
 * @returns {string}
 */
function parseCanonical(raw, name, parse, options) {
  const text = textOf(raw);
  const value = parse(text);
  if (text === value || (text === "" && options && options.allowEmpty)) {
    return value;
  }
  throw new InputError(
    `${name} must be written exactly as ${JSON.stringify(value)} with no surrounding whitespace; got ${JSON.stringify(text)}`,
  );
}

module.exports = {
  parseCanonical,
  TRUE_ALIASES,
  FALSE_ALIASES,
  KNOWN_TOOLCHAINS,
  KNOWN_SHELLS,
  parseBoolean,
  parseEnum,
  parseShell,
  parseToolchains,
  parseRunsOn,
  resolveJobRunsOn,
  parseTrueFalse,
  parseNonNegativeInt,
  parsePositiveInt,
  parseStaticCheck,
  parseZeroWorkGuard,
  parseTestSelect,
  parseResultReuse,
  parseMaxWorkers,
  validateProvided,
};


/***/ },

/***/ 24
(module) {

module.exports = require("node:fs");

/***/ }

/******/ 	});
/************************************************************************/
/******/ 	// The module cache
/******/ 	var __webpack_module_cache__ = {};
/******/ 	
/******/ 	// The require function
/******/ 	function __nccwpck_require__(moduleId) {
/******/ 		// Check if module is in cache
/******/ 		var cachedModule = __webpack_module_cache__[moduleId];
/******/ 		if (cachedModule !== undefined) {
/******/ 			return cachedModule.exports;
/******/ 		}
/******/ 		// Create a new module (and put it into the cache)
/******/ 		var module = __webpack_module_cache__[moduleId] = {
/******/ 			// no module.id needed
/******/ 			// no module.loaded needed
/******/ 			exports: {}
/******/ 		};
/******/ 	
/******/ 		// Execute the module function
/******/ 		var threw = true;
/******/ 		try {
/******/ 			__webpack_modules__[moduleId](module, module.exports, __nccwpck_require__);
/******/ 			threw = false;
/******/ 		} finally {
/******/ 			if(threw) delete __webpack_module_cache__[moduleId];
/******/ 		}
/******/ 	
/******/ 		// Return the exports of the module
/******/ 		return module.exports;
/******/ 	}
/******/ 	
/************************************************************************/
/******/ 	/* webpack/runtime/asset-relocator-loader */
/******/ 	if (typeof __nccwpck_require__ !== 'undefined') __nccwpck_require__.ab = __dirname + "/";
/******/ 	
/************************************************************************/
/******/ 	
/******/ 	// startup
/******/ 	// Load entry module and return exports
/******/ 	// This entry module is referenced by other modules so it can't be inlined
/******/ 	var __webpack_exports__ = __nccwpck_require__(183);
/******/ 	module.exports = __webpack_exports__;
/******/ 	
/******/ })()
;