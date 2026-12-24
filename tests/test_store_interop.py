"""Paced interop of every 0b-1 writer on one file (PARITY_PLAN.md 5.3).

The GJS store, an editor-shaped Python writer and the real Python CLI each
make 50 changes to their own widget, concurrently, while a watcher checks
every 5 ms that the file is valid and no change ever goes backwards. All
changes must land, and the writers must actually have contended.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

from widgetry.model import Widget, default_config, save_config

PROJECT = Path(__file__).resolve().parents[1]
INTEROP = PROJECT / "tests" / "interop"


def test_three_writers_and_a_watcher(tmp_path):
    gjs = shutil.which("gjs")
    if gjs is None:
        pytest.skip("gjs is not installed")
    config_file = tmp_path / "widgetry" / "config.json"
    config = default_config()
    config.widgets = [Widget.create("clock", id=f"w{name}", title=name.upper() + "-") for name in "abc"]
    save_config(config, config_file)
    stop = tmp_path / "stop"
    env = {**os.environ, "PYTHONDONTWRITEBYTECODE": "1"}
    watcher = subprocess.Popen([sys.executable, str(INTEROP / "watch.py"), str(config_file), str(stop)],
                               stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, env=env)
    writers = {
        "gjs": subprocess.Popen([gjs, "-m", str(INTEROP / "gjs_writer.js"), str(config_file)],
                                stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, env=env),
        "editor": subprocess.Popen([sys.executable, str(INTEROP / "py_editor.py"), str(config_file)],
                                   stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, env=env),
    }
    cli_failures = []
    for n in range(50):
        result = subprocess.run([sys.executable, "-m", "widgetry", "--config", str(config_file),
                                 "set", "wc", "title", f"C{n}"], cwd=PROJECT, env=env,
                                capture_output=True, text=True, timeout=60, check=False)
        if result.returncode != 0:
            cli_failures.append(result.stderr)
    counters = {}
    for name, process in writers.items():
        out, err = process.communicate(timeout=120)
        assert process.returncode == 0, f"{name}: {out}{err}"
        counters[name] = json.loads(out.strip().splitlines()[-1])
    stop.write_text("")
    out, err = watcher.communicate(timeout=30)
    assert watcher.returncode == 0, err
    watched = json.loads(out)
    assert not cli_failures, cli_failures[:3]
    titles = {widget["id"]: widget["title"] for widget in json.loads(config_file.read_text())["widgets"]}
    assert titles == {"wa": "A49", "wb": "B49", "wc": "C49"}
    assert watched["observations"] > 50
    contention = sum(value for writer in counters.values() for key, value in writer.items()
                     if key in ("lock_waits", "conflicts", "stamp_retries"))
    print(f"INTEROP counters={json.dumps(counters)} watcher={json.dumps(watched)}")
    # Without contention the test proves nothing.
    assert contention > 0, counters
    assert not config_file.with_name("config.json.lock").exists()
