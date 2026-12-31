#!/usr/bin/env python3
"""Tiny caller-style test runner that writes JUnit XML to CI_JUNIT_PATH."""

from __future__ import annotations

import os
import sys
import traceback
import unittest
from pathlib import Path

from hello import add


class HelloTests(unittest.TestCase):
    def test_adds(self) -> None:
        self.assertEqual(add(1, 2), 3)


def write_junit(path: Path, result: unittest.TestResult) -> None:
    failures = len(result.failures) + len(result.errors)
    lines = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        f'<testsuite name="tiny-project" tests="{result.testsRun}" failures="{failures}" errors="0">',
    ]
    failed = {id(case) for case, _ in result.failures + result.errors}
    # unittest does not keep the full case list on the result; emit failures only
    # plus a passing placeholder count via testsRun.
    for case, detail in result.failures + result.errors:
        name = case.id()
        lines.append(f'  <testcase classname="tiny-project" name="{name}">')
        lines.append(f'    <failure message="{detail.splitlines()[-1]}">{detail}</failure>')
        lines.append("  </testcase>")
    if not failed:
        lines.append('  <testcase classname="tiny-project" name="HelloTests.test_adds"/>')
    lines.append("</testsuite>")
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")


def main() -> int:
    suite = unittest.defaultTestLoader.loadTestsFromTestCase(HelloTests)
    result = unittest.TextTestRunner(verbosity=2).run(suite)
    junit = os.environ.get("CI_JUNIT_PATH")
    if junit:
        write_junit(Path(junit), result)
    return 0 if result.wasSuccessful() else 1


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception:
        traceback.print_exc()
        raise
