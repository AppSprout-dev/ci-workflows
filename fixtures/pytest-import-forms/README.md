Fixtures for pytest import forms the selector must map or fail closed.

Mapped when the resolver can name the module:

- `mapped-import-as`: `import pkg_a.sub as sub`
- `mapped-from-dot`: `from . import helper`
- `mapped-from-dotdot`: `from .. import helper`

Full suite when the form cannot be mapped with confidence:

- `star-import`: `from pkg_a import *`
- `conftest-star-all`: conftest `from pkg_a import *` while `pkg_a/__init__.py` lists `helper` in `__all__` without importing it
- `importlib`: `importlib.import_module`
- `dunder-import`: `__import__`
- `pytest-plugins`: `pytest_plugins` in conftest
- `plugin-entry-point`: a `pytest11` entry point
