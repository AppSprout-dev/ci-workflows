#!/usr/bin/env python3
"""Extract import names from Python files for fail-closed test selection."""
from __future__ import annotations

import ast
import json
import sys


def module_names(path: str) -> list[str]:
    with open(path, "r", encoding="utf-8") as handle:
        source = handle.read()
    tree = ast.parse(source, filename=path)
    names: set[str] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                if alias.name:
                    names.add(alias.name.split(".")[0])
                    names.add(alias.name)
        elif isinstance(node, ast.ImportFrom):
            if node.module:
                names.add(node.module.split(".")[0])
                names.add(node.module)
            elif node.level:
                names.add(".")
    return sorted(names)


def main() -> int:
    files = sys.argv[1:]
    out = {}
    for path in files:
        try:
            out[path] = {"ok": True, "imports": module_names(path)}
        except (OSError, SyntaxError, UnicodeError) as err:
            out[path] = {"ok": False, "error": str(err), "imports": []}
    json.dump(out, sys.stdout)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
