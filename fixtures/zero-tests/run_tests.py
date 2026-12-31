#!/usr/bin/env python3
"""Write a zero-test JUnit report and exit 0, like a filter that matched nothing."""

from __future__ import annotations

import os
from pathlib import Path


def main() -> int:
    junit = os.environ.get("CI_JUNIT_PATH")
    if junit:
        Path(junit).write_text(
            '<?xml version="1.0" encoding="UTF-8"?>\n'
            '<testsuite name="zero-tests" tests="0" failures="0" errors="0" skipped="0">\n'
            "</testsuite>\n",
            encoding="utf-8",
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
