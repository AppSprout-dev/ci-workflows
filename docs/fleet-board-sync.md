# Fleet board sync

Bots manage labels. This workflow keeps an organization project in sync from those labels.

The shared workflow is [`.github/workflows/fleet-board-sync.yml`](../.github/workflows/fleet-board-sync.yml). The action is [`actions/fleet-board-sync`](../actions/fleet-board-sync). Field and option ids are resolved by name at runtime. Ids in `FLEET_BOARD_CONFIG` are expected values, not the only lookup key.

This workflow does not replace built-in project workflows. It never writes the Status field, never archives items, and never posts comments.

Defaults are empty. Missing board config fails closed.

## Config

Pass JSON as the caller `config` input, or set the organization variable `FLEET_BOARD_CONFIG`. The public repository does not store project ids.

```json
{
  "organization": "OwnerA",
  "projectNumber": 1,
  "projectId": "PVT_xxx",
  "projectTitle": "Fleet Board",
  "needsHuman": {
    "fieldName": "Needs Human",
    "fieldId": "PVTSSF_needs",
    "labels": ["hold", "needs-human"],
    "yesOption": "Yes",
    "noOption": "No",
    "options": { "Yes": "opt_yes", "No": "opt_no" }
  },
  "owner": {
    "fieldName": "Owner",
    "fieldId": "PVTSSF_owner",
    "labelPrefix": "owner:",
    "slugDisplay": { "ownera": "OwnerA" },
    "options": { "OwnerA": "opt_ownera" }
  },
  "workstream": {
    "fieldName": "Workstream",
    "fieldId": "PVTSSF_work",
    "options": { "StreamA": "opt_stream" }
  },
  "autoAddSkip": ["repo-a"],
  "workstreamMap": { "repo-a": "StreamA", "repo-b": "StreamA" }
}
```

`needsHuman.fieldName` is the escalate field. `needsHuman.labels` are the trigger labels. Both are configurable. A caller can name the field `Escalate` instead of `Needs Human`.

## Label rules

Labels only assert. They do not erase a value that was set on the board.

- Any configured trigger label: ensure the issue or pull request is on the project (`addProjectV2ItemById`, idempotent) and set the escalate field to Yes. Set that field to No only when (a) this event is `unlabeled`, the removed label is a trigger label, and no trigger label remains, or (b) this run newly adds the item. Any other event leaves the escalate field unchanged, including a Yes or No set on the board.
- `owner:<bot>`: set **Owner** to the matching option when an `owner:` label is present. The label slug is mapped through `owner.slugDisplay` when present, otherwise title-cased, and matched case-insensitively. If no option matches, the action adds the option with `updateProjectV2Field` and keeps every existing option and id. Clear **Owner** only when this event is `unlabeled`, the removed label has the `owner:` prefix, and no `owner:` label remains. Any other event never clears Owner, including when the issue or pull request currently has no `owner:` label. A trigger label is not also treated as an owner slug.
- **Workstream** comes from the repository name through `workstreamMap` or the caller `workstream-map` input. Missing options are created. Workstream is set only and never cleared. An unmapped repository leaves **Workstream** unchanged.

### Missed removals

GitHub keeps one pending run per concurrency group, so an `unlabeled` run can be cancelled before it starts. Every run therefore also reads the last 100 label removals on the issue or pull request and applies a missed one:

- A Yes written at or before a trigger label was removed becomes No when no trigger label remains.
- An Owner written at or before the matching `owner:` label was removed is cleared when no `owner:` label remains.

A value written on the board after the removal is newer than that removal and is kept. Reconciliation happens on the next sync event for the same item.

The removed label is read from the event payload (`payload.label.name`). Dry runs can pass `--removed-label` or the `removed-label` input.

Reads skip writes that would not change the current value.

The content query uses `repository.issueOrPullRequest(number:)`.

## Auto-add

`auto-add` defaults to `false`. When a caller sets `auto-add: true`, a newly `opened` or `reopened` issue or pull request is added if it is not already on the project.

The skip list comes from config `autoAddSkip` or the caller `auto-add-skip` input. Defaults are empty. A repository on that list cannot add items twice through `auto-add`, even if it sets `auto-add: true`. Label-triggered adds still call `addProjectV2ItemById`, because that mutation is idempotent.

Each repository owner turns auto-add on for that repository. See [examples/fleet-board-sync-auto-add.yml](../examples/fleet-board-sync-auto-add.yml).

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

Auto-add caller:

```yaml
name: fleet-board-sync

on:
  issues:
    types: [opened, reopened, labeled, unlabeled]
  pull_request_target:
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

If the caller omits `runs-on`, the workflow picks from repository visibility: public repositories use `ubuntu-latest`, private repositories use `self-hosted`. Pass a JSON array to override. The job finishes in seconds and uses pinned actions. Concurrency is keyed per issue or pull request. The shared workflow checks out only this public repository at the workflow SHA. It does not check out the caller.

## Fork pull requests

`pull_request` from a fork does not receive organization secrets. The [pull_request example](../examples/fleet-board-sync.yml) fails closed on a fork pull request because `FLEET_PROJECT_TOKEN` is empty. Use `pull_request_target` only with this shape:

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
- Repository access: selected repositories only
- Organization permissions: Projects: Read and write
- Repository permissions: Issues: Read, Pull requests: Read, Metadata: Read

GitHub App alternative:

- Organization permissions: Projects: Read and write (organization projects, not repository projects)
- Repository permissions: Issues: Read, Pull requests: Read, Metadata: Read
- Install the app on the selected repositories only
- Mint an installation token and pass that token as `FLEET_PROJECT_TOKEN`

A dry run needs the same read access: Projects Read, Issues Read, and Pull requests Read.

## Switch-on plan

Do not create secrets or variables from this change.

1. Merge the workflow and action.
2. After merge, create the organization secret `FLEET_PROJECT_TOKEN` and the organization variable `FLEET_BOARD_CONFIG`.
3. Run a live dry run against one issue.
4. The organization's human owner decides whether to enable a caller repo, and only when that dry run is accepted.
5. Each repository owner turns on auto-add for that repository when built-in auto-add is unavailable.

## Dry run

```bash
FLEET_PROJECT_TOKEN=... FLEET_BOARD_CONFIG='{"organization":"OwnerA","projectNumber":1,"projectId":"PVT_xxx","needsHuman":{"fieldName":"Needs Human","labels":["hold","needs-human"]},"owner":{"fieldName":"Owner"},"workstream":{"fieldName":"Workstream"}}' node actions/fleet-board-sync/src/index.js --dry-run --owner OwnerA --repo repo-a --number 20
```

`--dry-run` prints intended mutations and does not write. Pass `--event-action unlabeled --removed-label hold` to simulate an unlabeled event.


## Known limitations

- A next page past the first 50 project fields, 100 labels, 30 project items, or 30 field values fails closed. The action does not fetch later pages.
- Two jobs that create the same missing single-select option at the same time can race. The later `updateProjectV2Field` write can drop an option the earlier job just added.
- The `pull_request` caller example fails on fork pull requests because organization secrets are not available. Use the `pull_request_target` shape above when fork label events must sync.
