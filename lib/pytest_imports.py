#!/usr/bin/env python3
"""Extract import names from Python files for fail-closed test selection."""
from __future__ import annotations

import ast
import json
import os
import sys


def package_name(path: str) -> str:
    workdir = os.getcwd()
    rel = os.path.relpath(path, workdir).replace("\\", "/")
    directory = os.path.dirname(rel)
    if not directory or directory == ".":
        return ""
    return directory.replace("/", ".")


def resolve_from(package: str, module: str | None, level: int) -> str | None:
    if level <= 0:
        return module or ""
    bits = [part for part in package.split(".") if part]
    up = level - 1
    if up > len(bits):
        return None
    base = bits[: len(bits) - up] if up else bits
    if module:
        return ".".join([*base, *module.split(".")]) if base else module
    return ".".join(base)


def call_name(node: ast.AST) -> str:
    if isinstance(node, ast.Name):
        return node.id
    if isinstance(node, ast.Attribute):
        parent = call_name(node.value)
        return f"{parent}.{node.attr}" if parent else node.attr
    return ""


def module_names(path: str) -> list[str]:
    with open(path, "r", encoding="utf-8") as handle:
        source = handle.read()
    tree = ast.parse(source, filename=path)
    package = package_name(path)
    names: set[str] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                if alias.name:
                    names.add(alias.name.split(".")[0])
                    names.add(alias.name)
                    if alias.name == "importlib" or alias.name.startswith("importlib."):
                        raise ValueError("dynamic import via importlib")
        elif isinstance(node, ast.ImportFrom):
            if any(alias.name == "*" for alias in node.names):
                raise ValueError("star import cannot be mapped")
            resolved = resolve_from(package, node.module, node.level or 0)
            if node.level and resolved is None:
                raise ValueError("unresolvable relative import")
            if node.level and not resolved and not node.module:
                raise ValueError("unresolvable relative import")
            if resolved:
                names.add(resolved.split(".")[0])
                names.add(resolved)
                for alias in node.names:
                    if alias.name and alias.name != "*":
                        names.add(f"{resolved}.{alias.name}")
            if node.module == "importlib" or (node.module or "").startswith("importlib."):
                raise ValueError("dynamic import via importlib")
            if any(alias.name == "import_module" for alias in node.names):
                raise ValueError("dynamic import via import_module")
        elif isinstance(node, ast.Call):
            callee = call_name(node.func)
            if callee in {"__import__", "importlib.import_module", "import_module"} or callee.endswith(".__import__"):
                raise ValueError(f"dynamic import via {callee}")
        elif isinstance(node, ast.Assign):
            for target in node.targets:
                if isinstance(target, ast.Name) and target.id == "pytest_plugins":
                    raise ValueError("pytest_plugins cannot be mapped")
        elif isinstance(node, ast.AnnAssign):
            if isinstance(node.target, ast.Name) and node.target.id == "pytest_plugins":
                raise ValueError("pytest_plugins cannot be mapped")
        elif isinstance(node, ast.AugAssign):
            if isinstance(node.target, ast.Name) and node.target.id == "pytest_plugins":
                raise ValueError("pytest_plugins cannot be mapped")
    return sorted(names)


def main() -> int:
    files = sys.argv[1:]
    out = {}
    for path in files:
        try:
            out[path] = {"ok": True, "imports": module_names(path)}
        except (OSError, SyntaxError, UnicodeError, ValueError) as err:
            out[path] = {"ok": False, "error": str(err), "imports": []}
    json.dump(out, sys.stdout)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
