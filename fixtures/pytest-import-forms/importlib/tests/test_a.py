import importlib


def test_adds() -> None:
    mod = importlib.import_module("pkg_a")
    assert mod.add(1, 2) == 3
