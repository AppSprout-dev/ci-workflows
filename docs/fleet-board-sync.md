# Fleet board sync

Bots manage labels. This workflow keeps the organization project **AppSprout Fleet** (project number 6, node id `PVT_kwDOD5uUfs4BxyJo`) in sync from those labels.

The shared workflow is [`.github/workflows/fleet-board-sync.yml`](../.github/workflows/fleet-board-sync.yml). The action is [`actions/fleet-board-sync`](../actions/fleet-board-sync). Field and option ids are resolved by name at runtime. The ids in this repository are expected values, not the only lookup key.

This workflow does not replace built-in project workflows. It never writes the Status field, never archives items, and never posts comments.

## Label rules

- `hold` or `owner:jason`: ensure the issue or pull request is on the project (`addProjectV2ItemById`, idempotent) and set **Needs Jason** to Yes. When both labels are gone, set **Needs Jason** to No if the item is already on the project.
- `owner:<bot>`: set **Owner** to the matching option. The label slug is mapped to a display name (`owner:chief-of-staff` → `Chief of Staff`, `owner:sbir` → `SBIR`) and matched case-insensitively. If no option matches, the action adds the option with `updateProjectV2Field` and keeps every existing option and id. When the last `owner:` label is removed, **Owner** is cleared.
- **Workstream** comes from the repository name through a mapping file. The default map lives in [`actions/fleet-board-sync/defaults/workstream-map.json`](../actions/fleet-board-sync/defaults/workstream-map.json). A caller can pass `workstream-map` as JSON or a YAML mapping. Missing options are created. An unmapped repository leaves **Workstream** unchanged.

Reads skip writes that would not change the current value.

## Auto-add

`auto-add` defaults to `false`. When a caller sets `auto-add: true`, a newly `opened` or `reopened` issue or pull request is added if it is not already on the project.

Built-in auto-add already covers Petra, MeteorHunter, ci-workflows, Torquon-GB, and GemHunter. The default skip list is those five names. A caller in that list cannot add items twice through `auto-add`, even if it sets `auto-add: true`. Label-triggered adds for `hold` or `owner:jason` may still call `addProjectV2ItemById`, because that mutation is idempotent.

DinoHunter is the first auto-add caller. See [examples/fleet-board-sync-auto-add.yml](../examples/fleet-board-sync-auto-add.yml).

## Caller example

Label sync for a repository that already has built-in auto-add:

```yaml
name: fleet-board-sync

on:
  issues:
    types: [opened, reopened, labeled, unlabeled]
  pull_request:
    types: [opened, reopened, labeled, unlabeled]

permissions:
  contents: read
  issues: read
  pull-requests: read

jobs:
  sync:
    uses: AppSprout-dev/ci-workflows/.github/workflows/fleet-board-sync.yml@v0
    secrets:
      FLEET_PROJECT_TOKEN: ${{ secrets.FLEET_PROJECT_TOKEN }}
```

DinoHunter, the first auto-add caller:

```yaml
name: fleet-board-sync

on:
  issues:
    types: [opened, reopened, labeled, unlabeled]
  pull_request:
    types: [opened, reopened, labeled, unlabeled]

permissions:
  contents: read
  issues: read
  pull-requests: read

jobs:
  sync:
    uses: AppSprout-dev/ci-workflows/.github/workflows/fleet-board-sync.yml@v0
    with:
      auto-add: true
    secrets:
      FLEET_PROJECT_TOKEN: ${{ secrets.FLEET_PROJECT_TOKEN }}
```

The job runs on `ubuntu-latest`, finishes in seconds, and uses pinned actions. Concurrency is keyed per issue or pull request. The shared workflow checks out only this public repository at the workflow SHA. It does not check out the caller.

## Fork pull requests

`pull_request` from a fork does not receive organization secrets. Use `pull_request_target` only with this shape:

- Trigger on label metadata: `opened`, `reopened`, `labeled`, `unlabeled`.
- Do not check out the pull request.
- Do not run code from the pull request.
- Call the GitHub API with `FLEET_PROJECT_TOKEN` using the event repository, number, and labels.

```yaml
on:
  issues:
    types: [opened, reopened, labeled, unlabeled]
  pull_request_target:
    types: [opened, reopened, labeled, unlabeled]
```

See [examples/fleet-board-sync-auto-add.yml](../examples/fleet-board-sync-auto-add.yml).

## Token

Callers pass one organization secret named `FLEET_PROJECT_TOKEN`. `GITHUB_TOKEN` cannot update organization projects. If the secret is missing or empty, the job fails once with a clear error and does not comment on the issue or pull request.

Fine-grained personal access token:

- Resource owner: the organization
- Repository access: all repositories
- Organization permissions: Projects: Read and write
- Repository permissions: Issues: Read, Pull requests: Read, Metadata: Read

GitHub App alternative:

- Organization permissions: Projects: Read and write (organization projects, not repository projects)
- Repository permissions: Issues: Read, Pull requests: Read, Metadata: Read
- Install the app on all organization repositories
- Mint an installation token and pass that token as `FLEET_PROJECT_TOKEN`

A dry run needs the same read access: Projects Read, Issues Read, and Pull requests Read.

## Dry run

```bash
FLEET_PROJECT_TOKEN=... node actions/fleet-board-sync/src/index.js --dry-run --owner AppSprout-dev --repo ci-workflows --number 20
```

`--dry-run` prints intended mutations and does not write.
