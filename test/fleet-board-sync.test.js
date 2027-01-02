"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {
  MISSING_TOKEN_MESSAGE,
  MISSING_CONFIG_MESSAGE,
  FIELD_STATUS,
  CONTENT_QUERY,
  syncFleetBoard,
  ownerDisplayName,
  createGraphqlClient,
  parseBoardConfig,
} = require("../lib/fleet-board-sync");
const { targetFromEvent } = require("../actions/fleet-board-sync/src/index");

const ROOT = path.resolve(__dirname, "..");
const PROJECT_ID = "PVT_xxx";
const STATUS_FIELD_ID = "PVTSSF_status_must_never_be_written";

const SAMPLE_CONFIG = {
  organization: "OwnerA",
  projectNumber: 1,
  projectId: PROJECT_ID,
  projectTitle: "Fleet Board",
  needsHuman: {
    fieldName: "Needs Human",
    fieldId: "PVTSSF_needs",
    labels: ["hold", "needs-human"],
    yesOption: "Yes",
    noOption: "No",
    options: { Yes: "opt_yes", No: "opt_no" },
  },
  owner: {
    fieldName: "Owner",
    fieldId: "PVTSSF_owner",
    labelPrefix: "owner:",
    slugDisplay: { ownera: "OwnerA", "chief-of-staff": "Chief of Staff" },
    options: { OwnerA: "opt_ownera" },
  },
  workstream: {
    fieldName: "Workstream",
    fieldId: "PVTSSF_work",
    options: { StreamA: "opt_stream" },
  },
  autoAddSkip: ["repo-a"],
  workstreamMap: { "repo-a": "StreamA", "repo-b": "StreamA" },
};

/**
 * GitHub returns this shape when a query asks for issue(number) on a pull request.
 * @type {{ data: { repository: { issue: null, pullRequest: { id: string } } }, errors: { type: string, path: string[], locations: { line: number, column: number }[], message: string }[] }}
 */
const GITHUB_ISSUE_NOT_FOUND = {
  data: {
    repository: {
      issue: null,
      pullRequest: { id: "PR_test" },
    },
  },
  errors: [
    {
      type: "NOT_FOUND",
      path: ["repository", "issue"],
      locations: [{ line: 3, column: 5 }],
      message: "Could not resolve to an Issue with the number of 20.",
    },
  ],
};

/**
 * @typedef {{ id: string, name: string, color: string, description: string }} Option
 * @typedef {{ id: string, name: string, options: Option[] }} Field
 */

function option(id, name) {
  return { id, name, color: "GRAY", description: "" };
}

function createWorld(overrides = {}) {
  const fields = {
    needsHuman: {
      id: "PVTSSF_needs",
      name: overrides.needsHumanField || "Needs Human",
      options: [option("opt_yes", "Yes"), option("opt_no", "No")],
    },
    owner: {
      id: "PVTSSF_owner",
      name: "Owner",
      options: [option("opt_ownera", "OwnerA"), option("opt_review", "Review")],
    },
    workstream: {
      id: "PVTSSF_work",
      name: "Workstream",
      options: [option("opt_stream", "StreamA")],
    },
    status: {
      id: STATUS_FIELD_ID,
      name: "Status",
      options: [option("todo", "Todo"), option("done", "Done")],
    },
  };

  const world = {
    labels: overrides.labels || [],
    contentId: overrides.contentId || "I_test",
    repo: overrides.repo || "repo-a",
    owner: overrides.owner || "OwnerA",
    number: overrides.number || 20,
    onProject: Boolean(overrides.onProject),
    itemId: overrides.itemId || "PVTI_item",
    values: { ...(overrides.values || {}) },
    fields,
    mutations: [],
    queries: [],
    nextOption: 1,
    labelsHasNextPage: Boolean(overrides.labelsHasNextPage),
    projectItemsHasNextPage: Boolean(overrides.projectItemsHasNextPage),
    fieldValuesHasNextPage: Boolean(overrides.fieldValuesHasNextPage),
    fieldsHasNextPage: Boolean(overrides.fieldsHasNextPage),
    treatAsPullRequest: Boolean(overrides.treatAsPullRequest),
  };

  /**
   * @param {string} query
   * @param {Record<string, unknown>} [variables]
   */
  world.graphql = async (query, variables = {}) => {
    world.queries.push(query);
    if (query.includes("addComment") || query.includes("addPullRequestReview")) {
      throw new Error("fleet-board-sync must never post comments");
    }
    if (query.includes("projectV2(number:")) {
      return {
        organization: {
          projectV2: {
            id: PROJECT_ID,
            title: "Fleet Board",
            fields: {
              pageInfo: { hasNextPage: world.fieldsHasNextPage },
              nodes: Object.values(world.fields),
            },
          },
        },
      };
    }
    if (query.includes("issue(number:") && query.includes("pullRequest(number:")) {
      const err = new Error(`fleet-board-sync: ${GITHUB_ISSUE_NOT_FOUND.errors[0].message}`);
      throw err;
    }
    if (query.includes("issueOrPullRequest(number:")) {
      const item = world.onProject
        ? {
            id: world.itemId,
            project: { id: PROJECT_ID },
            fieldValues: {
              pageInfo: { hasNextPage: world.fieldValuesHasNextPage },
              nodes: Object.entries(world.values).map(([fieldName, optionName]) => {
                const field = Object.values(world.fields).find((entry) => entry.name === fieldName);
                const selected = field
                  ? field.options.find((entry) => entry.name === optionName)
                  : null;
                return {
                  name: optionName,
                  optionId: selected ? selected.id : null,
                  updatedAt: overrides.updatedAt,
                  field: { id: field ? field.id : "", name: fieldName },
                };
              }),
            },
          }
        : null;
      return {
        repository: {
          issueOrPullRequest: {
            id: world.contentId,
            timelineItems: {
              nodes: (overrides.removed || []).map(([name, createdAt]) => ({ createdAt, label: { name } })),
            },
            labels: {
              pageInfo: { hasNextPage: world.labelsHasNextPage },
              nodes: world.labels.map((name) => ({ name })),
            },
            projectItems: {
              pageInfo: { hasNextPage: world.projectItemsHasNextPage },
              nodes: item ? [item] : [],
            },
          },
        },
      };
    }
    if (query.includes("addProjectV2ItemById")) {
      world.mutations.push({
        name: "addProjectV2ItemById",
        fieldName: null,
        fieldId: null,
        variables,
      });
      world.onProject = true;
      return { addProjectV2ItemById: { item: { id: world.itemId } } };
    }
    if (query.includes("updateProjectV2ItemFieldValue")) {
      const field = Object.values(world.fields).find((entry) => entry.id === variables.fieldId);
      world.mutations.push({
        name: "updateProjectV2ItemFieldValue",
        fieldName: field ? field.name : String(variables.fieldId),
        fieldId: variables.fieldId,
        variables,
      });
      if (field) {
        const selected = field.options.find((entry) => entry.id === variables.optionId);
        world.values[field.name] = selected ? selected.name : String(variables.optionId);
      }
      return { updateProjectV2ItemFieldValue: { projectV2Item: { id: world.itemId } } };
    }
    if (query.includes("clearProjectV2ItemFieldValue")) {
      const field = Object.values(world.fields).find((entry) => entry.id === variables.fieldId);
      world.mutations.push({
        name: "clearProjectV2ItemFieldValue",
        fieldName: field ? field.name : String(variables.fieldId),
        fieldId: variables.fieldId,
        variables,
      });
      if (field) {
        delete world.values[field.name];
      }
      return { clearProjectV2ItemFieldValue: { projectV2Item: { id: world.itemId } } };
    }
    if (query.includes("updateProjectV2Field")) {
      const field = Object.values(world.fields).find((entry) => entry.id === variables.fieldId);
      world.mutations.push({
        name: "updateProjectV2Field",
        fieldName: field ? field.name : String(variables.fieldId),
        fieldId: variables.fieldId,
        variables,
      });
      if (!field) {
        throw new Error("unknown field");
      }
      const incoming = /** @type {Option[]} */ (variables.options);
      field.options = incoming.map((entry) => {
        if (entry.id) {
          return {
            id: entry.id,
            name: entry.name,
            color: entry.color || "GRAY",
            description: entry.description || "",
          };
        }
        const created = option(`new${world.nextOption}`, entry.name);
        world.nextOption += 1;
        return created;
      });
      return { updateProjectV2Field: { projectV2Field: { options: field.options } } };
    }
    throw new Error(`unexpected query: ${query}`);
  };

  return world;
}

/**
 * @param {ReturnType<typeof createWorld>} world
 * @param {Record<string, unknown>} [extra]
 */
function sync(world, extra = {}) {
  return syncFleetBoard({
    token: "test-token",
    owner: world.owner,
    repo: world.repo,
    number: world.number,
    graphql: world.graphql,
    log: () => {},
    config: SAMPLE_CONFIG,
    ...extra,
  });
}

function assertNoStatusMutation(world) {
  for (const mutation of world.mutations) {
    assert.notEqual(mutation.fieldName, FIELD_STATUS);
    assert.notEqual(mutation.fieldId, STATUS_FIELD_ID);
    const vars = mutation.variables || {};
    assert.notEqual(vars.fieldId, STATUS_FIELD_ID);
  }
}

function assertNoCommentMutation(world) {
  for (const query of world.queries) {
    assert.equal(query.includes("addComment"), false);
    assert.equal(query.includes("comment"), false);
  }
}

describe("fleet-board-sync", () => {
  it("maps owner slugs to display names", () => {
    assert.equal(ownerDisplayName("ownera", { ownera: "OwnerA" }), "OwnerA");
    assert.equal(ownerDisplayName("chief-of-staff"), "Chief of Staff");
  });

  it("fails closed when board config is missing", async () => {
    await assert.rejects(
      () =>
        syncFleetBoard({
          token: "test-token",
          owner: "OwnerA",
          repo: "repo-a",
          number: 20,
        }),
      (err) => {
        assert.equal(err.message, MISSING_CONFIG_MESSAGE);
        return true;
      },
    );
    assert.throws(() => parseBoardConfig(""), (err) => {
      assert.equal(err.message, MISSING_CONFIG_MESSAGE);
      return true;
    });
  });

  it("loads a pull request through issueOrPullRequest and does not use the dual issue query", async () => {
    assert.match(CONTENT_QUERY, /issueOrPullRequest\(number:/);
    assert.equal(CONTENT_QUERY.includes("issue(number:"), false);
    assert.equal(/\bpullRequest\(number:/.test(CONTENT_QUERY), false);

    const world = createWorld({ labels: ["hold"], treatAsPullRequest: true });
    await sync(world);
    assert.equal(world.mutations[0].name, "addProjectV2ItemById");
    assert.ok(world.queries.some((query) => query.includes("issueOrPullRequest(number:")));
    assert.equal(
      world.queries.some((query) => query.includes("issue(number:") && query.includes("pullRequest(number:")),
      false,
    );
    assertNoStatusMutation(world);
    assertNoCommentMutation(world);

    const graphql = createGraphqlClient("test-token", async () => ({
      ok: true,
      status: 200,
      statusText: "OK",
      json: async () => GITHUB_ISSUE_NOT_FOUND,
    }));
    await assert.rejects(
      () => graphql("query { repository { issue(number: 20) { id } pullRequest(number: 20) { id } } }"),
      (err) => {
        assert.match(err.message, /Could not resolve to an Issue with the number of 20/);
        return true;
      },
    );
  });

  it("adds the item and sets Needs Human Yes when a trigger label is present", async () => {
    const world = createWorld({ labels: ["hold"] });
    await sync(world);
    assert.equal(world.mutations[0].name, "addProjectV2ItemById");
    assert.equal(world.values["Needs Human"], "Yes");
    assertNoStatusMutation(world);
    assertNoCommentMutation(world);
  });

  it("sets Needs Human Yes for needs-human and No when trigger labels are gone", async () => {
    const yesWorld = createWorld({ labels: ["needs-human"], onProject: true });
    await sync(yesWorld);
    assert.equal(yesWorld.values["Needs Human"], "Yes");

    const noWorld = createWorld({
      labels: [],
      onProject: true,
      values: { "Needs Human": "Yes", Workstream: "StreamA" },
    });
    await sync(noWorld, { eventAction: "unlabeled", removedLabel: "needs-human" });
    assert.equal(noWorld.values["Needs Human"], "No");
    assertNoStatusMutation(yesWorld);
    assertNoStatusMutation(noWorld);
  });

  it("uses a configurable escalate field name and trigger labels", async () => {
    const world = createWorld({
      labels: ["escalate"],
      onProject: true,
      needsHumanField: "Escalate",
    });
    await sync(world, {
      config: {
        ...SAMPLE_CONFIG,
        needsHuman: {
          ...SAMPLE_CONFIG.needsHuman,
          fieldName: "Escalate",
          labels: ["escalate"],
        },
      },
    });
    assert.equal(world.values.Escalate, "Yes");
    assertNoStatusMutation(world);
  });

  it("sets Owner from owner:<bot> and clears it when no owner label remains", async () => {
    const setWorld = createWorld({ labels: ["owner:ownera"], onProject: true });
    await sync(setWorld);
    assert.equal(setWorld.values.Owner, "OwnerA");

    const clearWorld = createWorld({
      labels: [],
      onProject: true,
      values: { Owner: "OwnerA", "Needs Human": "No", Workstream: "StreamA" },
    });
    await sync(clearWorld, { eventAction: "unlabeled", removedLabel: "owner:ownera" });
    assert.equal(clearWorld.values.Owner, undefined);
    assert.ok(clearWorld.mutations.some((entry) => entry.name === "clearProjectV2ItemFieldValue"));
    assertNoStatusMutation(setWorld);
    assertNoStatusMutation(clearWorld);
  });

  it("creates a missing Owner option and keeps existing option ids", async () => {
    const world = createWorld({ labels: ["owner:new-bot"], onProject: true });
    const before = world.fields.owner.options.map((entry) => entry.id);
    await sync(world);
    const create = world.mutations.find((entry) => entry.name === "updateProjectV2Field");
    assert.ok(create);
    assert.equal(create.fieldName, "Owner");
    const kept = create.variables.options.filter((entry) => entry.id).map((entry) => entry.id);
    assert.deepEqual(kept, before);
    assert.equal(world.values.Owner, "New Bot");
    assertNoStatusMutation(world);
  });

  it("sets Workstream from the repository mapping", async () => {
    const world = createWorld({ labels: [], onProject: true });
    await sync(world);
    assert.equal(world.values.Workstream, "StreamA");
    assertNoStatusMutation(world);
  });

  it("skips writes when the project already matches the labels", async () => {
    const world = createWorld({
      labels: ["hold", "owner:ownera"],
      onProject: true,
      values: { "Needs Human": "Yes", Owner: "OwnerA", Workstream: "StreamA" },
    });
    const result = await sync(world);
    assert.equal(result.intents.length, 0);
    assert.equal(world.mutations.length, 0);
    assertNoStatusMutation(world);
  });

  it("fails loudly when the token is missing", async () => {
    await assert.rejects(
      () =>
        syncFleetBoard({
          token: "",
          config: SAMPLE_CONFIG,
          owner: "OwnerA",
          repo: "repo-a",
          number: 20,
        }),
      (err) => {
        assert.equal(err.message, MISSING_TOKEN_MESSAGE);
        return true;
      },
    );

    const cli = spawnSync(
      process.execPath,
      [
        path.join(ROOT, "actions/fleet-board-sync/src/index.js"),
        "--dry-run",
        "--owner",
        "OwnerA",
        "--repo",
        "repo-a",
        "--number",
        "20",
        "--config",
        JSON.stringify(SAMPLE_CONFIG),
      ],
      { encoding: "utf8", env: { ...process.env, FLEET_PROJECT_TOKEN: "" } },
    );
    assert.notEqual(cli.status, 0);
    assert.match(cli.stderr, /FLEET_PROJECT_TOKEN is missing/);
  });

  it("prints intended mutations in dry-run and does not write", async () => {
    const world = createWorld({ labels: ["hold"] });
    /** @type {string[]} */
    const lines = [];
    const result = await sync(world, {
      dryRun: true,
      log: (message) => lines.push(message),
    });
    assert.equal(result.dryRun, true);
    assert.equal(world.mutations.length, 0);
    assert.equal(world.onProject, false);
    assert.ok(lines.some((line) => line.includes("dry-run")));
    assert.ok(lines.some((line) => line.includes("addProjectV2ItemById")));
    assertNoStatusMutation(world);
    assertNoCommentMutation(world);
  });

  it("does not auto-add when auto-add is false", async () => {
    const world = createWorld({ labels: [], repo: "repo-b" });
    await sync(world, { autoAdd: false, eventAction: "opened" });
    assert.equal(world.mutations.length, 0);
    assert.equal(world.onProject, false);
  });

  it("auto-adds a newly opened repo-b issue when auto-add is true", async () => {
    const world = createWorld({ labels: [], repo: "repo-b" });
    await sync(world, { autoAdd: true, eventAction: "opened" });
    assert.equal(world.mutations[0].name, "addProjectV2ItemById");
    assert.equal(world.values.Workstream, "StreamA");
    assert.equal(world.values["Needs Human"], "No");
    assertNoStatusMutation(world);
  });

  it("does not auto-add skip-list repositories even when auto-add is true", async () => {
    const world = createWorld({ labels: [], repo: "repo-a" });
    await sync(world, { autoAdd: true, eventAction: "opened" });
    assert.equal(world.mutations.length, 0);
    assert.equal(world.onProject, false);
  });

  it("still adds skip-list items for a trigger label because add is idempotent", async () => {
    const world = createWorld({ labels: ["hold"], repo: "repo-a" });
    await sync(world, { autoAdd: true, eventAction: "opened" });
    assert.equal(world.mutations[0].name, "addProjectV2ItemById");
    assertNoStatusMutation(world);
  });

  it("fails closed when a connection has a next page past the documented limits", async () => {
    await assert.rejects(() => sync(createWorld({ labels: ["hold"], labelsHasNextPage: true })), /labels has more than 100/);
    await assert.rejects(
      () => sync(createWorld({ labels: ["hold"], projectItemsHasNextPage: true })),
      /projectItems has more than 30/,
    );
    await assert.rejects(
      () =>
        sync(
          createWorld({
            labels: [],
            onProject: true,
            fieldValuesHasNextPage: true,
          }),
        ),
      /fieldValues has more than 30/,
    );
    await assert.rejects(() => sync(createWorld({ labels: ["hold"], fieldsHasNextPage: true })), /fields has more than 50/);
  });

  it("never writes Status across add, toggle, owner, workstream, and auto-add", async () => {
    const worlds = [
      createWorld({ labels: ["hold"] }),
      createWorld({ labels: ["needs-human"], onProject: true }),
      createWorld({
        labels: [],
        onProject: true,
        values: { "Needs Human": "Yes", Owner: "Review", Status: "Todo" },
      }),
      createWorld({ labels: ["owner:review"], onProject: true, values: { Status: "Todo" } }),
      createWorld({ labels: ["owner:brand-new"], onProject: true }),
      createWorld({ labels: [], repo: "repo-b" }),
    ];
    await sync(worlds[0]);
    await sync(worlds[1]);
    await sync(worlds[2], { eventAction: "unlabeled", removedLabel: "hold" });
    await sync(worlds[3]);
    await sync(worlds[4]);
    await sync(worlds[5], { autoAdd: true, eventAction: "reopened" });
    for (const world of worlds) {
      assertNoStatusMutation(world);
      assertNoCommentMutation(world);
    }
    assert.equal(worlds[2].values.Status, "Todo");
    assert.equal(worlds[3].values.Status, "Todo");
  });

  it("leaves board-set Needs Human and Owner alone when labels do not assert", async () => {
    const events = [
      { eventAction: "opened" },
      { eventAction: "edited" },
      { eventAction: "synchronize" },
      { eventAction: "labeled", labels: ["bug"] },
    ];
    for (const event of events) {
      const world = createWorld({
        labels: event.labels || [],
        onProject: true,
        values: { "Needs Human": "Yes", Owner: "Review", Workstream: "StreamA" },
      });
      const result = await sync(world, { eventAction: event.eventAction });
      assert.equal(
        result.intents.some(
          (intent) =>
            (intent.kind === "set" || intent.kind === "clear") &&
            (intent.fieldName === "Needs Human" || intent.fieldName === "Owner"),
        ),
        false,
      );
      assert.equal(world.values["Needs Human"], "Yes");
      assert.equal(world.values.Owner, "Review");
      assertNoStatusMutation(world);
    }
  });

  it("reconciles a stale Yes and Owner left by a cancelled unlabeled run", async () => {
    const world = createWorld({
      labels: ["bug"],
      onProject: true,
      values: { "Needs Human": "Yes", Owner: "OwnerA", Workstream: "StreamA" },
      updatedAt: "2027-01-01T10:00:00Z",
      removed: [["hold", "2027-01-01T11:00:00Z"], ["owner:ownera", "2027-01-01T11:00:00Z"]],
    });
    await sync(world, { eventAction: "labeled", removedLabel: "bug" });
    assert.equal(world.values["Needs Human"], "No");
    assert.equal(world.values.Owner, undefined);
  });

  it("keeps values set on the board after a removal or that differ from the removed owner", async () => {
    const later = createWorld({
      onProject: true,
      values: { "Needs Human": "Yes", Owner: "OwnerA", Workstream: "StreamA" },
      updatedAt: "2027-01-01T12:00:00Z",
      removed: [["hold", "2027-01-01T11:00:00Z"], ["owner:ownera", "2027-01-01T11:00:00Z"]],
    });
    await sync(later, { eventAction: "reopened" });
    assert.equal(later.values["Needs Human"], "Yes");
    assert.equal(later.values.Owner, "OwnerA");
    const other = createWorld({
      onProject: true,
      values: { Owner: "Review", Workstream: "StreamA" },
      updatedAt: "2027-01-01T10:00:00Z",
      removed: [["owner:ownera", "2027-01-01T11:00:00Z"]],
    });
    await sync(other, { eventAction: "reopened" });
    assert.equal(other.values.Owner, "Review");
  });

  it("sets Needs Human No when an unlabeled event removes a trigger label", async () => {
    const world = createWorld({
      labels: [],
      onProject: true,
      values: { "Needs Human": "Yes", Workstream: "StreamA" },
    });
    const result = await sync(world, { eventAction: "unlabeled", removedLabel: "hold" });
    assert.equal(world.values["Needs Human"], "No");
    assert.ok(
      result.intents.some(
        (intent) => intent.kind === "set" && intent.fieldName === "Needs Human" && intent.optionName === "No",
      ),
    );
    assertNoStatusMutation(world);
  });

  it("sets Owner to the remaining owner label when one owner label is removed", async () => {
    const world = createWorld({
      labels: ["owner:ownera"],
      onProject: true,
      values: { Owner: "Forge", Workstream: "StreamA", "Needs Human": "Yes" },
    });
    world.fields.owner.options.push(option("opt_forge", "Forge"));
    await sync(world, { eventAction: "unlabeled", removedLabel: "owner:forge" });
    assert.equal(world.values.Owner, "OwnerA");
    assert.equal(world.values["Needs Human"], "Yes");
    assertNoStatusMutation(world);
  });

  it("clears Owner when an unlabeled event removes the last owner label", async () => {
    const world = createWorld({
      labels: [],
      onProject: true,
      values: { Owner: "OwnerA", "Needs Human": "Yes", Workstream: "StreamA" },
    });
    await sync(world, { eventAction: "unlabeled", removedLabel: "owner:ownera" });
    assert.equal(world.values.Owner, undefined);
    assert.equal(world.values["Needs Human"], "Yes");
    assert.ok(world.mutations.some((entry) => entry.name === "clearProjectV2ItemFieldValue"));
    assertNoStatusMutation(world);
  });

  it("sets Needs Human No when this run newly auto-adds an item", async () => {
    const world = createWorld({ labels: [], repo: "repo-b" });
    await sync(world, { autoAdd: true, eventAction: "opened" });
    assert.equal(world.mutations[0].name, "addProjectV2ItemById");
    assert.equal(world.values["Needs Human"], "No");
    assertNoStatusMutation(world);
  });

  it("reads the removed label from the event payload", () => {
    const eventPath = path.join(os.tmpdir(), `fleet-board-unlabeled-event-${process.pid}.json`);
    fs.writeFileSync(
      eventPath,
      JSON.stringify({
        action: "unlabeled",
        repository: { full_name: "OwnerA/repo-a", name: "repo-a", owner: { login: "OwnerA" } },
        issue: { number: 20 },
        label: { name: "hold" },
      }),
    );
    try {
      assert.deepEqual(targetFromEvent(eventPath), {
        owner: "OwnerA",
        repo: "repo-a",
        number: 20,
        action: "unlabeled",
        removedLabel: "hold",
      });
    } finally {
      fs.unlinkSync(eventPath);
    }
  });

  it("does not hardcode a private runner in the reusable workflow", () => {
    const workflow = fs.readFileSync(path.join(ROOT, ".github/workflows/fleet-board-sync.yml"), "utf8");
    assert.match(workflow, /runs-on:/);
    assert.match(
      workflow,
      /fromJSON\(inputs\.runs-on != '' && inputs\.runs-on \|\| \(github\.event\.repository\.private && '\["self-hosted"\]' \|\| '\["ubuntu-latest"\]'\)\)/,
    );
    assert.equal(/^\s+runs-on: ubuntu-latest\s*$/m.test(workflow), false);
  });
});
