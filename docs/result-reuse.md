# Result reuse

`actions/result-reuse` skips a job only when an authenticated record proves the same inputs already passed. Any doubt runs the job.

## Config

`.ci/reuse.json`:

```json
{
  "jobs": {
    "test": {
      "inputs": ["src/**/*.py", "uv.lock"],
      "exclude": ["docs/**/*.md"],
      "env": ["APP_MODE"],
      "max_age_hours": 168
    }
  }
}
```

| Field | Meaning |
| --- | --- |
| `inputs` | Required. Files, directories, or globs. These are always hashed. A missing file or a pattern that matches nothing runs the job. |
| `exclude` | Optional globs left out of the key. Files under `.github/`, declared `inputs`, and Cargo manifests cannot be excluded. |
| `env` | Environment variables hashed into the key. |
| `max_age_hours` | Record lifetime. Default 168, maximum 2160. |

The key covers **every tracked file** in the repository except `exclude`, so a newly added file invalidates it. Untracked files that a job generates are ignored unless listed in `inputs`. Globs support `*`, `**`, and `?`.

The key also covers the command, the calling workflow, the ci-workflows version, toolchain versions, the OS release, and the runner image.

## Trust

| Writer | Namespace | Who can reuse it |
| --- | --- | --- |
| `push`, `schedule`, or `workflow_dispatch` on the protected branch | `protected` | Every trusted run in the repository |
| Any other run, including pull requests and `merge_group` | One namespace per ref | Only later runs of that same ref |
| Fork pull requests and runs of unknown origin | None | Nobody |

The protected branch is `integration-branch`, or the repository default branch when that input is empty. The default branch never reuses a result written by a pull request.

## Integrity

Records carry an HMAC-SHA256. By default each namespace gets a random key stored beside its records. That stops accidental corruption and casual edits, but any process running as the same OS user on the runner can read the key. Pass a secret as `hmac-key` to authenticate records with a key that is not stored on disk. Runs without that secret cannot read those records and simply run the job.

Writes are atomic. Stored reports must match their recorded hashes. A report with failures is never recorded or restored. If inputs change between lookup and record in the same run, nothing is recorded.

A run without JUnit can be reused when its stored work count shows executed tests.

## Modes

The standalone action defaults to `report`. Only `enforce` skips. `off` does nothing. Report mode applies the same restore checks as `enforce`, so `would-reuse` predicts what `enforce` would do.
