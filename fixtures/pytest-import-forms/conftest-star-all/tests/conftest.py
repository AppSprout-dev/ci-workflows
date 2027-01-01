import pytest
from pkg_a import *


@pytest.fixture
def shared():
    return helper.VALUE
