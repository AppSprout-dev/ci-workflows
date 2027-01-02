"use strict";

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
