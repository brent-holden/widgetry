"""Temporary Python-vs-GJS CLI parity checks (removed with Python in D1c).

Runs the same scenarios through ``python3 -m widgetry`` and
``gjs -m cli/cli.js`` in private HOME/XDG directories. Human output is
compared exactly where it is deterministic; machine JSON is parsed and
compared structurally (Python writes ``1.0`` where JSON.stringify writes
``1``). Live snapshot values are compared by shape and by normalised human
text, never by value.

Weather scenarios are hermetic: a loopback HTTP server stands in for
Open-Meteo through the WIDGETRY_TEST=1 URL overrides.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import threading
import time
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

import pytest

from widgetry.model import Widget, default_config
from widgetry.stats import snapshot_text

ROOT = Path(__file__).resolve().parents[1]
PYTHON_CLI = [sys.executable, "-m", "widgetry"]
GJS_CLI = ["gjs", "-m", str(ROOT / "cli" / "cli.js")]
ID_RE = re.compile(r"\b[0-9a-f]{12}\b")
NUMBER_RE = re.compile(r"\d+(?:\.\d+)?\s*(?:B|KB|MB|GB|TB|PB)?(?:/s)?")

pytestmark = pytest.mark.skipif(shutil.which("gjs") is None, reason="gjs is required")

GEO = {
    "results": [{
        "name": "Testville", "admin1": "Test Region", "country": "Testland",
        "latitude": 12.3456, "longitude": -45.6789,
    }],
}
FORECAST = {
    "current": {
        "temperature_2m": 12.4, "apparent_temperature": 11.0,
        "relative_humidity_2m": 55, "weather_code": 3, "is_day": 1,
        "wind_speed_10m": 5.5, "wind_direction_10m": 180, "wind_gusts_10m": 9.0,
    },
    "daily": {
        "time": ["2026-01-01", "2026-01-02", "2026-01-03", "2026-01-04"],
        "weather_code": [3, 61, 0, 2],
        "temperature_2m_max": [14.2, 10.0, 16.6, 12.0],
        "temperature_2m_min": [4.4, 2.0, 6.0, 5.0],
    },
    "hourly": {
        "time": [], "wind_speed_10m": [], "wind_direction_10m": [],
        "wind_gusts_10m": [],
    },
}


class WeatherHandler(BaseHTTPRequestHandler):
    def do_GET(self):  # noqa: N802 (http.server API)
        parsed = urlparse(self.path)
        if parsed.path == "/geo":
            payload = {"results": []} if "name=Nowhere" in parsed.query else GEO
        elif parsed.path == "/forecast":
            payload = FORECAST
        else:
            self.send_error(404)
            return
        body = json.dumps(payload).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_args):
        pass


@pytest.fixture(scope="module")
def weather_server():
    server = ThreadingHTTPServer(("127.0.0.1", 0), WeatherHandler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    yield f"http://127.0.0.1:{server.server_port}"
    server.shutdown()
    server.server_close()
    thread.join(timeout=5)


def make_env(root: Path, weather_url: str | None = None) -> dict[str, str]:
    for name in ("home", "config", "data", "cache", "state", "runtime"):
        (root / name).mkdir(parents=True, exist_ok=True)
    (root / "runtime").chmod(0o700)
    env = {
        "PATH": os.environ.get("PATH", ""),
        "HOME": str(root / "home"),
        "XDG_CONFIG_HOME": str(root / "config"),
        "XDG_DATA_HOME": str(root / "data"),
        "XDG_CACHE_HOME": str(root / "cache"),
        "XDG_STATE_HOME": str(root / "state"),
        "XDG_RUNTIME_DIR": str(root / "runtime"),
        # Soup's proxy resolver needs the system GSettings schemas. The
        # checkout's sibling extension is still discovered first.
        "XDG_DATA_DIRS": "/usr/share",
        "LC_ALL": "C.UTF-8",
        "TZ": "UTC",
        "WIDGETRY_NO_HOST_ACCESS": "1",
        "PYTHONDONTWRITEBYTECODE": "1",
    }
    if weather_url:
        env.update({
            "WIDGETRY_TEST": "1",
            "WIDGETRY_GEOCODING_URL": f"{weather_url}/geo",
            "WIDGETRY_FORECAST_URL": f"{weather_url}/forecast",
        })
    else:
        env["WIDGETRY_WEATHER_OFFLINE"] = "1"
    return env


def run(cli: list[str], args: list[str], env: dict[str, str], cwd=ROOT):
    return subprocess.run(
        [*cli, *args], cwd=cwd, env=env, text=True,
        capture_output=True, timeout=90,
    )


def clean(text: str, root: Path) -> str:
    return ID_RE.sub("<id>", text.replace(str(root), "<ROOT>"))


def scrub_json(value):
    if isinstance(value, dict) and isinstance(value.get("widgets"), list):
        return scrub_config(value)
    return value


def assert_same(py, js, py_root: Path, js_root: Path, *, json_out: bool = False):
    assert py.returncode == js.returncode, (py.returncode, js.stderr, js.stderr)
    py_err = clean(py.stderr, py_root)
    js_err = clean(js.stderr, js_root)
    assert py_err == js_err, (py_err, js_err)
    if json_out:
        assert scrub_json(json.loads(py.stdout)) == scrub_json(json.loads(js.stdout)), \
            (py.stdout, js.stdout)
    else:
        py_out = clean(py.stdout, py_root)
        js_out = clean(js.stdout, js_root)
        assert py_out == js_out, (py_out, js_out)


def write_config(path: Path, widgets: list[dict]) -> None:
    config = default_config().to_dict()
    config["widgets"] = widgets
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(config), encoding="utf-8")


def read_config(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8"))


def scrub_config(config: dict) -> dict:
    config = json.loads(json.dumps(config))
    for widget in config.get("widgets", []):
        widget["id"] = "<id>"
    return config


def make_widget(widget_type: str, widget_id: str, **changes) -> dict:
    widget = Widget.create(widget_type, **changes)
    widget.id = widget_id
    return widget.to_dict()


def shape(value):
    # JSON has one number type; Python's json module just happens to keep
    # 1.0 as a float and 1 as an int (M9). Compare structure, not that.
    if isinstance(value, dict):
        return {key: shape(item) for key, item in value.items()}
    if isinstance(value, list):
        return [shape(item) for item in value]
    if value is None:
        return None
    if isinstance(value, bool):
        return "bool"
    if isinstance(value, (int, float)):
        return "number"
    return type(value).__name__


def normalise_human(text: str) -> str:
    return NUMBER_RE.sub("#", text)


def approval_entries(path: Path):
    data = json.loads(path.read_text(encoding="utf-8"))
    return sorted(
        (entry["id"], tuple(entry["argv"]))
        for entry in data["approvals"].values()
    )


def test_path_and_validate(tmp_path):
    roots = {"py": tmp_path / "py", "js": tmp_path / "js"}
    envs = {kind: make_env(root) for kind, root in roots.items()}
    config = {kind: root / "custom" / "config.json" for kind, root in roots.items()}

    py = run(PYTHON_CLI, ["--config", str(config["py"]), "path"], envs["py"])
    js = run(GJS_CLI, ["--config", str(config["js"]), "path"], envs["js"])
    assert_same(py, js, roots["py"], roots["js"])

    py = run(PYTHON_CLI, ["--config", str(config["py"]), "validate"], envs["py"])
    js = run(GJS_CLI, ["--config", str(config["js"]), "validate"], envs["js"])
    assert_same(py, js, roots["py"], roots["js"])
    assert "0 widget" in py.stdout


def test_add_list_set_move_remove(tmp_path):
    roots = {"py": tmp_path / "py", "js": tmp_path / "js"}
    envs = {kind: make_env(root) for kind, root in roots.items()}
    configs = {kind: root / "custom" / "config.json" for kind, root in roots.items()}
    base = ["--config", None]

    def args_for(kind, *rest):
        return [base[0], str(configs[kind]), *rest]

    py = run(PYTHON_CLI, args_for("py", "add", "clock", "--title", "Desk clock"), envs["py"])
    js = run(GJS_CLI, args_for("js", "add", "clock", "--title", "Desk clock"), envs["js"])
    assert_same(py, js, roots["py"], roots["js"])
    ids = {kind: read_config(configs[kind])["widgets"][0]["id"] for kind in roots}
    assert scrub_config(read_config(configs["py"])) == scrub_config(read_config(configs["js"]))

    py = run(PYTHON_CLI, args_for("py", "list", "--json"), envs["py"])
    js = run(GJS_CLI, args_for("js", "list", "--json"), envs["js"])
    assert_same(py, js, roots["py"], roots["js"], json_out=True)

    for key, value in (("option.show_seconds", "true"), ("enabled", "false")):
        py = run(PYTHON_CLI, args_for("py", "set", ids["py"], key, value), envs["py"])
        js = run(GJS_CLI, args_for("js", "set", ids["js"], key, value), envs["js"])
        assert_same(py, js, roots["py"], roots["js"])
        assert scrub_config(read_config(configs["py"])) == scrub_config(read_config(configs["js"]))

    py = run(PYTHON_CLI, args_for("py", "move", ids["py"], "down"), envs["py"])
    js = run(GJS_CLI, args_for("js", "move", ids["js"], "down"), envs["js"])
    assert_same(py, js, roots["py"], roots["js"])

    py = run(PYTHON_CLI, args_for("py", "remove", ids["py"]), envs["py"])
    js = run(GJS_CLI, args_for("js", "remove", ids["js"]), envs["js"])
    assert_same(py, js, roots["py"], roots["js"])
    assert read_config(configs["py"])["widgets"] == []
    assert read_config(configs["js"])["widgets"] == []


def test_preset_replace_and_malformed(tmp_path):
    roots = {"py": tmp_path / "py", "js": tmp_path / "js"}
    envs = {kind: make_env(root) for kind, root in roots.items()}
    for kind, root in roots.items():
        write_config(root / "custom" / "config.json", [make_widget("clock", "clock1")])

    def args_for(kind, *rest):
        return ["--config", str(roots[kind] / "custom" / "config.json"), *rest]

    py = run(PYTHON_CLI, args_for("py", "preset", "minimal"), envs["py"])
    js = run(GJS_CLI, args_for("js", "preset", "minimal"), envs["js"])
    assert_same(py, js, roots["py"], roots["js"])
    assert py.returncode == 1 and "--replace" in py.stderr

    py = run(PYTHON_CLI, args_for("py", "preset", "minimal", "--replace"), envs["py"])
    js = run(GJS_CLI, args_for("js", "preset", "minimal", "--replace"), envs["js"])
    assert_same(py, js, roots["py"], roots["js"])
    assert scrub_config(read_config(roots["py"] / "custom" / "config.json")) == \
        scrub_config(read_config(roots["js"] / "custom" / "config.json"))

    for kind, root in roots.items():
        (root / "custom" / "config.json").write_text("not json", encoding="utf-8")
    py = run(PYTHON_CLI, args_for("py", "add", "clock"), envs["py"])
    js = run(GJS_CLI, args_for("js", "add", "clock"), envs["js"])
    assert py.returncode == js.returncode == 1
    assert "read-only" in py.stderr and "read-only" in js.stderr
    assert (roots["py"] / "custom" / "config.json").read_text() == "not json"
    assert (roots["js"] / "custom" / "config.json").read_text() == "not json"


def test_snapshot_structure_and_human_text(tmp_path):
    roots = {"py": tmp_path / "py", "js": tmp_path / "js"}
    envs = {kind: make_env(root) for kind, root in roots.items()}

    py = run(PYTHON_CLI, ["snapshot", "--json", "--interval", "0.05"], envs["py"])
    js = run(GJS_CLI, ["snapshot", "--json", "--interval", "0.05"], envs["js"])
    assert py.returncode == js.returncode == 0, (py.stderr, js.stderr)
    py_payload = json.loads(py.stdout)
    js_payload = json.loads(js.stdout)
    assert shape(py_payload) == shape(js_payload)
    assert py_payload["memory"]["total"] > 0
    assert py_payload["disk"]["path"] == "/"
    assert len(py_payload["cores"]) == len(js_payload["cores"])

    py = run(PYTHON_CLI, ["snapshot", "--json", "--interval", "0.05", "cpu", "memory"], envs["py"])
    js = run(GJS_CLI, ["snapshot", "--json", "--interval", "0.05", "cpu", "memory"], envs["js"])
    assert py.returncode == js.returncode == 0
    py_selected = json.loads(py.stdout)
    js_selected = json.loads(js.stdout)
    assert set(py_selected) == set(js_selected) == {"cpu", "memory"}
    assert shape(py_selected) == shape(js_selected)
    assert clean(py.stderr, roots["py"]) == clean(js.stderr, roots["js"])

    py = run(PYTHON_CLI, ["snapshot", "--interval", "0.05"], envs["py"])
    js = run(GJS_CLI, ["snapshot", "--interval", "0.05"], envs["js"])
    assert py.returncode == js.returncode == 0
    assert normalise_human(py.stdout) == normalise_human(js.stdout), (py.stdout, js.stdout)
    assert clean(py.stderr, roots["py"]) == clean(js.stderr, roots["js"])

    for bad in ("0.01", "31", "nan"):
        py = run(PYTHON_CLI, ["snapshot", "--interval", bad], envs["py"])
        js = run(GJS_CLI, ["snapshot", "--interval", bad], envs["js"])
        assert_same(py, js, roots["py"], roots["js"])
        assert py.returncode == 1


SNAPSHOT_FIXTURE = {
    "timestamp": 1e20,
    "cpu": {"percent": 5.0, "cores": 4, "load": [1e-5, 1e16, -0.0]},
    "memory": {"total": 1000, "available": 400, "used": 600, "percent": 100.0},
    "disk": {"path": "/", "total": 100, "used": 40, "free": 60, "percent": 40.0},
    "network": {
        "received": 10, "transmitted": 20,
        "received_per_second": 1e-5, "transmitted_per_second": 1e16,
    },
    "battery": {
        "name": "BAT0", "percent": 77, "status": "Charging",
        "charging": True, "full": False,
    },
    "temperature": {
        "sensor": "x86_pkg_temp", "celsius": -0.0,
        "all": {"acpitz": 1.5e-7, "x86_pkg_temp": 1e21},
    },
    "uptime": 0.0001,
    "cores": [0.0, 12.5],
    "disk_io": {
        "read_per_second": 1.2345678901234567, "write_per_second": 1.0,
        "busy": 0.5, "disks": 1,
    },
    "system": {"hostname": "café", "os": "Tést OS 😀", "kernel": "6.0\x01\x7f"},
}


def test_snapshot_type_human_bytes(tmp_path):
    """The human `snapshot [types...]` encoder must match json.dumps exactly,
    including integral floats (5.0), for every section."""
    fixture = tmp_path / "snapshot.json"
    fixture.write_text(json.dumps(SNAPSHOT_FIXTURE), encoding="utf-8")
    script = tmp_path / "encode_snapshot.js"
    snapshot_uri = (ROOT / "cli" / "snapshot.js").as_uri()
    script.write_text(
        "import GLib from 'gi://GLib';\n"
        f"import {{pythonJson, SNAPSHOT_SCHEMA}} from '{snapshot_uri}';\n"
        "const fixture = JSON.parse(new TextDecoder().decode("
        f"GLib.file_get_contents({json.dumps(str(fixture))})[1]));\n"
        "for (const type of Object.keys(fixture))\n"
        "    print(`${type}: ${pythonJson(fixture[type], SNAPSHOT_SCHEMA[type])}`);\n",
        encoding="utf-8",
    )
    result = subprocess.run(
        ["gjs", "-m", str(script)], cwd=ROOT, env=make_env(tmp_path / "env"),
        text=True, capture_output=True, timeout=30,
    )
    assert result.returncode == 0, result.stderr
    expected = "".join(
        f"{name}: {json.dumps(value, ensure_ascii=False)}\n"
        for name, value in SNAPSHOT_FIXTURE.items()
    )
    assert result.stdout == expected


def test_snapshot_machine_json_structure(tmp_path):
    """Machine --json is compared structurally (M9): Python's ``1.0`` and
    JSON.stringify's ``1`` are the same JSON number."""
    fixture = tmp_path / "snapshot.json"
    fixture.write_text(json.dumps(SNAPSHOT_FIXTURE), encoding="utf-8")
    script = tmp_path / "machine_snapshot.js"
    script.write_text(
        "import GLib from 'gi://GLib';\n"
        "const fixture = JSON.parse(new TextDecoder().decode("
        f"GLib.file_get_contents({json.dumps(str(fixture))})[1]));\n"
        "print(JSON.stringify(fixture));\n",
        encoding="utf-8",
    )
    result = subprocess.run(
        ["gjs", "-m", str(script)], cwd=ROOT, env=make_env(tmp_path / "env"),
        text=True, capture_output=True, timeout=30,
    )
    assert result.returncode == 0, result.stderr
    js_payload = json.loads(result.stdout)
    py_payload = json.loads(json.dumps(SNAPSHOT_FIXTURE))
    assert shape(js_payload) == shape(py_payload)
    assert js_payload["system"] == py_payload["system"]
    assert set(js_payload["temperature"]["all"]) == set(py_payload["temperature"]["all"])
    assert all(
        isinstance(value, (int, float)) and not isinstance(value, bool)
        for value in js_payload["temperature"]["all"].values()
    )


def test_snapshot_text_matches_python(tmp_path):
    """Human snapshot text is byte-exact, including omitted absent sections."""
    fixture = {
        "cpu": {"percent": 12.34, "cores": 8, "load": [0.5, 0.25, 0.1]},
        "memory": {"total": 8_000_000_000, "used": 3_200_000_000, "percent": 40.0},
        "disk": {"path": "/mnt/data", "free": 123_456_789, "percent": 42.42},
        "network": {"received_per_second": 1500, "transmitted_per_second": 0},
        "uptime": 90061,
        "battery": None,
        "temperature": None,
    }
    path = tmp_path / "snapshot.json"
    path.write_text(json.dumps(fixture), encoding="utf-8")
    script = tmp_path / "snapshot_text.js"
    stats_uri = (ROOT / "gnome-extension" / "lib" / "stats.js").as_uri()
    snapshot_uri = (ROOT / "cli" / "snapshot.js").as_uri()
    script.write_text(
        "import GLib from 'gi://GLib';\n"
        f"import * as stats from '{stats_uri}';\n"
        f"import {{snapshotText}} from '{snapshot_uri}';\n"
        "const payload = JSON.parse(new TextDecoder().decode("
        f"GLib.file_get_contents({json.dumps(str(path))})[1]));\n"
        "print(snapshotText(payload, stats));\n",
        encoding="utf-8",
    )
    result = subprocess.run(
        ["gjs", "-m", str(script)], cwd=ROOT, env=make_env(tmp_path / "env"),
        text=True, capture_output=True, timeout=30,
    )
    assert result.returncode == 0, result.stderr
    assert result.stdout == snapshot_text(fixture) + "\n"


def test_test_endpoint_overrides_require_widgetry_test(monkeypatch):
    from widgetry import weather

    monkeypatch.setenv("WIDGETRY_GEOCODING_URL", "http://127.0.0.1:9/geo")
    monkeypatch.setenv("WIDGETRY_FORECAST_URL", "http://127.0.0.1:9/forecast")
    for value in (None, "0", "true", "yes"):
        if value is None:
            monkeypatch.delenv("WIDGETRY_TEST", raising=False)
        else:
            monkeypatch.setenv("WIDGETRY_TEST", value)
        assert weather.geocoding_url("Testville").startswith(
            "https://geocoding-api.open-meteo.com/v1/search?")
        assert weather.forecast_url(52.52, 13.405, "celsius").startswith(
            "https://api.open-meteo.com/v1/forecast?")

    monkeypatch.setenv("WIDGETRY_TEST", "1")
    assert weather.geocoding_url("Testville").startswith("http://127.0.0.1:9/geo?")
    assert weather.forecast_url(52.52, 13.405, "celsius").startswith(
        "http://127.0.0.1:9/forecast?")

    monkeypatch.setenv("WIDGETRY_GEOCODING_URL", "")
    monkeypatch.setenv("WIDGETRY_FORECAST_URL", "")
    assert weather.geocoding_url("Testville").startswith(
        "https://geocoding-api.open-meteo.com/")
    assert weather.forecast_url(1, 2, "celsius").startswith(
        "https://api.open-meteo.com/")


def test_weather_search_and_add_city(tmp_path, weather_server):
    roots = {"py": tmp_path / "py", "js": tmp_path / "js"}
    envs = {kind: make_env(root, weather_server) for kind, root in roots.items()}

    py = run(PYTHON_CLI, ["weather", "search", "Testville"], envs["py"])
    js = run(GJS_CLI, ["weather", "search", "Testville"], envs["js"])
    assert_same(py, js, roots["py"], roots["js"])
    assert py.stdout == "12.3456\t-45.6789\tTestville, Test Region, Testland\n"

    py = run(PYTHON_CLI, ["weather", "search", "Testville", "--json"], envs["py"])
    js = run(GJS_CLI, ["weather", "search", "Testville", "--json"], envs["js"])
    assert_same(py, js, roots["py"], roots["js"], json_out=True)

    py = run(PYTHON_CLI, ["weather", "search", "Nowhere"], envs["py"])
    js = run(GJS_CLI, ["weather", "search", "Nowhere"], envs["js"])
    assert_same(py, js, roots["py"], roots["js"])
    assert py.stdout == "No place called 'Nowhere' was found\n"

    py = run(PYTHON_CLI, ["add", "weather", "--city", "Testville"], envs["py"])
    js = run(GJS_CLI, ["add", "weather", "--city", "Testville"], envs["js"])
    assert_same(py, js, roots["py"], roots["js"])
    py_widget = read_config(roots["py"] / "config" / "widgetry" / "config.json")["widgets"][0]
    js_widget = read_config(roots["js"] / "config" / "widgetry" / "config.json")["widgets"][0]
    for widget in (py_widget, js_widget):
        widget["id"] = "<id>"
    assert py_widget == js_widget
    assert py_widget["options"]["location"] == "Testville"
    assert py_widget["options"]["latitude"] == 12.3456
    assert py_widget["options"]["longitude"] == -45.6789


def test_weather_show_and_cache(tmp_path, weather_server):
    roots = {"py": tmp_path / "py", "js": tmp_path / "js"}
    envs = {kind: make_env(root, weather_server) for kind, root in roots.items()}
    for kind, root in roots.items():
        widget = make_widget(
            "weather", "weather1",
            options={
                "location": "Testville", "latitude": 12.3456,
                "longitude": -45.6789, "units": "celsius", "show_forecast": True,
            },
        )
        write_config(root / "config" / "widgetry" / "config.json", [widget])

    py = run(PYTHON_CLI, ["weather", "show", "weather1"], envs["py"])
    js = run(GJS_CLI, ["weather", "show", "weather1"], envs["js"])
    assert_same(py, js, roots["py"], roots["js"])
    expected = (
        "Testville: 12°C, Overcast\n"
        "  2026-01-02: Light rain, 10°C / 2°C\n"
        "  2026-01-03: Clear, 17°C / 6°C\n"
        "  2026-01-04: Partly cloudy, 12°C / 5°C\n"
    )
    assert py.stdout == expected

    relative = Path("cache/widgetry/weather/12.346_m45.679_celsius.json")
    py_cache = json.loads((roots["py"] / relative).read_text())
    js_cache = json.loads((roots["js"] / relative).read_text())
    py_cache.pop("fetched_at", None)
    js_cache.pop("fetched_at", None)
    assert py_cache == js_cache

    # A fresh cache means no request: point the forecast URL at a closed port
    # and require identical output.
    for kind in roots:
        envs[kind]["WIDGETRY_FORECAST_URL"] = "http://127.0.0.1:1/forecast"
    py = run(PYTHON_CLI, ["weather", "show", "weather1"], envs["py"])
    js = run(GJS_CLI, ["weather", "show", "weather1"], envs["js"])
    assert_same(py, js, roots["py"], roots["js"])
    assert py.stdout == expected

    # Stale cache: both fetch again and print the fresh reading.
    for kind, root in roots.items():
        path = root / relative
        data = json.loads(path.read_text())
        data["fetched_at"] = 1
        path.write_text(json.dumps(data))
        envs[kind]["WIDGETRY_FORECAST_URL"] = f"{weather_server}/forecast"
    py = run(PYTHON_CLI, ["weather", "show", "weather1"], envs["py"])
    js = run(GJS_CLI, ["weather", "show", "weather1"], envs["js"])
    assert_same(py, js, roots["py"], roots["js"])
    assert py.stdout == expected


def test_approve_command_widget(tmp_path):
    roots = {"py": tmp_path / "py", "js": tmp_path / "js"}
    envs = {kind: make_env(root) for kind, root in roots.items()}
    for kind, root in roots.items():
        write_config(root / "config" / "widgetry" / "config.json",
                     [make_widget("command", "cmd1")])
        config = read_config(root / "config" / "widgetry" / "config.json")
        config["widgets"][0]["options"]["argv"] = ["printf", "hello"]
        (root / "config" / "widgetry" / "config.json").write_text(json.dumps(config))

    py = run(PYTHON_CLI, ["approve", "cmd1"], envs["py"])
    js = run(GJS_CLI, ["approve", "cmd1"], envs["js"])
    assert_same(py, js, roots["py"], roots["js"])
    assert py.stdout == "Approved cmd1: printf hello\n"

    py_entries = approval_entries(roots["py"] / "state/widgetry/approvals.json")
    js_entries = approval_entries(roots["js"] / "state/widgetry/approvals.json")
    assert py_entries == js_entries == [("cmd1", ("printf", "hello"))]

    # Cross-runtime: each implementation must accept the other's file/key.
    checker = tmp_path / "check_approval.js"
    approvals_uri = (ROOT / "gnome-extension" / "lib" / "approvals.js").as_uri()
    checker.write_text(
        f"import {{isApproved}} from '{approvals_uri}';\n"
        "print(isApproved('cmd1', ['printf', 'hello']) ? 'yes' : 'no');\n"
        "print(isApproved('cmd1', ['printf', 'bye']) ? 'yes' : 'no');\n"
    )
    for kind, root in roots.items():
        env = envs[kind]
        js_check = subprocess.run(
            ["gjs", "-m", str(checker)], cwd=ROOT, env=env, text=True,
            capture_output=True, timeout=30,
        )
        assert js_check.returncode == 0, js_check.stderr
        assert js_check.stdout.splitlines() == ["yes", "no"]
        py_check = subprocess.run(
            [sys.executable, "-c",
             "from widgetry import approvals; "
             "print('yes' if approvals.is_approved('cmd1', ['printf', 'hello']) else 'no'); "
             "print('yes' if approvals.is_approved('cmd1', ['printf', 'bye']) else 'no')"],
            cwd=ROOT, env=env, text=True, capture_output=True, timeout=30,
        )
        assert py_check.returncode == 0, py_check.stderr
        assert py_check.stdout.splitlines() == ["yes", "no"]

    # Wrong widget type is the same clean error in both.
    for kind, root in roots.items():
        write_config(root / "config" / "widgetry" / "config.json",
                     [make_widget("clock", "clock1")])
    py = run(PYTHON_CLI, ["approve", "clock1"], envs["py"])
    js = run(GJS_CLI, ["approve", "clock1"], envs["js"])
    assert_same(py, js, roots["py"], roots["js"])
    assert py.returncode == 1
    assert py.stderr == "widgetry: clock1 is a clock widget, not a command\n"


def test_weather_failures_are_silent_and_match(tmp_path):
    roots = {"py": tmp_path / "py", "js": tmp_path / "js"}
    envs = {kind: make_env(root, "http://127.0.0.1:1") for kind, root in roots.items()}

    py = run(PYTHON_CLI, ["weather", "search", "Testville"], envs["py"])
    js = run(GJS_CLI, ["weather", "search", "Testville"], envs["js"])
    assert_same(py, js, roots["py"], roots["js"])
    assert py.returncode == 1
    assert py.stderr == "widgetry: could not reach the weather service\n"

    py = run(PYTHON_CLI, ["add", "weather", "--city", "Testville"], envs["py"])
    js = run(GJS_CLI, ["add", "weather", "--city", "Testville"], envs["js"])
    assert_same(py, js, roots["py"], roots["js"])
    assert py.returncode == 1
    assert py.stderr == (
        "widgetry: could not look up 'Testville': could not reach the weather service\n"
    )

    for kind, root in roots.items():
        widget = make_widget(
            "weather", "weather1",
            options={
                "location": "Testville", "latitude": 12.3456,
                "longitude": -45.6789, "units": "celsius", "show_forecast": True,
            },
        )
        write_config(root / "config" / "widgetry" / "config.json", [widget])
    py = run(PYTHON_CLI, ["weather", "show", "weather1"], envs["py"])
    js = run(GJS_CLI, ["weather", "show", "weather1"], envs["js"])
    assert_same(py, js, roots["py"], roots["js"])
    assert py.returncode == 1
    assert py.stderr == "widgetry: could not reach the weather service\n"

    relative = Path("cache/widgetry/weather/12.346_m45.679_celsius.json")
    for kind, root in roots.items():
        path = root / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps({
            "temperature": 7, "code": 0, "daily": [],
            "fetched_at": 1, "units": "celsius",
        }))
    py = run(PYTHON_CLI, ["weather", "show", "weather1"], envs["py"])
    js = run(GJS_CLI, ["weather", "show", "weather1"], envs["js"])
    assert_same(py, js, roots["py"], roots["js"])
    assert py.returncode == 0
    assert py.stdout == (
        "Testville: 7°C, Clear\n"
        "  (offline: showing the last saved reading)\n"
    )
    assert py.stderr == ""
    assert js.stderr == ""


def write_live_lock(path: Path) -> None:
    pid = os.getpid()
    stat = Path(f"/proc/{pid}/stat").read_text(encoding="utf-8")
    start = stat[stat.rfind(")") + 2:].split(" ")[19]
    boot = Path("/proc/sys/kernel/random/boot_id").read_text(encoding="utf-8").strip()
    path.write_text(json.dumps({
        "pid": pid, "boot_id": boot, "start_time": start, "tool": "test",
    }), encoding="utf-8")


def test_approve_read_only_file_and_lock(tmp_path):
    roots = {"py": tmp_path / "py", "js": tmp_path / "js"}
    envs = {kind: make_env(root) for kind, root in roots.items()}
    for kind, root in roots.items():
        config = make_widget("command", "cmd1")
        config["options"]["argv"] = ["printf", "hello"]
        write_config(root / "config" / "widgetry" / "config.json", [config])
        (root / "config" / "widgetry" / "config.json").chmod(0o444)

    py = run(PYTHON_CLI, ["approve", "cmd1"], envs["py"])
    js = run(GJS_CLI, ["approve", "cmd1"], envs["js"])
    assert_same(py, js, roots["py"], roots["js"])
    assert py.returncode == 0
    assert py.stdout == "Approved cmd1: printf hello\n"

    for kind, root in roots.items():
        (root / "config" / "widgetry" / "config.json").chmod(0o644)
        write_live_lock(root / "config" / "widgetry" / "config.json.lock")
    py = run(PYTHON_CLI, ["approve", "cmd1"], envs["py"])
    js = run(GJS_CLI, ["approve", "cmd1"], envs["js"])
    assert_same(py, js, roots["py"], roots["js"])
    assert py.returncode == 75
    assert py.stderr == (
        "widgetry: configuration is busy; another Widgetry window is saving, try again\n"
    )
    for kind, root in roots.items():
        (root / "config" / "widgetry" / "config.json.lock").unlink()

def plugin_env(root: Path) -> dict[str, str]:
    env = make_env(root)
    env.pop("WIDGETRY_NO_HOST_ACCESS", None)
    env.pop("WIDGETRY_WEATHER_OFFLINE", None)
    return env


def without_generator(bundle: dict) -> dict:
    return {key: value for key, value in bundle.items() if key != "generator"}


def plugin_grants(path: Path) -> dict:
    data = json.loads(path.read_text(encoding="utf-8"))
    for entry in data.get("plugins", {}).values():
        entry.pop("reviewed_at", None)
    return data


def test_export_import_sync(tmp_path):
    roots = {"py": tmp_path / "py", "js": tmp_path / "js"}
    envs = {kind: make_env(root) for kind, root in roots.items()}
    configs = {kind: root / "custom" / "config.json" for kind, root in roots.items()}
    for kind, root in roots.items():
        command = make_widget("command", "cmd1")
        command["options"]["argv"] = ["/bin/echo", "secret"]
        tasks = make_widget("tasks", "tasks1")
        tasks["options"]["file"] = "/home/someone/todo.txt"
        write_config(configs[kind], [command, tasks, make_widget("clock", "clock1")])

    def args_for(kind, *rest):
        return ["--config", str(configs[kind]), *rest]

    # Export to a file: local commands and paths are blanked.
    bundles = {}
    for kind in roots:
        out = roots[kind] / "layout.json"
        result = run(PYTHON_CLI if kind == "py" else GJS_CLI,
                     args_for(kind, "export", str(out)), envs[kind])
        assert result.returncode == 0, result.stderr
        bundles[kind] = json.loads(out.read_text(encoding="utf-8"))
    assert without_generator(bundles["py"]) == without_generator(bundles["js"])
    assert bundles["py"]["widgets"][0]["options"]["argv"] == []
    assert bundles["py"]["widgets"][1]["options"]["file"] == ""
    assert "/bin/echo" not in json.dumps(bundles["js"])

    # Export to stdout is the same bundle (generator version differs by design).
    py = run(PYTHON_CLI, args_for("py", "export"), envs["py"])
    js = run(GJS_CLI, args_for("js", "export"), envs["js"])
    assert py.returncode == js.returncode == 0
    assert without_generator(json.loads(py.stdout)) == without_generator(json.loads(js.stdout))

    # Import into a fresh config: notes, local settings and ids match.
    for kind in roots:
        target = roots[kind] / "target.json"
        result = run(PYTHON_CLI if kind == "py" else GJS_CLI,
                     ["--config", str(target), "import", str(roots[kind] / "layout.json")],
                     envs[kind])
        assert result.returncode == 0, result.stderr
        assert result.stdout.startswith("Imported 3 widget(s)\n")
        assert "tasks1" in result.stdout and "needs a local setting" in result.stdout
        assert result.stderr == f"the desktop reads {roots[kind] / 'config/widgetry/config.json'}\n"
    py_config = read_config(roots["py"] / "target.json")
    js_config = read_config(roots["js"] / "target.json")
    assert scrub_config(py_config) == scrub_config(js_config)
    assert py_config["widgets"][1]["options"]["file"] == ""

    # Replace keeps local options for matching types and removes secrets.
    for kind, root in roots.items():
        target = root / "target.json"
        config = read_config(target)
        config["widgets"][1]["options"]["file"] = "/mine/todo.txt"
        target.write_text(json.dumps(config), encoding="utf-8")
        credentials = root / "state" / "widgetry" / "credentials.json"
        credentials.parent.mkdir(parents=True, exist_ok=True)
        credentials.write_text(json.dumps({"version": 1, "widgets": {
            "cmd1": {"token": {"value": "a", "bound": ""}},
            "tasks1": {"token": {"value": "b", "bound": ""}},
            "clock1": {"token": {"value": "c", "bound": ""}},
        }}), encoding="utf-8")
        replacement = root / "replacement.json"
        replacement.write_text(json.dumps({
            "format": "widgetry-layout",
            "version": 1,
            "appearance": bundles[kind]["appearance"],
            "widgets": [bundles[kind]["widgets"][2]],
        }), encoding="utf-8")
        result = run(PYTHON_CLI if kind == "py" else GJS_CLI,
                     ["--config", str(target), "import", str(replacement), "--replace"],
                     envs[kind])
        assert result.returncode == 0, result.stderr
        assert result.stdout == "Replaced the layout with 1 widget(s)\n"
        remaining = json.loads(credentials.read_text(encoding="utf-8"))["widgets"]
        assert set(remaining) == {"clock1"}

    # Sync: dry run writes nothing, real run writes the shared file, then
    # a second run is already in sync. Missing folders fail cleanly.
    for kind, root in roots.items():
        shared = root / "shared"
        shared.mkdir()
        result = run(PYTHON_CLI if kind == "py" else GJS_CLI,
                     args_for(kind, "sync", str(shared), "--dry-run"), envs[kind])
        assert result.returncode == 0, result.stderr
        assert result.stdout == "Shared this computer's changes\n(dry run: nothing was changed)\n"
        assert not (shared / "widgetry-layout.json").exists()
        result = run(PYTHON_CLI if kind == "py" else GJS_CLI,
                     args_for(kind, "sync", str(shared)), envs[kind])
        assert result.returncode == 0, result.stderr
        assert result.stdout == "Shared this computer's changes\n"
        assert (shared / "widgetry-layout.json").exists()
        result = run(PYTHON_CLI if kind == "py" else GJS_CLI,
                     args_for(kind, "sync", str(shared)), envs[kind])
        assert result.returncode == 0, result.stderr
        assert result.stdout == "Already in sync\n"
        result = run(PYTHON_CLI if kind == "py" else GJS_CLI,
                     args_for(kind, "sync", str(root / "missing")), envs[kind])
        assert result.returncode == 1
        assert "not a folder" in result.stderr
    py_shared = json.loads((roots["py"] / "shared" / "widgetry-layout.json").read_text())
    js_shared = json.loads((roots["js"] / "shared" / "widgetry-layout.json").read_text())
    assert without_generator(py_shared) == without_generator(js_shared)


def test_sync_conflicts_and_empty_folder(tmp_path):
    roots = {"py": tmp_path / "py", "js": tmp_path / "js"}
    envs = {kind: make_env(root) for kind, root in roots.items()}
    results = {}
    for prefer in ("local", "remote"):
        for kind, root in roots.items():
            cli = PYTHON_CLI if kind == "py" else GJS_CLI
            case = root / prefer
            config = case / "config.json"
            shared = case / "shared"
            shared.mkdir(parents=True)
            write_config(config, [make_widget("clock", "clock1", title="Base")])
            result = run(cli, ["--config", str(config), "sync", str(shared)], envs[kind])
            assert result.returncode == 0, result.stderr

            # Both sides change the same field after the shared base.
            write_config(config, [make_widget("clock", "clock1", title="Mine")])
            bundle = json.loads((shared / "widgetry-layout.json").read_text(encoding="utf-8"))
            bundle["widgets"][0]["title"] = "Theirs"
            (shared / "widgetry-layout.json").write_text(json.dumps(bundle), encoding="utf-8")
            result = run(cli, ["--config", str(config), "sync", str(shared),
                               "--prefer", prefer], envs[kind])
            assert result.returncode == 0, result.stderr
            if prefer == "local":
                assert result.stdout == (
                    "Changed on both sides: Mine (clock1)\n"
                    "Shared this computer's changes\n")
                assert read_config(config)["widgets"][0]["title"] == "Mine"
            else:
                assert result.stdout == (
                    "Updated: Theirs (clock1)\n"
                    "Changed on both sides: Theirs (clock1)\n")
                assert read_config(config)["widgets"][0]["title"] == "Theirs"
            results[prefer, kind] = result
    for prefer in ("local", "remote"):
        assert_same(results[prefer, "py"], results[prefer, "js"],
                    roots["py"], roots["js"])


def test_sync_empty_folder_means_current_directory(tmp_path):
    roots = {"py": tmp_path / "py", "js": tmp_path / "js"}
    envs = {kind: make_env(root) for kind, root in roots.items()}
    results = []
    for kind, root in roots.items():
        cli = PYTHON_CLI if kind == "py" else GJS_CLI
        config = root / "config" / "widgetry" / "config.json"
        write_config(config, [make_widget("clock", "clock1")])
        work = root / "work"
        work.mkdir()
        # The Python CLI runs from the checkout; preserve that import path
        # while the subprocess cwd is the empty sync folder.
        env = dict(envs[kind], PYTHONPATH=str(ROOT))
        result = run(cli, ["--config", str(config), "sync", ""], env, cwd=work)
        assert result.returncode == 0, result.stderr
        assert result.stdout == "Shared this computer's changes\n"
        assert (work / "widgetry-layout.json").exists()
        result = run(cli, ["--config", str(config), "sync", ""], env, cwd=work)
        assert result.returncode == 0, result.stderr
        assert result.stdout == "Already in sync\n"
        results.append(result)
    assert_same(results[0], results[1], roots["py"], roots["js"])


def test_import_conky(tmp_path):
    roots = {"py": tmp_path / "py", "js": tmp_path / "js"}
    envs = {kind: make_env(root) for kind, root in roots.items()}
    source = tmp_path / "demo.conkyrc"
    source.write_text(
        "conky.config = { alignment = 'top_left', gap_x = 12, gap_y = 9, "
        "minimum_width = 300, update_interval = 2.5 };\n"
        "conky.text = [[\nCPU ${cpu}% ${exec echo hi}\n]];\n",
        encoding="utf-8",
    )
    for kind, root in roots.items():
        config = root / "config" / "widgetry" / "config.json"
        result = run(PYTHON_CLI if kind == "py" else GJS_CLI,
                     ["--config", str(config), "import-conky", str(source), "--dry-run"],
                     envs[kind])
        assert result.returncode == 0, result.stderr
        assert result.stdout == "CPU ${cpu}% ?exec\n"
        assert result.stderr == ("warning: Command and Lua directives were replaced with ?exec; "
                                 "use an approved Command widget instead\n")
        assert not config.exists()

        result = run(PYTHON_CLI if kind == "py" else GJS_CLI,
                     ["--config", str(config), "import-conky", str(source)], envs[kind])
        assert result.returncode == 0, result.stderr
        assert re.fullmatch(r"Imported [0-9a-f]{12} \(demo\)\n", result.stdout)
        assert result.stderr == ("warning: Command and Lua directives were replaced with ?exec; "
                                 "use an approved Command widget instead\n")
    py_widget = read_config(roots["py"] / "config/widgetry/config.json")["widgets"][0]
    js_widget = read_config(roots["js"] / "config/widgetry/config.json")["widgets"][0]
    py_widget["id"] = js_widget["id"] = "<id>"
    assert py_widget == js_widget
    assert py_widget["type"] == "template"
    assert py_widget["title"] == "demo"
    assert py_widget["anchor"] == "top-left"
    assert (py_widget["x"], py_widget["y"], py_widget["width"]) == (12, 9, 300)
    assert py_widget["refresh"] == 2.5
    assert py_widget["options"] == {"template": "CPU ${cpu}% ?exec", "align": "left"}

    # A missing source file is the same clean error in both.
    py = run(PYTHON_CLI, ["--config", str(roots["py"] / "config/widgetry/config.json"),
                          "import-conky", str(tmp_path / "missing.conkyrc")], envs["py"])
    js = run(GJS_CLI, ["--config", str(roots["js"] / "config/widgetry/config.json"),
                       "import-conky", str(tmp_path / "missing.conkyrc")], envs["js"])
    assert_same(py, js, roots["py"], roots["js"])
    assert py.returncode == 1
    assert "could not read" in py.stderr and "No such file or directory" in py.stderr


def test_import_conky_multiple_warnings(tmp_path):
    roots = {"py": tmp_path / "py", "js": tmp_path / "js"}
    envs = {kind: make_env(root) for kind, root in roots.items()}
    source = tmp_path / "warn.conkyrc"
    source.write_text(
        "conky.config = { alignment = 'somewhere_odd' };\n"
        "conky.text = [[\n${exec echo hi}\n${lua foo}\n]];\n",
        encoding="utf-8",
    )
    empty = tmp_path / "empty.conkyrc"
    empty.write_text("conky.config = { alignment = 'nowhere' };\n", encoding="utf-8")
    command_warning = (
        "warning: Command and Lua directives were replaced with ?exec; "
        "use an approved Command widget instead\n")
    for kind, root in roots.items():
        cli = PYTHON_CLI if kind == "py" else GJS_CLI
        config = root / "config" / "widgetry" / "config.json"
        result = run(cli, ["--config", str(config), "import-conky", str(source), "--dry-run"],
                     envs[kind])
        assert result.returncode == 0, result.stderr
        assert result.stdout == "?exec\n?exec\n"
        assert result.stderr == (
            command_warning + "warning: Unknown alignment 'somewhere_odd'; using top-left\n")

        result = run(cli, ["--config", str(config), "import-conky", str(empty), "--dry-run"],
                     envs[kind])
        assert result.returncode == 0, result.stderr
        assert result.stdout == "\n"
        assert result.stderr == (
            "warning: No Conky TEXT section was found\n"
            "warning: Unknown alignment 'nowhere'; using top-left\n")

        result = run(cli, ["--config", str(config), "import-conky", str(source)], envs[kind])
        assert result.returncode == 0, result.stderr
        assert re.fullmatch(r"Imported [0-9a-f]{12} \(warn\)\n", result.stdout)
        assert result.stderr == (
            command_warning + "warning: Unknown alignment 'somewhere_odd'; using top-left\n")
    py_widget = read_config(roots["py"] / "config/widgetry/config.json")["widgets"][0]
    js_widget = read_config(roots["js"] / "config/widgetry/config.json")["widgets"][0]
    py_widget["id"] = js_widget["id"] = "<id>"
    assert py_widget == js_widget
    assert py_widget["options"] == {"template": "?exec\n?exec", "align": "left"}
    assert py_widget["anchor"] == "top-left"


def test_plugin_local_lifecycle(tmp_path):
    roots = {"py": tmp_path / "py", "js": tmp_path / "js"}
    envs = {kind: plugin_env(root) for kind, root in roots.items()}
    folder = tmp_path / "command-demo"
    folder.mkdir()
    manifest = {
        "api": 2,
        "id": "command-demo",
        "name": "Command Demo",
        "description": "",
        "version": "1.0.0",
        "author": "",
        "homepage": "",
        "icon": "application-x-addon-symbolic",
        "refresh": 600,
        "permissions": {"hosts": [], "files": [], "commands": [["my-script", "--json"]]},
        "settings": [],
        "source": {"type": "command", "argv": ["my-script", "--json"], "format": "json"},
        "view": {"layout": "big", "value": "{data.value}"},
    }
    (folder / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
    argv = manifest["source"]["argv"]
    base_manifest = json.loads(json.dumps(manifest))

    for kind, root in roots.items():
        cli = PYTHON_CLI if kind == "py" else GJS_CLI
        manifest = json.loads(json.dumps(base_manifest))
        (folder / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
        result = run(cli, ["plugin", "install", str(folder)], envs[kind])
        assert result.returncode == 1
        assert result.stdout.startswith("Install command-demo?\n")
        assert 'Runs: ["my-script","--json"]' in result.stdout
        assert result.stderr == "widgetry: rerun with --yes to accept these permissions\n"
        assert not (root / "data/widgetry/plugins/command-demo").exists()

        result = run(cli, ["plugin", "install", str(folder), "--yes"], envs[kind])
        assert result.returncode == 0, result.stderr
        assert "Installed Command Demo. Add it in Widgetry: Add Widget → Community Widget" \
            in result.stdout
        result = run(cli, ["plugin", "list"], envs[kind])
        assert result.stdout == "command-demo\t1.0.0\tCommand Demo\n"

        result = run(cli, ["plugin", "approve", "command-demo"], envs[kind])
        assert result.returncode == 0, result.stderr
        assert "Approved command-demo: [\"my-script\",\"--json\"]" in result.stdout
        assert "your user permissions" in result.stdout
        entries = approval_entries(root / "state/widgetry/approvals.json")
        assert entries == [("plugin:command-demo", ("my-script", "--json"))]

        # Metadata-only update keeps the exact-argv grant.
        manifest["name"] = "Command Demo 2"
        manifest["version"] = "1.1.0"
        (folder / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
        result = run(cli, ["plugin", "update", "command-demo"], envs[kind])
        assert result.returncode == 0, result.stderr
        assert result.stdout == "command-demo: updated to 1.1.0\n"
        assert approval_entries(root / "state/widgetry/approvals.json") == [
            ("plugin:command-demo", ("my-script", "--json"))]

        result = run(cli, ["plugin", "remove", "command-demo"], envs[kind])
        assert result.returncode == 0, result.stderr
        assert result.stdout == (
            "Removed command-demo. Widgets that used it show 'Plugin not installed'.\n")
        assert approval_entries(root / "state/widgetry/approvals.json") == []
        assert not (root / "data/widgetry/plugins/command-demo").exists()
        result = run(cli, ["plugin", "remove", "command-demo"], envs[kind])
        assert result.returncode == 1
        assert result.stderr == "widgetry: command-demo is not installed\n"

    assert not (roots["py"] / "data/widgetry/plugins/command-demo").exists()
    assert not (roots["js"] / "data/widgetry/plugins/command-demo").exists()


class PluginHandler(BaseHTTPRequestHandler):
    def do_GET(self):  # noqa: N802 (http.server API)
        parsed = urlparse(self.path)
        state = self.server.state
        port = self.server.server_address[1]
        if parsed.path == "/index.json":
            self._reply(200, state["index_body"]())
        elif parsed.path == "/manifest.json":
            self._reply(200, state["manifest_bytes"])
        elif parsed.path == "/same-index":
            self._reply(302, location="/index.json")
        elif parsed.path == "/cross-index":
            self._reply(302, location=f"http://localhost:{port}/index.json")
        elif parsed.path == "/same-manifest":
            self._reply(302, location="/manifest.json")
        elif parsed.path == "/cross-manifest":
            self._reply(302, location=f"http://localhost:{port}/manifest.json")
        elif parsed.path == "/cross-entry-index":
            self._reply(200, json.dumps({
                "format": "widgetry-plugin-index",
                "version": 1,
                "plugins": [{
                    "id": "demo", "name": "Demo",
                    "manifest": f"http://127.0.0.1:{port}/cross-manifest",
                    "sha256": "",
                }],
            }).encode())
        else:
            self._reply(404)

    def _reply(self, status, body=b"", location=None):
        self.send_response(status)
        if location is not None:
            self.send_header("Location", location)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        if body:
            self.wfile.write(body)

    def log_message(self, *_args):
        pass


@contextmanager
def plugin_server(manifest: dict, sha256: str = ""):
    payload = json.dumps(manifest).encode("utf-8")
    state = {
        "manifest_bytes": payload,
        "index_body": lambda: json.dumps({
            "format": "widgetry-plugin-index",
            "version": 1,
            "plugins": [{
                "id": "demo",
                "name": "Demo",
                "description": "A demo",
                "manifest": "http://127.0.0.1:%d/manifest.json" % state["port"],
                "sha256": state["sha256"],
            }],
        }).encode("utf-8"),
        "sha256": sha256,
    }
    server = ThreadingHTTPServer(("127.0.0.1", 0), PluginHandler)
    server.state = state
    state["port"] = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield server
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=5)


def demo_manifest() -> dict:
    return {
        "api": 1,
        "id": "demo",
        "name": "Demo",
        "description": "A demo",
        "version": "1.0.0",
        "author": "",
        "homepage": "",
        "icon": "application-x-addon-symbolic",
        "refresh": 600,
        "permissions": {"hosts": [], "files": ["~/.cache/demo.txt"]},
        "settings": [],
        "source": {"type": "file", "path": "~/.cache/demo.txt", "format": "text"},
        "view": {"layout": "list", "items": "data.lines", "row": {"label": "{item}"},
                 "empty": "Nothing"},
    }


def test_plugin_loopback_index_and_sha256(tmp_path):
    roots = {"py": tmp_path / "py", "js": tmp_path / "js"}
    envs = {kind: plugin_env(root) for kind, root in roots.items()}
    manifest = demo_manifest()
    payload = json.dumps(manifest).encode("utf-8")
    digest = hashlib.sha256(payload).hexdigest()
    with plugin_server(manifest, digest) as server:
        port = server.server_address[1]
        index_url = f"http://127.0.0.1:{port}/index.json"
        for kind, root in roots.items():
            cli = PYTHON_CLI if kind == "py" else GJS_CLI
            result = run(cli, ["plugin", "available", "--index", index_url], envs[kind])
            assert result.returncode == 0, result.stderr
            assert result.stdout == "demo\tDemo\tA demo\n"
            result = run(cli, ["plugin", "install", "demo", "--yes", "--index", index_url],
                         envs[kind])
            assert result.returncode == 0, result.stderr
            assert result.stdout.startswith("Install demo?\n")
            assert "Installed Demo. Add it in Widgetry: Add Widget → Community Widget" \
                in result.stdout
            installed = root / "data/widgetry/plugins/demo/manifest.json"
            assert installed.read_bytes() == payload
            assert plugin_grants(root / "state/widgetry/plugins.json") == {
                "version": 1,
                "plugins": {"demo": {
                    "sha256": digest,
                    "source": "index:demo",
                    "version": "1.0.0",
                }},
            }

        # Same index id with a different payload is refused.
        manifest["version"] = "2.0.0"
        server.state["manifest_bytes"] = json.dumps(manifest).encode("utf-8")
        for kind, root in roots.items():
            cli = PYTHON_CLI if kind == "py" else GJS_CLI
            result = run(cli, ["plugin", "install", "demo", "--yes", "--index", index_url],
                         envs[kind])
            assert result.returncode == 1
            assert result.stderr == (
                "widgetry: demo does not match the index; try again later\n")

        # Updating the index hash makes update install the new version.
        server.state["sha256"] = hashlib.sha256(server.state["manifest_bytes"]).hexdigest()
        for kind, root in roots.items():
            cli = PYTHON_CLI if kind == "py" else GJS_CLI
            result = run(cli, ["plugin", "update", "demo", "--index", index_url], envs[kind])
            assert result.returncode == 0, result.stderr
            assert result.stdout == "demo: updated to 2.0.0\n"
            assert json.loads(
                (root / "data/widgetry/plugins/demo/manifest.json").read_text()
            )["version"] == "2.0.0"


def test_plugin_direct_url_source_and_update(tmp_path):
    roots = {"py": tmp_path / "py", "js": tmp_path / "js"}
    envs = {kind: plugin_env(root) for kind, root in roots.items()}
    manifest = demo_manifest()
    with plugin_server(manifest) as server:
        url = f"http://127.0.0.1:{server.server_address[1]}/manifest.json"
        for kind, root in roots.items():
            cli = PYTHON_CLI if kind == "py" else GJS_CLI
            result = run(cli, ["plugin", "install", url, "--yes"], envs[kind])
            assert result.returncode == 0, result.stderr
            grants = json.loads(
                (root / "state/widgetry/plugins.json").read_text(encoding="utf-8"))
            assert grants["plugins"]["demo"]["source"] == url

        manifest["version"] = "1.1.0"
        server.state["manifest_bytes"] = json.dumps(manifest).encode("utf-8")
        for kind, root in roots.items():
            cli = PYTHON_CLI if kind == "py" else GJS_CLI
            result = run(cli, ["plugin", "update", "demo"], envs[kind])
            assert result.returncode == 0, result.stderr
            assert result.stdout == "demo: updated to 1.1.0\n"
            assert json.loads(
                (root / "data/widgetry/plugins/demo/manifest.json").read_text(
                    encoding="utf-8"))["version"] == "1.1.0"


def test_plugin_approve_failures(tmp_path):
    roots = {"py": tmp_path / "py", "js": tmp_path / "js"}
    envs = {kind: plugin_env(root) for kind, root in roots.items()}
    for kind, root in roots.items():
        cli = PYTHON_CLI if kind == "py" else GJS_CLI
        result = run(cli, ["plugin", "approve", "missing"], envs[kind])
        assert result.returncode == 1
        assert result.stderr == "widgetry: missing: not installed\n"

        folder = tmp_path / f"{kind}-demo"
        folder.mkdir()
        (folder / "manifest.json").write_text(json.dumps(demo_manifest()), encoding="utf-8")
        result = run(cli, ["plugin", "install", str(folder), "--yes"], envs[kind])
        assert result.returncode == 0, result.stderr
        result = run(cli, ["plugin", "approve", "demo"], envs[kind])
        assert result.returncode == 1
        assert result.stderr == "widgetry: demo does not use a command source\n"


def test_plugin_reinstall_does_not_inherit_approval(tmp_path):
    roots = {"py": tmp_path / "py", "js": tmp_path / "js"}
    envs = {kind: plugin_env(root) for kind, root in roots.items()}
    manifest = {
        "api": 2,
        "id": "command-demo",
        "name": "Command Demo",
        "description": "",
        "version": "1.0.0",
        "author": "",
        "homepage": "",
        "icon": "application-x-addon-symbolic",
        "refresh": 600,
        "permissions": {"hosts": [], "files": [], "commands": [["my-script", "--json"]]},
        "settings": [],
        "source": {"type": "command", "argv": ["my-script", "--json"], "format": "json"},
        "view": {"layout": "big", "value": "{data.value}"},
    }
    for kind, root in roots.items():
        cli = PYTHON_CLI if kind == "py" else GJS_CLI
        folder = tmp_path / f"{kind}-command-demo"
        folder.mkdir()
        (folder / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
        approvals = root / "state/widgetry/approvals.json"

        assert run(cli, ["plugin", "install", str(folder), "--yes"],
                   envs[kind]).returncode == 0
        assert run(cli, ["plugin", "approve", "command-demo"],
                   envs[kind]).returncode == 0
        assert approval_entries(approvals) == [
            ("plugin:command-demo", ("my-script", "--json"))]
        assert run(cli, ["plugin", "remove", "command-demo"],
                   envs[kind]).returncode == 0
        assert approval_entries(approvals) == []

        assert run(cli, ["plugin", "install", str(folder), "--yes"],
                   envs[kind]).returncode == 0
        # The reinstall is a fresh review; it must not resurrect the old grant.
        assert approval_entries(approvals) == []
        assert run(cli, ["plugin", "approve", "command-demo"],
                   envs[kind]).returncode == 0
        assert approval_entries(approvals) == [
            ("plugin:command-demo", ("my-script", "--json"))]


@pytest.mark.parametrize("plugin_id, message", [
    ("constructor", "constructor is not installed"),
    ("toString", "not a plugin id: 'toString'"),
    ("hasOwnProperty", "not a plugin id: 'hasOwnProperty'"),
    ("valueOf", "not a plugin id: 'valueOf'"),
    ("__proto__", "not a plugin id: '__proto__'"),
])
def test_plugin_remove_prototype_names(tmp_path, plugin_id, message):
    roots = {"py": tmp_path / "py", "js": tmp_path / "js"}
    envs = {kind: plugin_env(root) for kind, root in roots.items()}
    for kind in roots:
        cli = PYTHON_CLI if kind == "py" else GJS_CLI
        result = run(cli, ["plugin", "remove", plugin_id], envs[kind])
        assert result.returncode == 1
        assert result.stderr == f"widgetry: {message}\n"


def test_plugin_redirect_pinning(tmp_path):
    roots = {"py": tmp_path / "py", "js": tmp_path / "js"}
    envs = {kind: plugin_env(root) for kind, root in roots.items()}
    manifest = demo_manifest()
    with plugin_server(manifest) as server:
        port = server.server_address[1]
        base = f"http://127.0.0.1:{port}"
        for kind, root in roots.items():
            cli = PYTHON_CLI if kind == "py" else GJS_CLI
            result = run(cli, ["plugin", "available", "--index", f"{base}/same-index"],
                         envs[kind])
            assert result.returncode == 0, result.stderr
            assert result.stdout == "demo\tDemo\tA demo\n"
            result = run(cli, ["plugin", "available", "--index", f"{base}/cross-index"],
                         envs[kind])
            assert result.returncode == 1
            assert result.stderr == "widgetry: redirected to an undeclared host\n"

            result = run(cli, ["plugin", "install", f"{base}/same-manifest", "--yes"],
                         envs[kind])
            assert result.returncode == 0, result.stderr
            result = run(cli, ["plugin", "install", f"{base}/cross-manifest"], envs[kind])
            assert result.returncode == 1
            assert result.stderr == "widgetry: redirected to an undeclared host\n"

            result = run(cli, ["plugin", "install", "demo", "--yes",
                               "--index", f"{base}/cross-entry-index"], envs[kind])
            assert result.returncode == 1
            assert result.stderr == "widgetry: redirected to an undeclared host\n"


def test_layout_writers_wait_for_the_lock(tmp_path):
    roots = {"py": tmp_path / "py", "js": tmp_path / "js"}
    envs = {kind: make_env(root) for kind, root in roots.items()}
    bundle = tmp_path / "bundle.json"
    bundle.write_text(json.dumps({
        "format": "widgetry-layout",
        "version": 1,
        "appearance": {},
        "widgets": [],
    }), encoding="utf-8")
    conky = tmp_path / "demo.conkyrc"
    conky.write_text("conky.text = [[\nHi\n]];\n", encoding="utf-8")
    for kind, root in roots.items():
        config = root / "config" / "widgetry" / "config.json"
        write_config(config, [make_widget("clock", "clock1")])
        (root / "shared").mkdir()
        write_live_lock(config.with_name("config.json.lock"))

        cli = PYTHON_CLI if kind == "py" else GJS_CLI
        py_or_js = run(cli, ["--config", str(config), "import", str(bundle)], envs[kind])
        assert py_or_js.returncode == 75
        assert py_or_js.stderr == (
            "widgetry: configuration is busy; another Widgetry window is saving, try again\n")
        py_or_js = run(cli, ["--config", str(config), "sync", str(root / "shared")],
                       envs[kind])
        assert py_or_js.returncode == 75
        assert py_or_js.stderr == (
            "widgetry: configuration is busy; another Widgetry window is saving, try again\n")
        # Reads happen after the lock too, so dry-run and missing files still
        # see the busy configuration first.
        py_or_js = run(cli, ["--config", str(config), "import-conky", str(conky), "--dry-run"],
                       envs[kind])
        assert py_or_js.returncode == 75
        assert py_or_js.stderr == (
            "widgetry: configuration is busy; another Widgetry window is saving, try again\n")
        py_or_js = run(cli, ["--config", str(config), "import",
                             str(tmp_path / "missing.json")], envs[kind])
        assert py_or_js.returncode == 75
        assert py_or_js.stderr == (
            "widgetry: configuration is busy; another Widgetry window is saving, try again\n")
        config.with_name("config.json.lock").unlink()


def test_bom_manifest_and_index_are_rejected(tmp_path):
    roots = {"py": tmp_path / "py", "js": tmp_path / "js"}
    envs = {kind: plugin_env(root) for kind, root in roots.items()}
    manifest = demo_manifest()
    folder = tmp_path / "bom-plugin"
    folder.mkdir()
    (folder / "manifest.json").write_bytes(
        b"\xef\xbb\xbf" + json.dumps(manifest).encode("utf-8"))
    index = tmp_path / "index.json"
    index.write_bytes(b"\xef\xbb\xbf" + json.dumps({
        "format": "widgetry-plugin-index", "version": 1, "plugins": [],
    }).encode("utf-8"))

    for kind, root in roots.items():
        cli = PYTHON_CLI if kind == "py" else GJS_CLI
        result = run(cli, ["plugin", "install", str(folder), "--yes"], envs[kind])
        assert result.returncode == 1
        assert result.stderr == (
            "widgetry: the manifest is not valid JSON: Unexpected UTF-8 BOM "
            "(decode using utf-8-sig): line 1 column 1 (char 0)\n")
        assert not (root / "data/widgetry/plugins/demo").exists()

        result = run(cli, ["plugin", "available", "--index", str(index)], envs[kind])
        assert result.returncode == 1
        assert result.stderr == "widgetry: the plugin index is not valid JSON\n"


def test_plugin_remove_prototype_name(tmp_path):
    roots = {"py": tmp_path / "py", "js": tmp_path / "js"}
    envs = {kind: plugin_env(root) for kind, root in roots.items()}
    for kind in roots:
        cli = PYTHON_CLI if kind == "py" else GJS_CLI
        result = run(cli, ["plugin", "remove", "constructor"], envs[kind])
        assert result.returncode == 1
        assert result.stderr == "widgetry: constructor is not installed\n"


def test_layout_and_plugin_errno_messages(tmp_path):
    roots = {"py": tmp_path / "py", "js": tmp_path / "js"}
    envs = {kind: plugin_env(root) for kind, root in roots.items()}
    unreadable = tmp_path / "unreadable.json"
    unreadable.write_text(json.dumps(demo_manifest()), encoding="utf-8")
    unreadable.chmod(0)
    try:
        for kind in roots:
            cli = PYTHON_CLI if kind == "py" else GJS_CLI
            result = run(cli, ["--config", str(roots[kind] / "config/widgetry/config.json"),
                               "import", str(tmp_path / "missing.json")], envs[kind])
            assert result.returncode == 1
            assert result.stderr == (
                f"widgetry: [Errno 2] No such file or directory: "
                f"'{tmp_path / 'missing.json'}'\n")

            result = run(cli, ["--config", str(roots[kind] / "config/widgetry/config.json"),
                               "export", "/proc/x/y.json"], envs[kind])
            assert result.returncode == 1
            assert result.stderr == (
                "widgetry: [Errno 2] No such file or directory: '/proc/x'\n")

            result = run(cli, ["plugin", "install", str(unreadable), "--yes"], envs[kind])
            assert result.returncode == 1
            assert result.stderr == (
                f"widgetry: [Errno 13] Permission denied: '{unreadable}'\n")
    finally:
        unreadable.chmod(0o600)


def test_sync_preserves_a_concurrent_add(tmp_path):
    roots = {"py": tmp_path / "py", "js": tmp_path / "js"}
    envs = {kind: make_env(root) for kind, root in roots.items()}
    for kind, root in roots.items():
        cli = PYTHON_CLI if kind == "py" else GJS_CLI
        config = root / "config" / "widgetry" / "config.json"
        for iteration in range(10):
            write_config(config, [
                make_widget("clock", f"clock{index}", title=f"Clock {index}")
                for index in range(39)
            ])
            shared = root / f"shared-{iteration}"
            shared.mkdir()
            process = subprocess.Popen(
                [*cli, "--config", str(config), "sync", str(shared)],
                cwd=ROOT, env=envs[kind], text=True,
                stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            )
            target = shared / "widgetry-layout.json"
            deadline = time.monotonic() + 10
            while time.monotonic() < deadline and not target.exists():
                time.sleep(0.001)
            assert target.exists(), "sync never wrote the shared bundle"
            added = run(cli, ["--config", str(config), "add", "note",
                              "--title", "Concurrent"], envs[kind])
            assert added.returncode == 0, added.stderr
            _out, err = process.communicate(timeout=20)
            assert process.returncode == 0, err
            titles = [widget["title"] for widget in read_config(config)["widgets"]]
            assert "Concurrent" in titles, f"{kind} iteration {iteration} lost the add"


def test_import_directory_and_non_directory_errors(tmp_path):
    roots = {"py": tmp_path / "py", "js": tmp_path / "js"}
    envs = {kind: make_env(root) for kind, root in roots.items()}
    directory = tmp_path / "adir"
    directory.mkdir()
    regular = tmp_path / "afile"
    regular.write_text("x", encoding="utf-8")
    for kind in roots:
        cli = PYTHON_CLI if kind == "py" else GJS_CLI
        result = run(cli, ["--config", str(roots[kind] / "config/widgetry/config.json"),
                           "import", str(directory)], envs[kind])
        assert result.returncode == 1
        assert result.stderr == f"widgetry: [Errno 21] Is a directory: '{directory}'\n"
        result = run(cli, ["--config", str(roots[kind] / "config/widgetry/config.json"),
                           "import", str(regular / "child")], envs[kind])
        assert result.returncode == 1
        assert result.stderr == (
            f"widgetry: [Errno 20] Not a directory: '{regular / 'child'}'\n")


def test_sync_shared_and_base_permission_errors_keep_their_paths(tmp_path):
    roots = {"py": tmp_path / "py", "js": tmp_path / "js"}
    envs = {kind: make_env(root) for kind, root in roots.items()}
    for kind, root in roots.items():
        cli = PYTHON_CLI if kind == "py" else GJS_CLI
        config = root / "config" / "widgetry" / "config.json"
        write_config(config, [make_widget("clock", "clock1")])
        shared = root / "shared"
        shared.mkdir()
        shared.chmod(0o555)
        try:
            result = run(cli, ["--config", str(config), "sync", str(shared)], envs[kind])
            assert result.returncode == 1
            assert result.stderr.startswith(
                f"widgetry: [Errno 13] Permission denied: '{shared}/"), result.stderr
            assert "configuration folder is read-only" not in result.stderr
        finally:
            shared.chmod(0o700)

        # The sync base lives in the state directory; a read-only state
        # folder must not be reported as a config-folder problem either.
        state_dir = root / "state" / "widgetry"
        state_dir.mkdir(parents=True, exist_ok=True)
        state_dir.chmod(0o555)
        try:
            result = run(cli, ["--config", str(config), "sync", str(shared)], envs[kind])
            assert result.returncode == 1
            assert result.stderr.startswith(
                f"widgetry: [Errno 13] Permission denied: '{state_dir}/"), result.stderr
            assert "configuration folder is read-only" not in result.stderr
        finally:
            state_dir.chmod(0o700)
