from __future__ import annotations

import sys
from pathlib import Path

import pytest

PROJECT = Path(__file__).resolve().parents[1]
if str(PROJECT) not in sys.path:
    sys.path.insert(0, str(PROJECT))


@pytest.fixture()
def config_file(tmp_path: Path) -> Path:
    return tmp_path / "widgetry" / "config.json"