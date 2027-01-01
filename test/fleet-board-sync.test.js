"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const path = require("node:path");
const {
  MISSING_CONFIG_MESSAGE,
  MISSING_TOKEN_MESSAGE,
  FIELD_STATUS,
  parseBoardConfig,
  syncFleetBoard,
  ownerDisplayName,
} = require("../lib/fleet-board-sync");

const ROOT = path.resolve(__dirname, "..");
const PROJECT_ID = "PVT_xxx";
const STATUS_FIELD_ID = "PVTSSF_status_must_never_be_written";
const BOARD_CONFIG = {
  organization: "example-org",
  projectNumber: 1,
  projectId: PROJECT_ID,
  projectTitle: "Fleet Board",
  fields: {
    needsJason: "PVTSSF_needs_jason",
    owner: "PVTSSF_owner",
    workstream: "PVTSSF_workstream",
  },
  options: {
    needsJason: { Yes: "opt_yes", No: "opt_no" },
    owner: {
      OwnerA: "opt_ownera",
      SBIR: "opt_sbir",
      "Chief of Staff": "opt_cos",
      Review: "opt_review",
      Forge: "opt_forge",
      Ops: "opt_ops",
      Jason: "opt_jason",
    },
    workstream: {
      ProductA: "opt_producta",
      "Fleet/CI": "opt_fleetci",
    },
  },
  autoAddSkip: ["repo-skip"],
  workstreamMap: { "repo-a": "Fleet/CI", "repo-b": "ProductA" },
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
    needsJason: {
      id: "PVTSSF_needs_jason",
      name: "Needs Jason",
      options: [option("opt_yes", "Yes"), option("opt_no", "No")],
    },
    owner: {
      id: "PVTSSF_owner",
      name: "Owner",
      options: [
        option("opt_ownera", "OwnerA"),
        option("opt_sbir", "SBIR"),
        option("opt_cos", "Chief of Staff"),
        option("opt_review", "Review"),
        option("opt_forge", "Forge"),
        option("opt_ops", "Ops"),
        option("opt_jason", "Jason"),
      ],
    },
    workstream: {
      id: "PVTSSF_workstream",
      name: "Workstream",
      options: [option("opt_producta", "ProductA"), option("opt_fleetci", "Fleet/CI")],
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
    owner: overrides.owner || "example-org",
    number: overrides.number || 20,
    onProject: Boolean(overrides.onProject),
    itemId: overrides.itemId || "PVTI_item",
    values: { ...(overrides.values || {}) },
    fields,
    mutations: [],
    nextOption: 1,
  };

  /**
   * @param {string} query
   * @param {Record<string, unknown>} [variables]
   */
  world.graphql = async (query, variables = {}) => {
    if (query.includes("projectV2(number:")) {
      return {
        organization: {
          projectV2: {
            id: PROJECT_ID,
            title: "Fleet Board",
            fields: {
              nodes: Object.values(world.fields),
            },
          },
        },
      };
    }
    if (query.includes("issue(number:")) {
      const item = world.onProject
        ? {
            id: world.itemId,
            project: { id: PROJECT_ID },
            fieldValues: {
              nodes: Object.entries(world.values).map(([fieldName, optionName]) => {
                const field = Object.values(world.fields).find((entry) => entry.name === fieldName);
                const selected = field
                  ? field.options.find((entry) => entry.name === optionName)
                  : null;
                return {
                  name: optionName,
                  optionId: selected ? selected.id : null,
                  field: { id: field ? field.id : "", name: fieldName },
                };
              }),
            },
          }
        : null;
      const content = {
        id: world.contentId,
        labels: { nodes: world.labels.map((name) => ({ name })) },
        projectItems: { nodes: item ? [item] : [] },
      };
      return {
        repository: {
          issue: content,
          pullRequest: null,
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
    config: BOARD_CONFIG,
    owner: world.owner,
    repo: world.repo,
    number: world.number,
    graphql: world.graphql,
    log: () => {},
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

describe("fleet-board-sync", () => {
  it("maps owner slugs to display names", () => {
    assert.equal(ownerDisplayName("ownera"), "Ownera");
    assert.equal(ownerDisplayName("sbir"), "SBIR");
    assert.equal(ownerDisplayName("chief-of-staff"), "Chief of Staff");
  });

  it("fails closed when the board config is missing", async () => {
    assert.throws(() => parseBoardConfig(""), (err) => {
      assert.equal(err.message, MISSING_CONFIG_MESSAGE);
      return true;
    });
    await assert.rejects(
      () =>
        syncFleetBoard({
          token: "test-token",
          owner: "example-org",
          repo: "repo-a",
          number: 20,
        }),
      (err) => {
        assert.equal(err.message, MISSING_CONFIG_MESSAGE);
        return true;
      },
    );

    const cli = spawnSync(
      process.execPath,
      [
        path.join(ROOT, "actions/fleet-board-sync/src/index.js"),
        "--dry-run",
        "--owner",
        "example-org",
        "--repo",
        "repo-a",
        "--number",
        "20",
      ],
      {
        encoding: "utf8",
        env: { ...process.env, FLEET_PROJECT_TOKEN: "test-token", FLEET_BOARD_CONFIG: "" },
      },
    );
    assert.notEqual(cli.status, 0);
    assert.match(cli.stderr, /board config is missing/);
  });

  it("adds the item and sets Needs Jason Yes when hold is present", async () => {
    const world = createWorld({ labels: ["hold"] });
    await sync(world);
    assert.equal(world.mutations[0].name, "addProjectV2ItemById");
    assert.equal(world.values["Needs Jason"], "Yes");
    assertNoStatusMutation(world);
  });

  it("sets Needs Jason Yes for owner:jason and No when both labels are gone", async () => {
    const yesWorld = createWorld({ labels: ["owner:jason"], onProject: true });
    await sync(yesWorld);
    assert.equal(yesWorld.values["Needs Jason"], "Yes");
    assert.equal(yesWorld.values.Owner, "Jason");

    const noWorld = createWorld({
      labels: [],
      onProject: true,
      values: { "Needs Jason": "Yes", Workstream: "Fleet/CI" },
    });
    await sync(noWorld);
    assert.equal(noWorld.values["Needs Jason"], "No");
    assertNoStatusMutation(yesWorld);
    assertNoStatusMutation(noWorld);
  });

  it("sets Owner from owner:<bot> and clears it when no owner label remains", async () => {
    const setWorld = createWorld({ labels: ["owner:ownera"], onProject: true });
    await sync(setWorld);
    assert.equal(setWorld.values.Owner, "OwnerA");

    const clearWorld = createWorld({
      labels: [],
      onProject: true,
      values: { Owner: "OwnerA", "Needs Jason": "No", Workstream: "Fleet/CI" },
    });
    await sync(clearWorld);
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
    assert.equal(world.values.Workstream, "Fleet/CI");
    assertNoStatusMutation(world);
  });

  it("skips writes when the project already matches the labels", async () => {
    const world = createWorld({
      labels: ["hold", "owner:jason"],
      onProject: true,
      values: { "Needs Jason": "Yes", Owner: "Jason", Workstream: "Fleet/CI" },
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
          owner: "example-org",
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
        "example-org",
        "--repo",
        "repo-a",
        "--number",
        "20",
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
    assert.equal(world.values.Workstream, "ProductA");
    assert.equal(world.values["Needs Jason"], "No");
    assertNoStatusMutation(world);
  });

  it("does not auto-add skip-list repositories even when auto-add is true", async () => {
    const world = createWorld({ labels: [], repo: "repo-skip" });
    await sync(world, { autoAdd: true, eventAction: "opened" });
    assert.equal(world.mutations.length, 0);
    assert.equal(world.onProject, false);
  });

  it("still adds skip-list items for hold because add is idempotent", async () => {
    const world = createWorld({ labels: ["hold"], repo: "repo-skip" });
    await sync(world, { autoAdd: true, eventAction: "opened" });
    assert.equal(world.mutations[0].name, "addProjectV2ItemById");
    assertNoStatusMutation(world);
  });

  it("never writes Status across add, toggle, owner, workstream, and auto-add", async () => {
    const worlds = [
      createWorld({ labels: ["hold"] }),
      createWorld({ labels: ["owner:jason"], onProject: true }),
      createWorld({
        labels: [],
        onProject: true,
        values: { "Needs Jason": "Yes", Owner: "Ops", Status: "Todo" },
      }),
      createWorld({ labels: ["owner:forge"], onProject: true, values: { Status: "Todo" } }),
      createWorld({ labels: ["owner:brand-new"], onProject: true }),
      createWorld({ labels: [], repo: "repo-b" }),
    ];
    await sync(worlds[0]);
    await sync(worlds[1]);
    await sync(worlds[2]);
    await sync(worlds[3]);
    await sync(worlds[4]);
    await sync(worlds[5], { autoAdd: true, eventAction: "reopened" });
    for (const world of worlds) {
      assertNoStatusMutation(world);
      assert.equal(world.values.Status, world.values.Status);
    }
    assert.equal(worlds[2].values.Status, "Todo");
    assert.equal(worlds[3].values.Status, "Todo");
  });
});
