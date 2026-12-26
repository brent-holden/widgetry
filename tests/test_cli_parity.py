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

import json
import os
import re
import shutil
import subprocess
import sys
import threading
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


def run(cli: list[str], args: list[str], env: dict[str, str]):
    return subprocess.run(
        [*cli, *args], cwd=ROOT, env=env, text=True,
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