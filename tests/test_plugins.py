"""Community widget plugins: manifests, templates, the review, the CLI, and
agreement between widgetry/plugins.py and lib/plugins.js."""

from __future__ import annotations

import copy
import hashlib
import json
import shutil
import subprocess
from pathlib import Path

import pytest

from widgetry import cli, plugins
from widgetry.model import Widget
from widgetry.online import Online

PROJECT = Path(__file__).resolve().parents[1]
EXAMPLES = sorted(path.parent.name for path in (PROJECT / "plugins").glob("*/manifest.json"))


def example(name: str) -> dict:
    return json.loads((PROJECT / "plugins" / name / "manifest.json").read_text())


def broken(name: str, change) -> dict:
    raw = copy.deepcopy(example(name))
    change(raw)
    return raw


BAD = [
    broken("hacker-news", lambda m: m.update(api=2)),
    broken("hacker-news", lambda m: m.update(id="Bad ID")),
    broken("hacker-news", lambda m: m["permissions"].update(hosts=[])),
    broken("hacker-news", lambda m: m["source"].update(url="https://evil.example/x")),
    broken("hacker-news", lambda m: m["source"].update(url="https://{settings.count}.algolia.com/")),
    broken("hacker-news", lambda m: m["source"].update(url="https://hn.algolia.com/?q={settings.nope}")),
    broken("hacker-news", lambda m: m["view"]["row"].update(label="{item.title|shout}")),
    broken("hacker-news", lambda m: m["view"]["row"].update(label="{secrets.token}")),
    broken("hacker-news", lambda m: m["view"]["row"].update(label="{item.title")),
    broken("hacker-news", lambda m: m["view"].update(layout="grid")),
    broken("hacker-news", lambda m: m["settings"][0].update(default=50)),
    broken("hacker-news", lambda m: m.update(permissions={"hosts": ["hn.algolia.com"], "commands": ["ls"]})),
    broken("status-file", lambda m: m["source"].update(path="/etc/shadow")),
    broken("status-file", lambda m: m["permissions"].update(files=["~/../etc/passwd"])),
    broken("crypto-price", lambda m: m["settings"][1].update(pattern="[")),
    broken("crypto-price", lambda m: m["settings"][0].update(default="DOGE")),
    "not an object",
]

CONTEXT = {"data": {"n": 1234.5, "neg": -2.5, "s": "Hi", "b": True, "list": [10, {"x": "deep"}], "none": None,
                    "f": 0.25, "big": 1e20, "text": "12.75", "obj": {"a": 1}},
           "settings": {"unit": "km"}, "item": {"title": "T"}, "index": 3}
TEMPLATES = [
    "{data.n}", "{data.n|round}", "{data.n|round1}", "{data.n|thousands}", "{data.f|percent}",
    "{data.neg|round}", "{data.s|upper}{data.s|lower}", "{data.b}", "{data.list.0}", "{data.list.1.x}",
    "{data.list.5}", "{data.none}|{data.missing.deeper}", "{{literal}} {data.s}", "{data.big}",
    "{data.text|round1} {settings.unit}", "{data.obj}", "{data.s|round}", "{item.title} #{index}",
    "x" * 300, "{data.n",
]


@pytest.fixture(autouse=True)
def private_dirs(tmp_path, monkeypatch):
    monkeypatch.setenv("XDG_DATA_HOME", str(tmp_path / "data"))
    monkeypatch.setenv("XDG_STATE_HOME", str(tmp_path / "state"))


def test_examples_are_valid_and_the_index_matches_them():
    index = plugins.parse_index((PROJECT / "plugins" / "index.json").read_bytes())
    assert [entry["id"] for entry in index] == EXAMPLES
    for entry in index:
        payload = (PROJECT / "plugins" / entry["id"] / "manifest.json").read_bytes()
        manifest = plugins.parse_manifest(payload)
        assert entry["sha256"] == hashlib.sha256(payload).hexdigest()
        assert (entry["name"], entry["description"]) == (manifest["name"], manifest["description"])
        assert entry["manifest"].endswith(f"/plugins/{entry['id']}/manifest.json")


@pytest.mark.parametrize("raw", BAD)
def test_unsafe_or_broken_manifests_are_refused(raw):
    with pytest.raises(plugins.PluginError):
        plugins.validate_manifest(raw)


def test_templates_and_filters():
    render = plugins.render
    assert render("{data.n|round} / {data.n|thousands} / {data.f|percent}", CONTEXT) == "1235 / 1,235 / 25%"
    assert render("{data.neg|round}", CONTEXT) == "-2"
    assert render("{data.list.1.x} {data.none}{data.obj}", CONTEXT) == "deep "
    assert render("{{x}}", CONTEXT) == "{x}"
    assert len(render("x" * 300, CONTEXT)) == 200


def test_settings_fall_back_to_defaults_and_urls_stay_on_the_declared_host():
    manifest = plugins.validate_manifest(example("crypto-price"))
    settings = plugins.effective_settings(manifest, {"coin": "DOGE", "currency": "eur", "extra": 1})
    assert settings == {"coin": "BTC", "currency": "USD"}
    assert plugins.source_url(manifest, {"coin": "ETH", "currency": "EUR"}) == \
        "https://api.coinbase.com/v2/prices/ETH-EUR/spot"
    sneaky = plugins.source_url(manifest, {"coin": "../../x?y=1#", "currency": "USD"})
    assert plugins.url_host(sneaky) == "api.coinbase.com" and "/../" not in sneaky


def test_install_review_binding_and_remove(tmp_path):
    payload = (PROJECT / "plugins" / "hacker-news" / "manifest.json").read_bytes()
    assert plugins.load("hacker-news") == (None, "no-plugin")
    plugins.install(payload, "index:hacker-news")
    manifest, error = plugins.load("hacker-news")
    assert error is None and manifest["name"] == "Hacker News"
    path = plugins.manifest_path("hacker-news")
    path.write_bytes(payload.replace(b"hn.algolia.com", b"hn.algolia.com", 1) + b"\n")
    assert plugins.load("hacker-news") == (None, "not-approved")
    plugins.remove("hacker-news")
    assert plugins.load("hacker-news") == (None, "no-plugin") and not path.parent.exists()
    with pytest.raises(plugins.PluginError):
        plugins.remove("hacker-news")


def test_cli_install_list_update_remove(capsys, monkeypatch):
    folder = PROJECT / "plugins" / "status-file"
    monkeypatch.setattr("sys.stdin.isatty", lambda: False)
    assert cli.main(["plugin", "install", str(folder)]) == 1  # needs --yes without a terminal
    assert cli.main(["plugin", "install", str(folder), "--yes"]) == 0
    out = capsys.readouterr().out
    assert "May read: ~/.cache/widgetry-status.txt" in out and "cannot run commands" in out
    assert cli.main(["plugin", "list"]) == 0
    assert "status-file\t1.0.0\tStatus File" in capsys.readouterr().out
    assert cli.main(["plugin", "update"]) == 0
    assert "up to date" in capsys.readouterr().out
    assert cli.main(["plugin", "available", "--index", str(PROJECT / "plugins" / "index.json")]) == 0
    assert "hacker-news" in capsys.readouterr().out
    assert cli.main(["plugin", "remove", "status-file"]) == 0
    assert cli.main(["plugin", "remove", "status-file"]) == 1


def test_editor_side_fetches_only_reviewed_plugins(tmp_path, monkeypatch):
    for name in ("WIDGETRY_WEATHER_OFFLINE", "WIDGETRY_NO_HOST_ACCESS"):
        monkeypatch.delenv(name, raising=False)
    calls = []

    def fetch(url, headers=None):
        calls.append(url)
        return 200, json.dumps({"hits": [{"title": "A", "points": 3, "num_comments": 1, "author": "x",
                                          "objectID": "9"}]}).encode()

    online = Online(None, fetch=fetch)
    widget = Widget.create("plugin", options={"plugin": "hacker-news", "settings": {"count": 2}})
    payload = (PROJECT / "plugins" / "hacker-news" / "manifest.json").read_bytes()
    plugins.install(payload, "test")
    from widgetry import livecards

    data = _fetch_now(online, widget)
    assert calls == ["https://hn.algolia.com/api/v1/search?tags=front_page&hitsPerPage=10"]
    model = livecards.model("plugin", widget.options, {}, None, None, data, None)
    assert model["rows"][0]["label"] == "A" and model["rows"][0]["link"].endswith("id=9")
    plugins.remove("hacker-news")
    assert _fetch_now(online, widget) == {"error": "no-plugin", "updated_at": pytest.approx(_now(), abs=60)}


def _now():
    import time

    return time.time()


def _fetch_now(online, widget):
    """Runs the plugin fetcher synchronously (bypassing the background throttle)."""
    captured = {}

    def grab(key, widget_, function, minimum=60.0):
        captured["value"] = function()
        return captured["value"]

    online._get = grab  # noqa: SLF001
    return online._plugin(widget, widget.options)  # noqa: SLF001


def test_python_and_javascript_agree():
    gjs = shutil.which("gjs")
    if gjs is None:
        pytest.skip("gjs is not installed")
    good = [example(name) for name in EXAMPLES]
    manifests = good + [raw for raw in BAD if isinstance(raw, dict)]
    templates = [[template, CONTEXT] for template in TEMPLATES]
    hits = {"hits": [{"title": f"S{i}", "points": i, "num_comments": 0, "author": "a", "objectID": str(i)}
                     for i in range(12)]}
    models = [[example("hacker-news"), hits, {"count": 4}], [example("hacker-news"), hits, {"count": "x"}],
              [example("hacker-news"), {"hits": "nope"}, {}], [example("crypto-price"),
              {"data": {"amount": "1234567.891", "base": "BTC", "currency": "USD"}}, {"coin": "SOL"}],
              [example("status-file"), plugins.text_data("one\n\ntwo\r\nthree"), {"count": 2}],
              [example("crypto-price"), None, {}]]
    urls = [[example("crypto-price"), {"coin": "ETH", "currency": "GBP"}],
            [example("crypto-price"), {"coin": "ETH", "currency": "g b"}],
            [example("hacker-news"), {}]]
    payload = json.dumps({"manifests": manifests, "templates": templates, "models": models, "urls": urls})
    result = subprocess.run([gjs, "-m", str(PROJECT / "tests" / "plugins_dump.js"), payload], cwd=PROJECT,
                            capture_output=True, text=True, timeout=60, check=False)
    assert result.returncode == 0, result.stderr
    js = json.loads(result.stdout)

    def attempt(fn):
        try:
            return {"ok": fn()}
        except plugins.PluginError as exc:
            return {"error": str(exc)}

    for raw, theirs in zip(manifests, js["manifests"]):
        ours = attempt(lambda raw=raw: plugins.validate_manifest(raw))
        assert ours.keys() == theirs.keys(), (raw.get("id"), ours, theirs)
        assert ours == theirs
    for (template, context), theirs in zip(templates, js["templates"]):
        assert attempt(lambda: plugins.render(template, context)) == theirs, template
    for (raw, data, settings), theirs in zip(models, js["models"]):
        assert plugins.plugin_model(plugins.validate_manifest(raw), data, settings) == theirs
    for (raw, settings), theirs in zip(urls, js["urls"]):
        manifest = plugins.validate_manifest(raw)
        assert attempt(lambda: plugins.source_url(manifest, plugins.effective_settings(manifest, settings))) == theirs
