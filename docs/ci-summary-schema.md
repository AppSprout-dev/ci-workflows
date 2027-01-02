# ci-summary.json schema

Every reusable workflow in this repository uploads one compact JSON artifact named `ci-summary`. Agents and humans can read that file instead of scraping the full Actions log.

## Fields

| Field | Type | Meaning |
| --- | --- | --- |
| `schema_version` | string | Schema version. Current value: `1.3.0`. Readers accept any `1.x.y` version. |
| `repo` | string | `owner/name` of the caller repository. |
| `sha` | string | Commit SHA of the run. |
| `run_id` | string | GitHub Actions run id. |
| `run_attempt` | integer | Attempt number of the run. |
| `workflow` | string | Caller workflow name. |
| `conclusion` | string | `success`, `failure`, or `cancelled`. |
| `jobs` | array | Every summarized job and its GitHub result. |
| `failed_jobs` | array | One entry per failed or cancelled job, or per failed JUnit test when XML is present. |
| `static_check` | object | Optional. Present only when fast-gate static-check ran or was skipped as docs-only. |
| `zero_work_guard` | object | Optional. Present only when `zero-work-guard` is `report` or `enforce`. |
| `test_selection` | object | Optional. Present when test-select ran. Records `mode`, `reason`, and selected files. Report mode also records `select_mode: report`, `ran: full`, and `would_have_missed`. |
| `result_reuse` | object | Optional. Present when result-reuse ran. Records whether the job ran or reused a prior result. Report mode also records `would_reuse`, the source run, and whether reuse would have been correct. |

### `test_selection` report fields

| Field | Type | Meaning |
| --- | --- | --- |
| `select_mode` | string | `report` or `enforce`. |
| `ran` | string | `full` or `subset`. Report mode always records `full`. |
| `would_have_missed` | boolean or null | True when a full-suite JUnit failure sat outside the selection enforce would have used. Null when JUnit is missing. |
| `missed_tests` | array of strings | Failed test ids outside that selection. |
| `junit_status` | string | `counted`, `missing`, `empty`, `unreadable`, or `unattributed`. |
| `failures` | integer or null | Failed tests in the scored run. |
| `escape_stats` | object or null | Aggregated outcomes, escape rate, and 95% upper bound when an escape ledger exists. |

### `result_reuse` report fields

| Field | Type | Meaning |
| --- | --- | --- |
| `reuse_mode` | string | `report` or `enforce`. |
| `would_reuse` | boolean | True when a matching passing record exists. Report mode still runs the job. |
| `prediction` | string | `would-reuse` or `would-run` in report mode. |
| `real_result` | string | `success`, `failure`, or `cancelled` after the job ran. |
| `reuse_would_have_been_correct` | boolean or null | True when report mode would have reused and the real result passed. False when it would have reused and the real result failed. Null when reuse would have run the job or the job was cancelled. |
| `trust_tier` | string | `protected` or `scoped` for a matching or recorded result, otherwise empty. |

### `jobs[]`

| Field | Type | Meaning |
| --- | --- | --- |
| `job` | string | Job id from the reusable workflow. |
| `result` | string | `success`, `failure`, `skipped`, or `cancelled`. |
| `outcome` | string | Optional. `ran` or `reused`. Shadow mode always reports `ran` when it sets the field. |
| `reused_from_run` | string | Optional. Source run id when `outcome` is `reused`. |
| `work` | object | Optional. Count and guard verdict when the zero-work guard is on. |

### `failed_jobs[]`

| Field | Type | Meaning |
| --- | --- | --- |
| `job` | string | Failed or cancelled job name. |
| `step` | string or null | Failed step name from the jobs API when known. |
| `test_id` | string or null | JUnit test id (`classname::name`) when known. |
| `message` | string | Assertion or failure message. |
| `expected` | string or null | Expected value when the test reported one. |
| `actual` | string or null | Actual value when the test reported one. |
| `log_excerpt` | array of strings | At most a few lines from the failure body or job log. Secrets that look like tokens are redacted. |
| `file` | string | Optional. Source path for a static-check finding. |
| `line` | integer | Optional. 1-based line for a static-check finding. |
| `column` | integer | Optional. 1-based column for a static-check finding. |
| `rule` | string | Optional. Rule id for a static-check finding, or `zero-work` when the guard caused the failure. |
| `tool` | string | Optional. Tool that produced a static-check finding. |
| `severity` | string | Optional. Severity for a static-check finding. |

### `jobs[].work`

| Field | Type | Meaning |
| --- | --- | --- |
| `kind` | string | `tests` or `files`. |
| `source` | string | `junit`, `trx`, `runner-output`, `caller-file`, or `none`. |
| `executed` | integer or null | Tests that ran. Skipped tests are not executed. |
| `skipped` | integer or null | Skipped tests. |
| `files_checked` | integer or null | Files checked when `kind` is `files`. |
| `status` | string | `counted`, `no-report`, or `error`. |
| `guard` | string | `off`, `report`, or `enforce`. |
| `verdict` | string | `ok`, `zero-work`, `no-report`, `opted-out`, `not-applicable`, or `would-fail`. |

### `zero_work_guard`

| Field | Type | Meaning |
| --- | --- | --- |
| `mode` | string | `report` or `enforce`. |
| `guarded_jobs` | array of strings | Job ids the guard checked. |
| `failed_jobs` | array of strings | Job ids the guard failed in enforce mode. |

### `static_check`

| Field | Type | Meaning |
| --- | --- | --- |
| `result` | string | `pass`, `fail`, `error`, `off`, or `skipped-docs-only`. |
| `mode` | string | Optional. `enforce` or `report`. |
| `scope` | string | Optional. `all` or `changed`. |
| `tools` | array | Optional. `{ "name", "version" }` entries. |
| `findings` | integer | Optional. Total findings. |
| `new_findings` | integer | Optional. Findings that are not in the baseline. |
| `baseline_findings` | integer | Optional. Findings already in the baseline. |

## Example

```json
{
  "schema_version": "1.3.0",
  "repo": "AppSprout-dev/example",
  "sha": "0123456789abcdef0123456789abcdef01234567",
  "run_id": "1234567890",
  "run_attempt": 1,
  "workflow": "fast-gate",
  "conclusion": "failure",
  "jobs": [
    {"job": "changes", "result": "success"},
    {"job": "docs", "result": "success"},
    {"job": "lint", "result": "success"},
    {"job": "test", "result": "failure"},
    {"job": "build", "result": "skipped"},
    {"job": "ci-gate", "result": "failure"}
  ],
  "failed_jobs": [
    {
      "job": "test",
      "step": null,
      "test_id": "tests.test_hello::HelloTests::test_adds",
      "message": "AssertionError: 3 != 4",
      "expected": "4",
      "actual": "3",
      "log_excerpt": [
        "Traceback (most recent call last):",
        "  File \"tests/test_hello.py\", line 8, in test_adds",
        "    self.assertEqual(add(1, 2), 4)",
        "AssertionError: 3 != 4"
      ]
    }
  ]
}
```

## How it is produced

1. Each job uploads its JUnit XML with `if: always()`. Artifact names `junit-<job>` and a `<testsuite name="<job>">` attribute are both matched to the job id. UTF-8 BOM files from Windows PowerShell 5.1 are accepted.
2. The final summary job downloads those artifacts.
3. The `ci-summary` JavaScript action writes `ci-summary.json` and appends a short step summary. The workflow then uploads the JSON artifact.
4. When `github-token` is set and the workflow grants `actions: read`, the action reads `GET /repos/{repo}/actions/runs/{run_id}/jobs` and copies the first failed step name into `failed_jobs[].step`.

## When a field stays null

These values are left null on purpose. The action does not invent them.

- `step` is null when `github-token` is empty, the workflow lacks `actions: read`, the jobs API request fails, the API job name cannot be matched to the `needs` job id, or the job has no step with `conclusion: failure`. A skipped job has an empty `steps` array, so there is no step to report.
- `test_id` is null when no downloaded JUnit file matches the job, the XML has no failing `<testcase>`, or the testcase has neither `classname` nor `name`.
- `expected` and `actual` stay null unless the JUnit `<failure>` or `<error>` element includes those attributes.

The summary job never prints secret values. Cache keys, step summaries, and log excerpts must stay free of credentials.
