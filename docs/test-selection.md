# Test selection and escape rates

`actions/test-select` picks the tests a pull request affects. It defaults to `report`, which predicts a subset and still runs the full suite. Only `enforce` skips tests.

## Dependencies the selector follows

For pytest, the graph covers every Python file that can carry a dependency:

- source files and test files, including one test importing another;
- helper modules under the test roots;
- tracked modules outside the configured roots;
- string references to `.py` files and dotted module paths, such as mock targets.

Code that launches subprocesses (`subprocess`, `os.system`, `asyncio.create_subprocess_exec`, and similar) can run anything, so tests that reach it are selected for every change. A `conftest.py` that launches subprocesses forces the full suite.

For Cargo, the graph adds edges for files one crate reads from another through `include!`, `include_str!`, `include_bytes!`, `#[path]`, and relative path literals. An include target that cannot be resolved forces the full suite.

The full suite also runs when a changed file maps to no tests, and when the test command is not a single simple `pytest` or `cargo test` command. Commands with pipes, `;`, `&&`, redirection, or several lines run unchanged. Under `pwsh` the full suite runs and the report says `full`.

## Declared dynamic imports

`importlib.import_module`, `__import__`, `runpy`, `exec`, `eval`, `pytest.importorskip`, and entry-point loading force the full suite. `importlib.resources`, `importlib.abc`, and `from importlib.metadata import version` are allowed.

To keep selection on, declare every file a dynamic loader or subprocess launcher can reach:

```json
{
  "language": "pytest",
  "source_roots": ["src"],
  "test_roots": ["tests"],
  "dynamic_imports": { "src/plugins.py": ["src/plugins/**"] },
  "max_escape_rate": 0.1
}
```

The declaration replaces detection for that file. A glob list that matches nothing forces the full suite.

## Measuring escapes

Each scored report-mode run gets one outcome:

| Outcome | Meaning |
| --- | --- |
| `caught` | A subset was predicted and every failing test was in it |
| `escaped` | A subset was predicted and a failing test was outside it |
| `green` | Nothing failed, so the run says nothing about escapes |
| `full` | The full suite was predicted |
| `unknown` | No JUnit report, failures that cannot be attributed, or a v0.4 report |

The escape rate is `escaped / (caught + escaped)`. The upper bound is a one-sided 95% Clopper-Pearson bound. With no escapes, 29 informative runs bound the rate at 10% and 59 bound it at 5%.

On runners with a local cache, scored runs accumulate in a per-repository ledger and the totals appear in the job summary and in `test_selection.escape_stats` of `ci-summary.json`. Elsewhere, set `escape-ledger-dir` or aggregate downloaded artifacts:

```sh
node tools/escape-rate.js --max-escape-rate 0.1 ./downloaded-artifacts
```

The command exits 1 when the bound is above the limit.

## Limits on enforcement

- Without `max_escape_rate`, any escape in the ledger sends `enforce` runs back to the full suite. Delete the ledger file after fixing the cause.
- With `max_escape_rate`, `enforce` selects a subset only while the upper bound is at or below the limit. Without a ledger it runs the full suite.

`enforce` runs add no evidence, so keep collecting it with report-mode runs or offline aggregation.

## Stored maps

On self-hosted runners each repository and working directory has its own stored map, and a custom `map_path` is honored. Only push, schedule, and manual runs on the integration branch write it. `nightly.yml` accepts `integration-branch` for this and defaults to the repository default branch.
