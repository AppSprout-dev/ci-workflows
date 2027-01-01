# Fleet board sync

Bots manage labels. This workflow keeps an organization project in sync from those labels. Project id, field ids, option id maps, and the auto-add skip list come from caller config, not from this repository.

The shared workflow is [`.github/workflows/fleet-board-sync.yml`](../.github/workflows/fleet-board-sync.yml). The action is [`actions/fleet-board-sync`](../actions/fleet-board-sync). Field and option ids are resolved by name at runtime. Ids in the config are expected values, not the only lookup key.

This workflow does not replace built-in project workflows. It never writes the Status field, never archives items, and never posts comments.

## Board config

Pass JSON as the workflow `config` input, or set the organization variable `FLEET_BOARD_CONFIG`. Defaults are empty. If both are missing, the job fails closed with a clear error.

```json
{
  "organization": "example-org",
  "projectNumber": 1,
  "projectId": "PVT_xxx",
  "projectTitle": "Fleet Board",
  "fields": {
    "needsJason": "PVTSSF_xxx",
    "owner": "PVTSSF_yyy",
    "workstream": "PVTSSF_zzz"
  },
  "options": {
    "needsJason": { "Yes": "opt_yes", "No": "opt_no" },
    "owner": { "OwnerA": "opt_ownera", "Jason": "opt_jason" },
    "workstream": { "ProductA": "opt_producta" }
  },
  "autoAddSkip": ["repo-skip"],
  "workstreamMap": { "repo-a": "ProductA" }
}
```

`projectTitle` is optional. An empty `autoAddSkip` array is allowed. `workstreamMap` is optional; a caller can also pass `workstream-map`.

## Label rules

- `hold` or `owner:jason`: ensure the issue or pull request is on the project (`addProjectV2ItemById`, idempotent) and set **Needs Jason** to Yes. When both labels are gone, set **Needs Jason** to No if the item is already on the project.
- `owner:<bot>`: set **Owner** to the matching option. The label slug is mapped to a display name (`owner:chief-of-staff` → `Chief of Staff`, `owner:sbir` → `SBIR`) and matched case-insensitively. If no option matches, the action adds the option with `updateProjectV2Field` and keeps every existing option and id. When the last `owner:` label is removed, **Owner** is cleared.
- **Workstream** comes from the repository name through `workstreamMap` in the config, or through a caller `workstream-map` JSON or YAML mapping. Missing options are created. An unmapped repository leaves **Workstream** unchanged.

Reads skip writes that would not change the current value.

## Auto-add

`auto-add` defaults to `false`. When a caller sets `auto-add: true`, a newly `opened` or `reopened` issue or pull request is added if it is not already on the project.

Repositories that already have built-in auto-add belong on `autoAddSkip` in the config, or on the caller `auto-add-skip` input. A skip-list repository cannot add items twice through `auto-add`, even if it sets `auto-add: true`. Label-triggered adds for `hold` or `owner:jason` may still call `addProjectV2ItemById`, because that mutation is idempotent.

See [examples/fleet-board-sync-auto-add.yml](../examples/fleet-board-sync-auto-add.yml) for an auto-add caller such as `repo-a`.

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

Auto-add caller for `repo-a`:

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
FLEET_PROJECT_TOKEN=... FLEET_BOARD_CONFIG='{"organization":"example-org","projectNumber":1,"projectId":"PVT_xxx","fields":{"needsJason":"PVTSSF_xxx","owner":"PVTSSF_yyy","workstream":"PVTSSF_zzz"},"options":{"needsJason":{"Yes":"opt_yes","No":"opt_no"},"owner":{"OwnerA":"opt_ownera"},"workstream":{"ProductA":"opt_producta"}},"autoAddSkip":[]}' node actions/fleet-board-sync/src/index.js --dry-run --owner example-org --repo repo-a --number 20
```

`--dry-run` prints intended mutations and does not write.
