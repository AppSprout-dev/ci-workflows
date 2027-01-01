"use strict";

const fs = require("node:fs");
const path = require("node:path");

const TOKEN_SECRET_NAME = "FLEET_PROJECT_TOKEN";
const CONFIG_VAR_NAME = "FLEET_BOARD_CONFIG";
const MISSING_TOKEN_MESSAGE =
  "fleet-board-sync: FLEET_PROJECT_TOKEN is missing. Pass the organization secret FLEET_PROJECT_TOKEN to this workflow. A fine-grained PAT needs organization Projects: Read and write, plus repository Issues: Read and Pull requests: Read on all organization repositories (Metadata: Read is required). A GitHub App needs organization Projects: Read and write, plus repository Issues: Read and Pull requests: Read, installed on all organization repositories.";
const MISSING_CONFIG_MESSAGE =
  "fleet-board-sync: board config is missing. Pass config JSON or set the organization variable FLEET_BOARD_CONFIG. The config must include organization, projectNumber, projectId, field ids, option id maps, and autoAddSkip.";

const FIELD_NEEDS_JASON = "Needs Jason";
const FIELD_OWNER = "Owner";
const FIELD_WORKSTREAM = "Workstream";
const FIELD_STATUS = "Status";
const ALLOWED_WRITE_FIELDS = [FIELD_NEEDS_JASON, FIELD_OWNER, FIELD_WORKSTREAM];
const AUTO_ADD_ACTIONS = ["opened", "reopened"];

/** @type {Record<string, string>} */
const OWNER_SLUG_DISPLAY = {
  sbir: "SBIR",
};

const PROJECT_QUERY = `
query($organization: String!, $number: Int!) {
  organization(login: $organization) {
    projectV2(number: $number) {
      id
      title
      fields(first: 50) {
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

const CONTENT_QUERY = `
query($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) {
    issue(number: $number) {
      id
      labels(first: 100) { nodes { name } }
      projectItems(first: 30) {
        nodes {
          id
          project { id }
          fieldValues(first: 30) {
            nodes {
              ... on ProjectV2ItemFieldSingleSelectValue {
                name
                optionId
                field { ... on ProjectV2FieldCommon { id name } }
              }
            }
          }
        }
      }
    }
    pullRequest(number: $number) {
      id
      labels(first: 100) { nodes { name } }
      projectItems(first: 30) {
        nodes {
          id
          project { id }
          fieldValues(first: 30) {
            nodes {
              ... on ProjectV2ItemFieldSingleSelectValue {
                name
                optionId
                field { ... on ProjectV2FieldCommon { id name } }
              }
            }
          }
        }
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
 * @typedef {{ fieldId: string, fieldName: string, optionId: string | null, optionName: string | null }} FieldValue
 * @typedef {{ id: string, projectId: string, values: Record<string, FieldValue> }} ProjectItem
 * @typedef {{ id: string, labels: string[], items: ProjectItem[] }} ContentNode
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
 * @param {string} label
 * @returns {string}
 */
function normalizeLabel(label) {
  return textOf(label).toLowerCase();
}

/**
 * @param {string[]} labels
 * @returns {boolean}
 */
function needsJason(labels) {
  return labels.some((label) => {
    const name = normalizeLabel(label);
    return name === "hold" || name === "owner:jason";
  });
}

/**
 * @param {string[]} labels
 * @returns {string[]}
 */
function ownerSlugs(labels) {
  /** @type {string[]} */
  const slugs = [];
  for (const label of labels) {
    const name = normalizeLabel(label);
    if (!name.startsWith("owner:")) {
      continue;
    }
    const slug = name.slice("owner:".length).trim();
    if (slug) {
      slugs.push(slug);
    }
  }
  return slugs.sort();
}

/**
 * @param {string} slug
 * @returns {string}
 */
function ownerDisplayName(slug) {
  const key = textOf(slug).toLowerCase();
  if (OWNER_SLUG_DISPLAY[key]) {
    return OWNER_SLUG_DISPLAY[key];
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
 */
function assertWritableField(fieldName) {
  const name = textOf(fieldName);
  if (name.toLowerCase() === FIELD_STATUS.toLowerCase()) {
    throw new Error("fleet-board-sync: refusing to write the Status field; built-in project workflows own Status");
  }
  if (!ALLOWED_WRITE_FIELDS.some((allowed) => allowed.toLowerCase() === name.toLowerCase())) {
    throw new Error(`fleet-board-sync: refusing to write field "${name}"`);
  }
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
 * @param {string} fieldName
 * @param {string} resolvedId
 * @param {Record<string, string>} expectedFieldIds
 * @param {(message: string) => void} log
 */
function noteExpectedId(fieldName, resolvedId, expectedFieldIds, log) {
  const expected = expectedFieldIds[fieldName];
  if (expected && resolvedId !== expected) {
    log(
      `fleet-board-sync: field ${fieldName} resolved to ${resolvedId} (expected ${expected})`,
    );
  }
}

/**
 * @param {string} fieldName
 * @param {string} optionName
 * @param {string} resolvedId
 * @param {Record<string, Record<string, string>>} expectedOptionIds
 * @param {(message: string) => void} log
 */
function noteExpectedOptionId(fieldName, optionName, resolvedId, expectedOptionIds, log) {
  const expectedMap = expectedOptionIds[fieldName];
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
 * @param {unknown} value
 * @param {string} label
 * @returns {Record<string, string>}
 */
function requireStringMap(value, label) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`fleet-board-sync: config.${label} must be an object of name to id`);
  }
  /** @type {Record<string, string>} */
  const out = {};
  for (const [key, mapped] of Object.entries(value)) {
    const name = textOf(key);
    const id = textOf(mapped);
    if (name && id) {
      out[name] = id;
    }
  }
  return out;
}

/**
 * @param {unknown} raw
 * @returns {{
 *   organization: string,
 *   projectNumber: number,
 *   projectId: string,
 *   projectTitle: string,
 *   fieldIds: Record<string, string>,
 *   optionIds: Record<string, Record<string, string>>,
 *   autoAddSkip: string[],
 *   workstreamMap: Record<string, string>
 * }}
 */
function parseBoardConfig(raw) {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    return parseBoardConfig(JSON.stringify(raw));
  }
  const text = textOf(raw);
  if (!text) {
    throw new Error(MISSING_CONFIG_MESSAGE);
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("fleet-board-sync: board config must be JSON");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(MISSING_CONFIG_MESSAGE);
  }
  const organization = textOf(parsed.organization);
  const projectNumber = Number(parsed.projectNumber);
  const projectId = textOf(parsed.projectId);
  const projectTitle = textOf(parsed.projectTitle);
  const fields = parsed.fields && typeof parsed.fields === "object" ? parsed.fields : null;
  const options = parsed.options && typeof parsed.options === "object" ? parsed.options : null;
  if (!organization || !Number.isInteger(projectNumber) || projectNumber <= 0 || !projectId) {
    throw new Error(MISSING_CONFIG_MESSAGE);
  }
  if (!fields || !options) {
    throw new Error(MISSING_CONFIG_MESSAGE);
  }
  const needsJason = fields.needsJason || fields["Needs Jason"] || {};
  const owner = fields.owner || fields.Owner || {};
  const workstream = fields.workstream || fields.Workstream || {};
  const fieldIds = {
    [FIELD_NEEDS_JASON]: textOf(needsJason.id || needsJason),
    [FIELD_OWNER]: textOf(owner.id || owner),
    [FIELD_WORKSTREAM]: textOf(workstream.id || workstream),
  };
  if (!fieldIds[FIELD_NEEDS_JASON] || !fieldIds[FIELD_OWNER] || !fieldIds[FIELD_WORKSTREAM]) {
    throw new Error(MISSING_CONFIG_MESSAGE);
  }
  if (!Object.prototype.hasOwnProperty.call(parsed, "autoAddSkip")) {
    throw new Error(MISSING_CONFIG_MESSAGE);
  }
  return {
    organization,
    projectNumber,
    projectId,
    projectTitle,
    fieldIds,
    optionIds: {
      [FIELD_NEEDS_JASON]: requireStringMap(options.needsJason || options["Needs Jason"], "options.needsJason"),
      [FIELD_OWNER]: requireStringMap(options.owner || options.Owner, "options.owner"),
      [FIELD_WORKSTREAM]: requireStringMap(
        options.workstream || options.Workstream,
        "options.workstream",
      ),
    },
    autoAddSkip: parseSkipList(parsed.autoAddSkip),
    workstreamMap: parsed.workstreamMap ? normalizeWorkstreamMap(parsed.workstreamMap) : {},
  };
}

/**
 * @param {string} raw
 * @returns {Record<string, string>}
 */
function parseWorkstreamMapText(raw) {
  const text = textOf(raw);
  if (!text) {
    return {};
  }
  if (text.startsWith("{")) {
    const parsed = JSON.parse(text);
    return normalizeWorkstreamMap(parsed);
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
 * @param {unknown} value
 * @returns {Record<string, string>}
 */
function normalizeWorkstreamMap(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("fleet-board-sync: workstream map must be a JSON object or YAML mapping");
  }
  /** @type {Record<string, string>} */
  const out = {};
  for (const [key, mapped] of Object.entries(value)) {
    const repo = textOf(key);
    const name = textOf(mapped);
    if (repo && name) {
      out[repo] = name;
    }
  }
  return out;
}

/**
 * @param {string} filePath
 * @returns {Record<string, string>}
 */
function loadWorkstreamMapFile(filePath) {
  const resolved = path.resolve(filePath);
  const raw = fs.readFileSync(resolved, "utf8");
  if (resolved.endsWith(".json")) {
    return normalizeWorkstreamMap(JSON.parse(raw));
  }
  return parseWorkstreamMapText(raw);
}

/**
 * @returns {Record<string, string>}
 */
function defaultWorkstreamMap() {
  return {};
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
  const labels = (((node.labels || {}).nodes) || [])
    .map(/** @param {{ name?: string } | null} item */ (item) => textOf(item && item.name))
    .filter(Boolean);
  /** @type {ProjectItem[]} */
  const items = [];
  for (const item of ((node.projectItems || {}).nodes) || []) {
    if (!item || !item.id) {
      continue;
    }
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
      };
    }
    items.push({
      id: textOf(item.id),
      projectId: textOf(item.project && item.project.id),
      values,
    });
  }
  return { id: textOf(node.id), labels, items };
}

/**
 * @param {(query: string, variables?: Record<string, unknown>) => Promise<any>} graphql
 * @param {string} organization
 * @param {number} projectNumber
 * @param {string} expectedProjectId
 * @param {string} expectedTitle
 */
async function loadProject(graphql, organization, projectNumber, expectedProjectId, expectedTitle) {
  const data = await graphql(PROJECT_QUERY, { organization, number: projectNumber });
  const project = data && data.organization && data.organization.projectV2;
  if (!project || !project.id) {
    throw new Error(
      `fleet-board-sync: could not resolve project ${organization}#${projectNumber}`,
    );
  }
  if (expectedProjectId && project.id !== expectedProjectId) {
    throw new Error(
      `fleet-board-sync: project ${organization}#${projectNumber} resolved to ${project.id}, expected ${expectedProjectId}`,
    );
  }
  if (expectedTitle && textOf(project.title) !== expectedTitle) {
    throw new Error(
      `fleet-board-sync: project ${organization}#${projectNumber} title is "${textOf(project.title)}", expected "${expectedTitle}"`,
    );
  }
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
  const content = contentFromNode(repository.issue) || contentFromNode(repository.pullRequest);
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
 * @param {{
 *   token: string,
 *   organization?: string,
 *   projectNumber?: number,
 *   expectedProjectId?: string,
 *   expectedProjectTitle?: string,
 *   owner: string,
 *   repo: string,
 *   number: number,
 *   workstreamMap?: Record<string, string>,
 *   dryRun?: boolean,
 *   autoAdd?: boolean,
 *   autoAddSkip?: string[] | string,
 *   eventAction?: string,
 *   config?: string | Record<string, unknown>,
 *   graphql?: (query: string, variables?: Record<string, unknown>) => Promise<any>,
 *   log?: (message: string) => void
 * }} input
 */
async function syncFleetBoard(input) {
  const log = input.log || ((message) => process.stdout.write(`${message}\n`));
  const token = requireToken(input.token);
  const config = parseBoardConfig(input.config);
  const organization = textOf(input.organization) || config.organization;
  const projectNumber = Number(input.projectNumber || config.projectNumber);
  const expectedProjectId = textOf(input.expectedProjectId) || config.projectId;
  const expectedTitle = textOf(input.expectedProjectTitle) || config.projectTitle;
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
  const workstreamMap =
    input.workstreamMap && Object.keys(input.workstreamMap).length
      ? input.workstreamMap
      : Object.keys(config.workstreamMap).length
        ? config.workstreamMap
        : defaultWorkstreamMap();
  if (!owner || !repo || !Number.isInteger(number) || number <= 0) {
    throw new Error("fleet-board-sync: owner, repo, and a positive issue or pull request number are required");
  }

  const graphql = input.graphql || createGraphqlClient(token);
  const project = await loadProject(
    graphql,
    organization,
    projectNumber,
    expectedProjectId,
    expectedTitle,
  );
  const content = await loadContent(graphql, owner, repo, number);
  const needsJasonField = findFieldByName(project.fields, FIELD_NEEDS_JASON);
  const ownerField = findFieldByName(project.fields, FIELD_OWNER);
  const workstreamField = findFieldByName(project.fields, FIELD_WORKSTREAM);
  noteExpectedId(FIELD_NEEDS_JASON, needsJasonField.id, config.fieldIds, log);
  noteExpectedId(FIELD_OWNER, ownerField.id, config.fieldIds, log);
  noteExpectedId(FIELD_WORKSTREAM, workstreamField.id, config.fieldIds, log);

  let item =
    content.items.find((entry) => entry.projectId === project.id) || null;
  const wantsJason = needsJason(content.labels);
  const slugs = ownerSlugs(content.labels);
  const ownerName = slugs.length ? ownerDisplayName(slugs[0]) : "";
  const workstreamName = textOf(workstreamMap[repo]);

  /** @type {Intent[]} */
  const intents = [];

  const autoAddNow = shouldAutoAdd(autoAdd, eventAction, repo, autoAddSkip);
  if ((wantsJason || autoAddNow) && !item) {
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
    assertWritableField(field.name);
    const existing = findOptionByName(field.options, optionName);
    if (existing) {
      noteExpectedOptionId(field.name, existing.name, existing.id, config.optionIds, log);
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
      throw new Error(
        `fleet-board-sync: option "${optionName}" was not found on field ${field.name}`,
      );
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

  const itemWillExist = Boolean(item) || wantsJason || autoAddNow;
  if (itemWillExist) {
    if (wantsJason) {
      planSelect(needsJasonField, "Yes", false);
    } else if (item || autoAddNow) {
      planSelect(needsJasonField, "No", false);
    }

    if (ownerName) {
      planSelect(ownerField, ownerName, true);
    } else if (item && currentValue(item, FIELD_OWNER) && currentValue(item, FIELD_OWNER)?.optionId) {
      assertWritableField(ownerField.name);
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
      assertWritableField(intent.fieldName);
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
      assertWritableField(intent.fieldName);
    }
    switch (intent.kind) {
      case "add": {
        const data = await graphql(ADD_ITEM_MUTATION, {
          projectId: intent.projectId,
          contentId: intent.contentId,
        });
        const addedId = textOf(data && data.addProjectV2ItemById && data.addProjectV2ItemById.item && data.addProjectV2ItemById.item.id);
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
  FIELD_NEEDS_JASON,
  FIELD_OWNER,
  FIELD_WORKSTREAM,
  FIELD_STATUS,
  requireToken,
  needsJason,
  ownerSlugs,
  ownerDisplayName,
  findOptionByName,
  parseWorkstreamMapText,
  loadWorkstreamMapFile,
  defaultWorkstreamMap,
  parseSkipList,
  parseBoardConfig,
  shouldAutoAdd,
  assertWritableField,
  createGraphqlClient,
  formatIntent,
  syncFleetBoard,
};
