#!/usr/bin/env python3
"""Extract import names from Python files for fail-closed test selection."""
from __future__ import annotations

import ast
import json
import os
import re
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


class DynamicImport(ValueError):
    pass


# These importlib submodules do not load arbitrary modules by name.
SAFE_IMPORTLIB = {"importlib.resources", "importlib.abc"}
SPAWN_MODULES = {"subprocess", "pexpect", "plumbum", "sh", "invoke", "pytest_console_scripts", "scripttest"}
SPAWN_CALLS = re.compile(
    r"^(os\.(system|popen|exec\w*|spawn\w*|posix_spawn\w*)|asyncio\.(subprocess\.)?create_subprocess_\w+|pty\.spawn)$"
)
DYNAMIC_CALLS = {"__import__", "importlib.import_module", "import_module", "exec", "eval", "builtins.exec", "builtins.eval"}
DYNAMIC_TAILS = {"__import__", "import_module", "importorskip", "run_module", "run_path", "entry_points", "iter_modules", "walk_packages", "load_entry_point"}


def dynamic_importlib(name: str) -> bool:
    if name in SAFE_IMPORTLIB or any(name.startswith(f"{safe}.") for safe in SAFE_IMPORTLIB):
        return False
    return name == "importlib" or name.startswith("importlib.") or name.split(".")[0] in {"runpy", "pkgutil", "pkg_resources"}


def module_names(path: str, extra: dict | None = None, allow_dynamic: bool = False) -> list[str]:
    with open(path, "r", encoding="utf-8") as handle:
        source = handle.read()
    tree = ast.parse(source, filename=path)
    package = package_name(path)
    names: set[str] = set()
    refs: set[str] = set()
    spawns = False

    def dynamic(message: str, node: ast.AST) -> None:
        if not allow_dynamic:
            raise DynamicImport(f"{message} (line {getattr(node, 'lineno', 0)})")

    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                if alias.name:
                    names.add(alias.name.split(".")[0])
                    names.add(alias.name)
                    if alias.name.split(".")[0] in SPAWN_MODULES:
                        spawns = True
                    if dynamic_importlib(alias.name):
                        dynamic(f"dynamic import via {alias.name}", node)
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
            module = node.module or ""
            if not node.level:
                if module.split(".")[0] in SPAWN_MODULES:
                    spawns = True
                for alias in node.names:
                    full = f"{module}.{alias.name}"
                    if SPAWN_CALLS.match(full):
                        spawns = True
                    if module == "importlib.metadata" and alias.name in {"version", "PackageNotFoundError", "metadata"}:
                        continue
                    if dynamic_importlib(full if module == "importlib" else module):
                        dynamic(f"dynamic import via {module}", node)
            if any(alias.name == "import_module" for alias in node.names):
                dynamic("dynamic import via import_module", node)
        elif isinstance(node, ast.Call):
            callee = call_name(node.func)
            if callee in DYNAMIC_CALLS or callee.rsplit(".", 1)[-1] in DYNAMIC_TAILS:
                dynamic(f"dynamic import via {callee}", node)
            if SPAWN_CALLS.match(callee):
                spawns = True
        elif isinstance(node, ast.Constant) and isinstance(node.value, str) and len(node.value) < 500:
            for token in re.split(r"[\s:;,=]+", node.value):
                token = token.replace("\\", "/")
                if token.endswith(".py") or re.fullmatch(r"[A-Za-z_]\w*(\.[A-Za-z_]\w*)+", token):
                    refs.add(token)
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
    if extra is not None:
        extra["spawns"] = spawns
        extra["refs"] = sorted(refs)
    return sorted(names)


def main() -> int:
    files = sys.argv[1:]
    allowed: set[str] = set()
    if files == ["--stdin"]:
        request = json.load(sys.stdin)
        files = request["files"]
        allowed = set(request.get("allow_dynamic", []))
    out = {}
    for path in files:
        extra: dict = {}
        try:
            imports = module_names(path, extra, path in allowed)
            out[path] = {"ok": True, "imports": imports, **extra}
        except (OSError, SyntaxError, UnicodeError, ValueError, RecursionError) as err:
            out[path] = {"ok": False, "error": str(err), "imports": []}
    json.dump(out, sys.stdout)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
