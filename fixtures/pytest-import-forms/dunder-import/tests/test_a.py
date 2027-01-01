def test_adds() -> None:
    mod = __import__("pkg_a")
    assert mod.add(1, 2) == 3
