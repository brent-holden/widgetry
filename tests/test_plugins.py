"""Community widget plugins: manifests, templates, the review, the CLI, and
agreement between widgetry/plugins.py and lib/plugins.js."""

from __future__ import annotations

import copy
import hashlib
import http.server
import json
import shutil
import socket
import subprocess
import threading
from pathlib import Path

import pytest

from widgetry import approvals, cli, plugins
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


def command_plugin() -> dict:
    return {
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


def command_broken(change) -> dict:
    raw = command_plugin()
    change(raw)
    return raw


COMMAND_CASES = [
    command_plugin(),
    command_broken(lambda m: m["permissions"].update(commands=[])),
    command_broken(lambda m: m["permissions"].update(commands=[["other"]])),
    command_broken(lambda m: m["permissions"].update(
        commands=[["my-script", "--json"]] * 5)),
    command_broken(lambda m: m["permissions"].update(commands=[[]])),
    command_broken(lambda m: m["permissions"].update(commands=[["x", "a­b"]])),
    command_broken(lambda m: m["permissions"].update(commands=[["x", "a؜b"]])),
    command_broken(lambda m: m["permissions"].update(commands=[["x", "a᠎b"]])),
    command_broken(lambda m: m["permissions"].update(commands=[["x", "a​b"]])),
    command_broken(lambda m: m["permissions"].update(commands=[["x", "a‮b"]])),
    command_broken(lambda m: m["permissions"].update(commands=[["x", "a﻿b"]])),
    command_broken(lambda m: m["permissions"].update(commands=[["x", "a\ud800b"]])),
    command_broken(lambda m: (m["permissions"].update(commands=[["😀" * 512]]),
                                  m["source"].update(argv=["😀" * 512]))),
    command_broken(lambda m: (m["permissions"].update(commands=[["😀" * 513]]),
                                  m["source"].update(argv=["😀" * 513]))),
    command_broken(lambda m: m["permissions"].update(commands=None)),
    command_broken(lambda m: m["source"].update(format=None)),
    command_broken(lambda m: m["source"].update(format="xml")),
    command_broken(lambda m: m["source"].update(argv=["my-script", "--json", "extra"])),
    command_broken(lambda m: m.update(api=1)),
    # API 2 also permits an empty command list for non-command sources.
    command_broken(lambda m: m.update(
        permissions={"hosts": ["example.com"], "files": [], "commands": []},
        source={"type": "http-json", "url": "https://example.com/data"})),
]


BAD = [
    broken("hacker-news", lambda m: m.update(api=3)),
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


def test_api1_rejects_commands_and_api2_accepts_a_declared_command():
    api1 = broken("status-file", lambda m: m["permissions"].update(commands=[]))
    with pytest.raises(plugins.PluginError):
        plugins.validate_manifest(api1)
    api1_source = broken("status-file", lambda m: m.update(
        source={"type": "command", "argv": ["ls"]}))
    with pytest.raises(plugins.PluginError):
        plugins.validate_manifest(api1_source)

    manifest = plugins.validate_manifest(command_plugin())
    assert manifest["permissions"]["commands"] == [["my-script", "--json"]]
    assert manifest["source"] == {
        "type": "command", "argv": ["my-script", "--json"], "format": "json"}
    review = plugins.review_lines(manifest)
    assert 'Runs: ["my-script","--json"]' in review
    assert "Runs on this computer with your user permissions." in review
    assert "It can read your files and secrets and use the network." in review
    # No declarative assurances that would contradict an unsandboxed command.
    assert not any(line.startswith(("May contact", "May read")) or "cannot" in line for line in review)
    # Argument boundaries stay visible and the review stays on one line.
    assert plugins.format_argv(["tool", "--opt value"]) == '["tool","--opt value"]'
    assert plugins.format_argv(["a\u2028b"]) == '["a\\u2028b"]'
    assert plugins.permissions_changed(None, manifest)
    assert not plugins.permissions_changed(manifest, manifest)

    default_format = command_plugin()
    del default_format["source"]["format"]
    assert plugins.validate_manifest(default_format)["source"]["format"] == "json"
    empty = command_plugin()
    empty["permissions"] = {"hosts": ["example.com"], "files": [], "commands": []}
    empty["source"] = {"type": "http-json", "url": "https://example.com/data"}
    assert plugins.validate_manifest(empty)["permissions"]["commands"] == []


@pytest.mark.parametrize("commands", [[], [["ls"]], "ls"])
def test_api1_rejects_every_commands_permission_shape(commands):
    raw = broken("status-file", lambda m: m["permissions"].update(commands=commands))
    with pytest.raises(plugins.PluginError, match="permissions may only list hosts and files"):
        plugins.validate_manifest(raw)


def test_api1_rejects_a_command_source():
    raw = broken("status-file", lambda m: m.update(
        source={"type": "command", "argv": ["ls"], "format": "json"}))
    with pytest.raises(plugins.PluginError, match="source.type must be http-json or file"):
        plugins.validate_manifest(raw)


def test_api2_command_shape_edges():
    # Valid: text format, the 16-argument and 512-code-point boundaries.
    text = command_plugin()
    text["source"]["format"] = "text"
    assert plugins.validate_manifest(text)["source"]["format"] == "text"
    sixteen = [f"arg{i}" for i in range(16)]
    boundary = command_plugin()
    boundary["permissions"]["commands"] = [sixteen, ["x" * 512]]
    boundary["source"]["argv"] = sixteen
    assert plugins.validate_manifest(boundary)["source"]["argv"] == sixteen
    boundary["source"]["argv"] = ["x" * 512]
    assert plugins.validate_manifest(boundary)["source"]["argv"] == ["x" * 512]

    cases = [
        (lambda m: m["permissions"].update(commands=[["a"], ["b"], ["c"], ["d"], ["e"]]),
         "permissions.commands must be up to 4 argument lists"),
        (lambda m: m["permissions"].update(commands=[[]]),
         "each command must be 1-16 arguments"),
        (lambda m: m["permissions"].update(commands=[["x"] * 17]),
         "each command must be 1-16 arguments"),
        (lambda m: m["permissions"].update(commands=[["x", ""]]),
         "command arguments must be 1-512 printable characters"),
        (lambda m: m["permissions"].update(commands=[["x", "a" * 513]]),
         "command arguments must be 1-512 printable characters"),
        (lambda m: m["permissions"].update(commands="my-script"),
         "permissions.commands must be up to 4 argument lists"),
        (lambda m: m["source"].update(argv=["my-script", "--json", "extra"]),
         "source.argv must be one of permissions.commands"),
        (lambda m: m["source"].update(type="carrier-pigeon"),
         "source.type must be http-json, file or command"),
        (lambda m: m["source"].update(type="http-json", url="https://example.com/data"),
         "permissions.hosts does not list"),
    ]
    for change, message in cases:
        with pytest.raises(plugins.PluginError, match=message):
            plugins.validate_manifest(command_broken(change))


def test_api2_command_permissions_are_part_of_review_changes():
    old = plugins.validate_manifest(command_plugin())
    changed = command_plugin()
    changed["permissions"]["commands"] = [["my-script", "--json"], ["other"]]
    new = plugins.validate_manifest(changed)
    assert plugins.permissions_changed(old, new)
    changed_source = command_plugin()
    changed_source["permissions"]["commands"] = [["my-script", "--json"], ["other"]]
    changed_source["source"]["argv"] = ["other"]
    assert plugins.permissions_changed(old, plugins.validate_manifest(changed_source))


def test_cli_plugin_approve_uses_the_reviewed_command(capsys):
    payload = json.dumps(command_plugin()).encode()
    plugins.install(payload, "test")
    argv = ["my-script", "--json"]
    assert not approvals.is_approved(approvals.plugin_id("command-demo"), argv)
    assert cli.main(["plugin", "approve", "command-demo"]) == 0
    out = capsys.readouterr().out
    assert 'Approved command-demo: ["my-script","--json"]' in out
    assert "your user permissions" in out and "use the network" in out
    assert approvals.is_approved(approvals.plugin_id("command-demo"), argv)
    # A widget-id approval is a different namespace.
    assert not approvals.is_approved("command-demo", argv)
    plugins.remove("command-demo")
    assert not approvals.is_approved(approvals.plugin_id("command-demo"), argv)


def test_cli_local_api2_install_approve_update_remove(tmp_path, capsys):
    """End-to-end CLI flow with a local API-2 plugin folder.

    An update that leaves the approved argv unchanged keeps the grant; remove
    revokes it, so reinstalling starts unapproved.
    """

    folder = tmp_path / "command-demo"
    folder.mkdir()
    manifest = command_plugin()
    (folder / "manifest.json").write_text(json.dumps(manifest))
    argv = manifest["source"]["argv"]
    plugin_id = approvals.plugin_id("command-demo")

    assert cli.main(["plugin", "install", str(folder), "--yes"]) == 0
    out = capsys.readouterr().out
    assert 'Runs: ["my-script","--json"]' in out
    assert not approvals.is_approved(plugin_id, argv)

    assert cli.main(["plugin", "approve", "command-demo"]) == 0
    out = capsys.readouterr().out
    assert 'Approved command-demo: ["my-script","--json"]' in out
    assert "your user permissions" in out and "use the network" in out
    assert approvals.is_approved(plugin_id, argv)

    # A metadata-only update keeps the exact-argv grant.
    updated = command_plugin()
    updated.update(name="Command Demo 2", version="1.1.0")
    (folder / "manifest.json").write_text(json.dumps(updated))
    assert cli.main(["plugin", "update", "command-demo"]) == 0
    assert "updated to 1.1.0" in capsys.readouterr().out
    assert approvals.is_approved(plugin_id, argv)

    assert cli.main(["plugin", "remove", "command-demo"]) == 0
    capsys.readouterr()
    assert not approvals.is_approved(plugin_id, argv)
    assert cli.main(["plugin", "install", str(folder), "--yes"]) == 0
    capsys.readouterr()
    assert not approvals.is_approved(plugin_id, argv)


def test_parse_index_skips_invalid_entries_and_normalizes_like_js():
    body = json.dumps({
        "format": "widgetry-plugin-index",
        "version": 1,
        "plugins": [
            {"id": "ok", "name": "n" * 80, "description": "d" * 250,
             "manifest": "https://example.com/manifest.json", "sha256": 1.0},
            {"id": "Bad", "manifest": "https://example.com/bad.json"},
            {"id": "also-ok", "manifest": "ftp://example.com/manifest.json"},
            "not an object",
        ],
    }).encode()
    assert plugins.parse_index(body) == [{
        "id": "ok",
        "name": "n" * 60,
        "description": "d" * 200,
        "manifest": "https://example.com/manifest.json",
        "sha256": "1",
    }]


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


class _PluginHandler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        from urllib.parse import parse_qs, urlsplit

        parsed = urlsplit(self.path)
        self.server.hits.append(parsed.path)
        if parsed.path == "/index.json":
            body = json.dumps({"format": "widgetry-plugin-index", "version": 1, "plugins": [
                {"id": "demo", "name": "Demo",
                 "manifest": f"http://127.0.0.1:{self.server.server_address[1]}/manifest.json",
                 "sha256": ""}]}).encode()
            self._reply(200, body)
        elif parsed.path == "/cross-entry-index":
            # The index itself is same-host, but its entry points at a manifest
            # URL that redirects off the declared host.
            body = json.dumps({"format": "widgetry-plugin-index", "version": 1, "plugins": [
                {"id": "demo", "name": "Demo",
                 "manifest": f"http://127.0.0.1:{self.server.server_address[1]}/cross-manifest",
                 "sha256": ""}]}).encode()
            self._reply(200, body)
        elif parsed.path == "/manifest.json":
            self._reply(200, b'{"api": 1}')
        elif parsed.path == "/ok":
            self._reply(200, b'{"hits": []}')
        elif parsed.path == "/redirect":
            self._reply(302, location=parse_qs(parsed.query).get("to", ["/ok"])[0])
        elif parsed.path == "/same-index":
            self._reply(302, location="/index.json")
        elif parsed.path == "/cross-index":
            self._reply(302, location=f"http://localhost:{self.server.server_address[1]}/index.json")
        elif parsed.path == "/same-manifest":
            self._reply(302, location="/manifest.json")
        elif parsed.path == "/cross-manifest":
            self._reply(302, location=f"http://localhost:{self.server.server_address[1]}/manifest.json")
        elif parsed.path == "/userinfo-manifest":
            # Multi-"@" authority: the check and urllib must not disagree
            # about which host this names.
            self._reply(302, location=(
                f"http://127.0.0.1:{self.server.server_address[1]}"
                f"@localhost:{self.server.server_address[1]}/manifest.json"))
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

    def log_message(self, *args):
        pass


def _plugin_server():
    server = http.server.HTTPServer(("127.0.0.1", 0), _PluginHandler)
    server.hits = []
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server


def _loopback_works(port):
    try:
        with socket.create_connection(("127.0.0.1", port), timeout=2):
            return True
    except OSError:
        return False


def test_fetch_and_index_redirects_are_pinned(monkeypatch):
    monkeypatch.delenv("WIDGETRY_WEATHER_OFFLINE", raising=False)
    monkeypatch.delenv("WIDGETRY_NO_HOST_ACCESS", raising=False)
    server = _plugin_server()
    try:
        port = server.server_address[1]
        if not _loopback_works(port):
            pytest.skip("no loopback network here")
        base = f"http://127.0.0.1:{port}"
        assert [entry["id"] for entry in plugins.read_index(f"{base}/same-index")] == ["demo"]
        before = server.hits.count("/index.json")
        with pytest.raises(plugins.PluginError, match="redirected to an undeclared host"):
            plugins.read_index(f"{base}/cross-index")
        assert server.hits.count("/index.json") == before

        payload, origin = plugins.fetch(f"{base}/same-manifest")
        assert payload == b'{"api": 1}' and origin == f"{base}/same-manifest"
        before = server.hits.count("/manifest.json")
        with pytest.raises(plugins.PluginError, match="redirected to an undeclared host"):
            plugins.fetch(f"{base}/cross-manifest")
        assert server.hits.count("/manifest.json") == before

        # Installing by id pins the manifest to the index entry's host.
        payload, origin = plugins.fetch("demo", index_url=f"{base}/index.json")
        assert payload == b'{"api": 1}' and origin == "index:demo"

        # An index entry whose manifest URL redirects off its own host is
        # refused too; the target is never requested.
        before = server.hits.count("/manifest.json")
        with pytest.raises(plugins.PluginError, match="redirected to an undeclared host"):
            plugins.fetch("demo", index_url=f"{base}/cross-entry-index")
        assert server.hits.count("/manifest.json") == before

        with pytest.raises(plugins.PluginError, match="redirected to an undeclared host"):
            plugins.fetch(f"{base}/userinfo-manifest")
        assert server.hits.count("/manifest.json") == before
    finally:
        server.shutdown()
        server.server_close()


def test_cli_install_reports_a_blocked_redirect_cleanly(capsys, monkeypatch):
    for name in ("WIDGETRY_WEATHER_OFFLINE", "WIDGETRY_NO_HOST_ACCESS"):
        monkeypatch.delenv(name, raising=False)
    server = _plugin_server()
    try:
        port = server.server_address[1]
        if not _loopback_works(port):
            pytest.skip("no loopback network here")
        assert cli.main(["plugin", "install", f"http://127.0.0.1:{port}/cross-manifest"]) == 1
        captured = capsys.readouterr()
        assert captured.out == ""
        assert captured.err.strip() == "widgetry: redirected to an undeclared host"
        assert "Traceback" not in captured.err
    finally:
        server.shutdown()
        server.server_close()


def test_plugin_runtime_follows_only_declared_hosts(monkeypatch):
    for name in ("WIDGETRY_WEATHER_OFFLINE", "WIDGETRY_NO_HOST_ACCESS"):
        monkeypatch.delenv(name, raising=False)
    server = _plugin_server()
    try:
        port = server.server_address[1]
        if not _loopback_works(port):
            pytest.skip("no loopback network here")
        host = f"127.0.0.1:{port}"
        manifest = example("hacker-news")
        manifest.update(id="loopback", name="Loopback")
        manifest["permissions"] = {"hosts": [host]}
        manifest["source"] = {"type": "http-json", "url": f"http://{host}/redirect?to=/ok"}
        plugins.install(json.dumps(manifest).encode(), "test")
        fetcher = Online(None)
        widget = Widget.create("plugin", options={"plugin": "loopback", "settings": {}})
        assert _fetch_now(fetcher, widget)["json"] == {"hits": []}

        # A redirect to another name for the same machine is still a
        # different host, so it is refused and never requested.
        manifest["source"]["url"] = (
            f"http://{host}/redirect?to=http://localhost:{port}/ok")
        plugins.install(json.dumps(manifest).encode(), "test")
        before = server.hits.count("/ok")
        data = _fetch_now(fetcher, widget)
        assert data["error"] == "blocked"
        assert server.hits.count("/ok") == before
        from widgetry import livecards

        model = livecards.model("plugin", widget.options, {}, None, None, data, None)
        assert model["value"] == "Redirect blocked"
        plugins.remove("loopback")
    finally:
        server.shutdown()
        server.server_close()


def test_direct_manifest_fetch_uses_idna_2008(monkeypatch):
    for name in ("WIDGETRY_WEATHER_OFFLINE", "WIDGETRY_NO_HOST_ACCESS"):
        monkeypatch.delenv(name, raising=False)
    server = _plugin_server()
    try:
        port = server.server_address[1]
        if not _loopback_works(port):
            pytest.skip("no loopback network here")
        real_getaddrinfo = socket.getaddrinfo

        def fake_getaddrinfo(host, port_, *args, **kwargs):
            return real_getaddrinfo("127.0.0.1" if host == "xn--bcher-kva.example" else host,
                                   port_, *args, **kwargs)

        monkeypatch.setattr(socket, "getaddrinfo", fake_getaddrinfo)
        payload, _origin = plugins.fetch(f"http://bücher.example:{port}/manifest.json")
        assert payload == b'{"api": 1}'
    finally:
        server.shutdown()
        server.server_close()


def test_editor_side_fetches_only_reviewed_plugins(tmp_path, monkeypatch):
    for name in ("WIDGETRY_WEATHER_OFFLINE", "WIDGETRY_NO_HOST_ACCESS"):
        monkeypatch.delenv(name, raising=False)
    calls = []
    allowed = []

    def fetch(url, headers=None, allowed_hosts=None):
        calls.append(url)
        allowed.append(allowed_hosts)
        return 200, json.dumps({"hits": [{"title": "A", "points": 3, "num_comments": 1, "author": "x",
                                          "objectID": "9"}]}).encode()

    online = Online(None, fetch=fetch)
    widget = Widget.create("plugin", options={"plugin": "hacker-news", "settings": {"count": 2}})
    payload = (PROJECT / "plugins" / "hacker-news" / "manifest.json").read_bytes()
    plugins.install(payload, "test")
    from widgetry import livecards

    data = _fetch_now(online, widget)
    assert calls == ["https://hn.algolia.com/api/v1/search?tags=front_page&hitsPerPage=10"]
    assert allowed == [["hn.algolia.com"]]  # the fetch is pinned to the reviewed hosts
    model = livecards.model("plugin", widget.options, {}, None, None, data, None)
    assert model["rows"][0]["label"] == "A" and model["rows"][0]["link"].endswith("id=9")
    plugins.remove("hacker-news")
    assert _fetch_now(online, widget) == {"error": "no-plugin", "updated_at": pytest.approx(_now(), abs=60)}


def test_plugin_redirect_refusal_is_a_clean_failure(tmp_path, monkeypatch):
    for name in ("WIDGETRY_WEATHER_OFFLINE", "WIDGETRY_NO_HOST_ACCESS"):
        monkeypatch.delenv(name, raising=False)
    from widgetry import online as online_module

    def fetch(url, headers=None, allowed_hosts=None):
        raise online_module.RedirectBlocked(url)

    online = Online(None, fetch=fetch)
    widget = Widget.create("plugin", options={"plugin": "hacker-news", "settings": {}})
    payload = (PROJECT / "plugins" / "hacker-news" / "manifest.json").read_bytes()
    plugins.install(payload, "test")
    from widgetry import livecards

    data = _fetch_now(online, widget)
    assert data["error"] == "blocked"
    model = livecards.model("plugin", widget.options, {}, None, None, data, None)
    assert model["value"] == "Redirect blocked"
    plugins.remove("hacker-news")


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
    manifests = good + COMMAND_CASES + [raw for raw in BAD if isinstance(raw, dict)]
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

    def index_with(**fields):
        entry = {"id": "demo", "manifest": "https://example.com/manifest.json", **fields}
        return json.dumps({"format": "widgetry-plugin-index", "version": 1, "plugins": [entry]})

    indexes = [
        (PROJECT / "plugins" / "index.json").read_text(),
        index_with(name="😀" * 100, description="d" * 300),
        index_with(name={"k": 1}),
        index_with(name=["a", "b"]),
        index_with(name=1.0),
        index_with(name=1.5),
        index_with(name=1e-7),
        index_with(name=1e20),
        index_with(name=1e100),
        index_with(name={"nested": ["a\u00adb", "x\u200by", "line\u2028sep",
                                           "quote's", 'say "hi"', "😀", "\ue000"]}),
        index_with(name=["a\u00adb", "\u2028"]),
        index_with(name="n" * 80, description="d" * 250),
        index_with(name=None),
        index_with(name=True),
        index_with(name=False),
        index_with(name={"nested": [1.0, 1e-7, 1e20]}),
        index_with(sha256=12345),
        json.dumps({"format": "widgetry-plugin-index", "version": 1, "plugins": []}),
        json.dumps({"format": "widgetry-plugin-index", "version": 1, "plugins": {}}),
        json.dumps({"format": "widgetry-plugin-index", "version": 1, "plugins": [
            {"id": "Bad", "manifest": "https://example.com/bad.json"},
            {"id": "ok", "manifest": "ftp://example.com/manifest.json"},
            "not an object",
        ]}),
        json.dumps({"format": "widgetry-plugin-index", "version": True, "plugins": []}),
        json.dumps({"format": "widgetry-plugin-index", "version": 2, "plugins": []}),
        json.dumps([]),
        json.dumps({"format": "widgetry-plugin-index", "version": 1, "plugins": None}),
        "{not json",
    ]
    payload = json.dumps({"manifests": manifests, "templates": templates, "models": models,
                          "urls": urls, "indexes": indexes})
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
    for text, theirs in zip(indexes, js["indexes"]):
        ours = attempt(lambda text=text: plugins.parse_index(text.encode()))
        assert ours == theirs, text
