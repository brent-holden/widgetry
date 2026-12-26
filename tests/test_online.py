"""Fetchers for the account and local widgets (widgetry/online.py).

Requests go to an injected fake, so nothing leaves the machine. Secrets are
written to a temporary XDG_STATE_HOME.
"""

from __future__ import annotations

import http.server
import json
import os
import shutil
import socket
import subprocess
import sys
import threading
import time
import types
from pathlib import Path

import pytest

from widgetry import approvals, credentials, online, plugins, sources
from widgetry.providers import MAX_OUTPUT, run_command

PROJECT = Path(__file__).resolve().parents[1]


class NowBackground:
    """Background without threads: runs the function at once."""

    def __init__(self):
        self.keys = []

    def get(self, key, interval, function):
        self.keys.append(key)
        return function()


class FakeHttp:
    def __init__(self, replies):
        self.replies = replies  # {(method, url): [(status, body), ...]}
        self.calls = []

    def __call__(self, url, *, method="GET", headers=None, body=None, timeout=None):
        self.calls.append({"url": url, "method": method, "headers": headers or {}, "body": body})
        queue = self.replies.get((method, url))
        if not queue:
            return None, b""
        return queue.pop(0) if len(queue) > 1 else queue[0]


def widget(kind, **options):
    from widgetry.model import default_options

    return types.SimpleNamespace(id=f"{kind}-1", type=kind, refresh=60.0,
                                 options={**default_options(kind), **options})


@pytest.fixture(autouse=True)
def private_state(tmp_path, monkeypatch):
    monkeypatch.setenv("XDG_STATE_HOME", str(tmp_path / "state"))
    monkeypatch.setenv("HOME", str(tmp_path / "home"))
    monkeypatch.delenv("WIDGETRY_WEATHER_OFFLINE", raising=False)
    monkeypatch.delenv("WIDGETRY_NO_HOST_ACCESS", raising=False)
    credentials._cache["data"] = None
    yield
    credentials._cache["data"] = None


def test_air_quality_and_stargazing_use_weather_provider():
    fake = dict(
        online.OPEN_METEO,
        id="fake",
        air_quality_url=lambda lat, lon: f"https://fake.invalid/air?lat={lat}&lon={lon}",
        parse_air_quality=lambda body: {
            "fake": "air", "marker": json.loads(body)["marker"],
        },
        clouds_url=lambda lat, lon: f"https://fake.invalid/clouds?lat={lat}&lon={lon}",
        parse_clouds=lambda body: [[123, 4]] if json.loads(body)["marker"] == "fake-clouds" else [],
    )
    fake_http = FakeHttp({
        ("GET", "https://fake.invalid/air?lat=1&lon=2"): [(200, b'{"marker":"fake-air"}')],
        ("GET", "https://fake.invalid/clouds?lat=1&lon=2"): [(200, b'{"marker":"fake-clouds"}')],
    })
    fetcher = online.Online(NowBackground(), fetch=fake_http, provider=fake)
    assert fetcher.data(widget("air_quality", latitude=1, longitude=2)) == {
        "fake": "air", "marker": "fake-air",
    }
    assert fetcher.data(widget("stargazing", latitude=1, longitude=2)) == [[123, 4]]
    assert [call["url"] for call in fake_http.calls] == [
        "https://fake.invalid/air?lat=1&lon=2",
        "https://fake.invalid/clouds?lat=1&lon=2",
    ]


def test_air_quality_and_stargazing_default_to_open_meteo():
    fake_http = FakeHttp({
        ("GET", sources.air_quality_url(1, 2)): [(200, b'{"current":{"us_aqi":7}}')],
        ("GET", sources.clouds_url(1, 2)): [
            (200, b'{"hourly":{"time":[1],"cloud_cover":[20]}}')],
    })
    fetcher = online.Online(NowBackground(), fetch=fake_http)
    assert fetcher.data(widget("air_quality", latitude=1, longitude=2))["us_aqi"] == 7
    assert fetcher.data(widget("stargazing", latitude=1, longitude=2)) == [[1, 20]]
    assert [call["url"] for call in fake_http.calls] == [
        sources.air_quality_url(1, 2), sources.clouds_url(1, 2),
    ]


def test_none_weather_provider_uses_open_meteo():
    fake_http = FakeHttp({
        ("GET", sources.air_quality_url(1, 2)): [(200, b'{"current":{"us_aqi":7}}')],
    })
    fetcher = online.Online(NowBackground(), fetch=fake_http, provider=None)
    assert fetcher.data(widget("air_quality", latitude=1, longitude=2))["us_aqi"] == 7


def test_redirect_target_pins_host_port_and_scheme():
    target = online.redirect_target
    assert target("https://Example.com/a/b", "../c", ["example.com"]) == "https://Example.com/c"
    assert target("https://example.com/a", "//evil.example/x", ["example.com"]) is None
    assert target("https://example.com/a", "https://example.com:443/x", ["example.com"]) is None
    assert target("https://example.com/a", "https://user@example.com/x", ["example.com"]) is None
    # urllib keeps the whole authority in Request.host, so userinfo must not
    # pass the check while the HTTP stack uses a different host.
    assert target("https://example.com/a", "https://user@evil.example@example.com/x", ["example.com"]) is None
    assert target("https://example.com/a", "https://example.com@evil.example/x", ["example.com"]) is None
    assert target("https://example.com/a", "http://example.com/x", ["example.com"]) is None
    assert target("http://example.com/a", "https://example.com/x", ["example.com"]) == \
        "https://example.com/x"
    assert target("https://example.com/a", "file:///etc/passwd", ["example.com"]) is None
    # Ports and IDNs normalize on both sides of the comparison, and the
    # returned target is the normalized request URL (like GLib's serializer).
    assert target("https://example.com/a", "https://example.com:0443/x", ["example.com:0443"]) == \
        "https://example.com:443/x"
    assert target("https://example.com/a", "https://bücher.example/x", ["xn--bcher-kva.example"]) == \
        "https://xn--bcher-kva.example/x"
    assert target("https://example.com/a", "https://bücher.example/x", ["bücher.example"]) == \
        "https://xn--bcher-kva.example/x"
    assert target("https://example.com/a", "https://xn--bcher-kva.example/x", ["bücher.example"]) == \
        "https://xn--bcher-kva.example/x"
    assert target("https://example.com/a", "https://faß.example/x", ["xn--fa-hia.example"]) == \
        "https://xn--fa-hia.example/x"
    assert target("https://example.com/a", "https://faß.example/x", ["fass.example"]) is None
    assert target("https://example.com/a", "https://βόλος.example/x", ["xn--nxasmm1c.example"]) == \
        "https://xn--nxasmm1c.example/x"
    assert target("https://example.com/a", "https://example.com:/x", ["example.com"]) == \
        "https://example.com/x"
    assert target("https://example.com/a", "", ["example.com"]) is None
    assert target("https://example.com/a", "   ", ["example.com"]) is None


def test_redirect_target_rejects_entries_that_are_not_bare_hosts():
    target = online.redirect_target
    current, location = "https://example.com/a", "https://example.com/x"
    for entry in ("user@example.com", "user:pass@example.com", "example.com/path",
                  "example.com?query", "example.com#fragment", "example.com:bad", "",
                  "example.com:443:444"):
        assert target(current, location, [entry]) is None
    # The allow-list is normalized too: case, empty port and IPv6 brackets.
    assert target(current, location, ["EXAMPLE.COM"]) == location
    assert target(current, location, ["example.com:"]) == location
    assert target("http://[::1]:8080/a", "http://[::1]:8080/x", ["[::1]:8080"]) == \
        "http://[::1]:8080/x"
    # Missing/non-string locations are not redirects; malformed URLs fail closed.
    assert target(current, None, ["example.com"]) is None
    assert target(current, 42, ["example.com"]) is None
    assert target(current, "http://[::1", ["example.com"]) is None


class _RedirectHandler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        from urllib.parse import parse_qs, urlsplit

        parsed = urlsplit(self.path)
        self.server.hits.append(parsed.path)
        if parsed.path == "/ok":
            body = b'{"ok":true}'
            self.send_response(200)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        elif parsed.path == "/redirect":
            to = parse_qs(parsed.query).get("to", ["/ok"])[0]
            self.send_response(302)
            self.send_header("Location", to)
            self.send_header("Content-Length", "0")
            self.end_headers()
        elif parsed.path == "/empty":
            self.send_response(302)
            self.send_header("Location", "")
            self.send_header("Content-Length", "0")
            self.end_headers()
        elif parsed.path == "/loop":
            self.send_response(302)
            self.send_header("Location", "/loop")
            self.send_header("Content-Length", "0")
            self.end_headers()
        elif parsed.path == "/status":
            query = parse_qs(parsed.query)
            self.send_response(int(query.get("code", ["302"])[0]))
            self.send_header("Location", query.get("to", ["/ok"])[0])
            self.send_header("Content-Length", "0")
            self.end_headers()
        elif parsed.path == "/file":
            self.send_response(302)
            self.send_header("Location", "file:///etc/passwd")
            self.send_header("Content-Length", "0")
            self.end_headers()
        else:
            self.send_response(404)
            self.send_header("Content-Length", "0")
            self.end_headers()

    def log_message(self, *args):
        pass


def _loopback_server():
    server = http.server.HTTPServer(("127.0.0.1", 0), _RedirectHandler)
    server.hits = []
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server


def _loopback_works(port):
    try:
        with socket.create_connection(("127.0.0.1", port), timeout=2):
            return True
    except OSError:
        return False


def test_http_redirect_pinning_loopback(monkeypatch):
    server = _loopback_server()
    try:
        port = server.server_address[1]
        if not _loopback_works(port):
            pytest.skip("no loopback network here")
        base = f"http://127.0.0.1:{port}"
        host = f"127.0.0.1:{port}"

        # The IDN redirect targets are real host names in the URL, but resolve
        # them to this loopback server so the actual request path is exercised.
        real_getaddrinfo = socket.getaddrinfo
        idn_hosts = {"xn--bcher-kva.example", "xn--fa-hia.example"}

        def fake_getaddrinfo(host, port, *args, **kwargs):
            return real_getaddrinfo("127.0.0.1" if host in idn_hosts else host, port, *args, **kwargs)

        monkeypatch.setattr(socket, "getaddrinfo", fake_getaddrinfo)
        other = _loopback_server()
        try:
            assert online.http(f"{base}/ok", allowed_hosts=[host])[0] == 200
            status, body = online.http(f"{base}/redirect?to=/ok", allowed_hosts=[host])
            assert (status, json.loads(body)) == (200, {"ok": True})

            before = server.hits.count("/ok")
            with pytest.raises(online.RedirectBlocked):
                online.http(f"{base}/redirect?to=http://localhost:{port}/ok", allowed_hosts=[host])
            assert server.hits.count("/ok") == before  # no request was made to the target

            with pytest.raises(online.RedirectBlocked):
                online.http(f"{base}/redirect?to=http://127.0.0.1:{other.server_address[1]}/ok",
                            allowed_hosts=[host])
            assert other.hits == []

            with pytest.raises(online.RedirectBlocked):
                online.http(f"{base}/loop", allowed_hosts=[host])
            assert server.hits.count("/loop") == 6  # initial request + 5 hops

            assert online.http(f"{base}/empty", allowed_hosts=[host])[0] == 302

            # Every redirect status used by the manual handler is followed.
            for code in (301, 302, 303, 307, 308):
                status, body = online.http(f"{base}/status?code={code}&to=/ok", allowed_hosts=[host])
                assert (status, json.loads(body)) == (200, {"ok": True})

            # Non-http(s) targets are refused before any local/file access.
            with pytest.raises(online.RedirectBlocked):
                online.http(f"{base}/file", allowed_hosts=[host])

            # An empty allow-list still permits direct requests, but no hops.
            assert online.http(f"{base}/ok", allowed_hosts=[])[0] == 200
            with pytest.raises(online.RedirectBlocked):
                online.http(f"{base}/status?code=302&to=/ok", allowed_hosts=[])

            with pytest.raises(online.RedirectBlocked):
                online.http(f"{base}/redirect?to=http://user@{host}/ok", allowed_hosts=[host])

            # Unicode IDNs must survive urllib's redirect handling: validate
            # the raw Location, then request the IDNA 2008 (GLib) host.
            from urllib.parse import quote

            status, body = online.http(
                f"{base}/redirect?to={quote(f'http://bücher.example:{port}/ok')}",
                allowed_hosts=[f"xn--bcher-kva.example:{port}"])
            assert (status, json.loads(body)) == (200, {"ok": True})
            status, body = online.http(
                f"{base}/redirect?to={quote(f'http://faß.example:{port}/ok')}",
                allowed_hosts=[f"xn--fa-hia.example:{port}"])
            assert (status, json.loads(body)) == (200, {"ok": True})
            with pytest.raises(online.RedirectBlocked):
                online.http(
                    f"{base}/redirect?to={quote(f'http://faß.example:{port}/ok')}",
                    allowed_hosts=[f"fass.example:{port}"])

            # The initial pinned URL uses the same IDNA 2008 request target,
            # so the socket cannot fall back to urllib's IDNA 2003.
            status, body = online.http(f"http://bücher.example:{port}/ok",
                                       allowed_hosts=[f"xn--bcher-kva.example:{port}"])
            assert (status, json.loads(body)) == (200, {"ok": True})
            status, body = online.http(f"http://faß.example:{port}/ok",
                                       allowed_hosts=[f"faß.example:{port}"])
            assert (status, json.loads(body)) == (200, {"ok": True})

            # Non-pinned callers keep urllib's automatic redirects.
            status, body = online.http(f"{base}/redirect?to=http://localhost:{port}/ok")
            assert (status, json.loads(body)) == (200, {"ok": True})
        finally:
            other.shutdown()
            other.server_close()
    finally:
        server.shutdown()
        server.server_close()


def test_github_needs_a_token_and_maps_errors():
    fake = FakeHttp({("GET", sources.github_url(False)): [(401, b"{}")]})
    fetcher = online.Online(NowBackground(), fetch=fake)
    card = widget("github")
    assert fetcher.data(card)["error"] == "no-token"
    assert fake.calls == []

    credentials.put(card.id, "token", "ghp_secret", sources.GITHUB_API)
    assert fetcher.data(card)["error"] == "auth"
    assert fake.calls[0]["headers"]["Authorization"] == "Bearer ghp_secret"


def test_github_items_and_cache_key_never_contain_the_token():
    body = (online.os.path.dirname(__file__) + "/fixtures/sources/github.json")
    fake = FakeHttp({("GET", sources.github_url(True)): [(200, open(body, "rb").read())]})
    background = NowBackground()
    card = widget("github", participating=True)
    credentials.put(card.id, "token", "ghp_secret", sources.GITHUB_API)
    data = online.Online(background, fetch=fake).data(card)
    assert [item["repo"] for item in data["items"]][:2] == ["brent-holden/widgetry", "gnome/gtk"]
    assert all("ghp_secret" not in key for key in background.keys)


def test_a_secret_is_withheld_when_the_address_changes():
    card = widget("home_assistant", url="http://ha.local:8123", entities=["sensor.x"])
    credentials.put(card.id, "token", "abc", "http://ha.local:8123")
    card.options["url"] = "http://evil.example"
    fake = FakeHttp({})
    assert online.Online(NowBackground(), fetch=fake).data(card)["error"] == "no-token"
    assert fake.calls == []


def test_home_assistant_reads_each_entity():
    base = "http://ha.local:8123"
    card = widget("home_assistant", url=base, entities=["sensor.living_room_temperature", "light.gone"])
    credentials.put(card.id, "token", "abc", base)
    sensor = open(os.path.join(os.path.dirname(__file__), "fixtures/sources/ha-sensor.json"), "rb").read()
    fake = FakeHttp({("GET", f"{base}/api/states/sensor.living_room_temperature"): [(200, sensor)],
                     ("GET", f"{base}/api/states/light.gone"): [(404, b"")]})
    data = online.Online(NowBackground(), fetch=fake).data(card)
    assert data["states"][0]["state"] == "21.4" and data["states"][1] is None


def test_pihole_logs_in_once_and_reuses_the_session():
    base = "http://pi.hole"
    card = widget("pihole")
    credentials.put(card.id, "password", "app-pass", base)
    summary = open(os.path.join(os.path.dirname(__file__), "fixtures/sources/pihole-summary.json"), "rb").read()
    auth = open(os.path.join(os.path.dirname(__file__), "fixtures/sources/pihole-auth.json"), "rb").read()
    fake = FakeHttp({
        ("GET", f"{base}/api/stats/summary"): [(401, b""), (200, summary)],
        ("POST", f"{base}/api/auth"): [(200, auth)],
        ("GET", f"{base}/api/dns/blocking"): [(200, b'{"blocking": "enabled"}')],
    })
    fetcher = online.Online(NowBackground(), fetch=fake)
    data = fetcher.data(card)
    assert data["blocking"] == "enabled" and data["summary"]["total"] == 48213
    assert json.loads(fake.calls[1]["body"]) == {"password": "app-pass"}
    assert fake.calls[2]["headers"] == {"X-FTL-SID": "vFA+EP4MQ5JJvJg+3Q2Jnw="}


def test_pihole_without_a_password_asks_for_one_on_401():
    fake = FakeHttp({("GET", "http://pi.hole/api/stats/summary"): [(401, b"")]})
    assert online.Online(NowBackground(), fetch=fake).data(widget("pihole"))["error"] == "no-token"


def test_syncthing_reads_the_local_key_only_for_this_computer(tmp_path):
    config = tmp_path / "home" / ".local" / "state" / "syncthing" / "config.xml"
    config.parent.mkdir(parents=True)
    config.write_text(open(os.path.join(os.path.dirname(__file__), "fixtures/sources/syncthing-config.xml")).read())
    fake = FakeHttp({("GET", "http://127.0.0.1:8384/rest/config/folders"): [(200, b"[]")]})
    data = online.Online(NowBackground(), fetch=fake).data(widget("syncthing"))
    assert data["folders"] == []
    assert fake.calls[0]["headers"] == {"X-API-Key": "kAzE4qNnFx9Pr2sBdGvtJyLwH7uZmXcD"}

    remote = FakeHttp({})
    data = online.Online(NowBackground(), fetch=remote).data(widget("syncthing", url="http://nas.lan:8384"))
    assert data["error"] == "no-token" and remote.calls == []


def test_email_uses_the_bound_password():
    seen = []

    def imap(host, port, username, password, folder):
        seen.append((host, port, username, password, folder))
        return {"unread": 2, "total": 9}

    card = widget("email", host="imap.example.com", username="me", folder="")
    fetcher = online.Online(NowBackground(), fetch=FakeHttp({}), imap=imap)
    assert fetcher.data(card)["error"] == "no-token"
    credentials.put(card.id, "password", "pw", "me|imap.example.com|993")
    assert fetcher.data(card)["unread"] == 2
    assert seen == [("imap.example.com", 993, "me", "pw", "INBOX")]


def test_imap_status_logs_in_and_maps_failures(monkeypatch):
    class Client:
        fail_login = False

        def __init__(self, host, port, ssl_context=None, timeout=None):
            self.logged_out = False

        def login(self, username, password):
            if Client.fail_login:
                raise online.imaplib.IMAP4.error("bad")

        def status(self, folder, items):
            assert folder == '"INBOX"' and items == "(MESSAGES UNSEEN)"
            return "OK", [b'"INBOX" (MESSAGES 231 UNSEEN 3)']

        def logout(self):
            pass

    monkeypatch.setattr(online.imaplib, "IMAP4_SSL", Client)
    assert online.imap_status("h", 993, "u", "p", "INBOX") == {"unread": 3, "total": 231}
    Client.fail_login = True
    assert online.imap_status("h", 993, "u", "p", "INBOX") == {"error": "auth"}


def test_packages_post_each_number():
    card = widget("packages", parcels=["Boots=1Z999AA10123456784"])
    credentials.put(card.id, "api_key", "key", "https://api.ship24.com")
    reply = open(os.path.join(os.path.dirname(__file__), "fixtures/sources/ship24.json"), "rb").read()
    fake = FakeHttp({("POST", sources.SHIP24_URL): [(201, reply)]})
    data = online.Online(NowBackground(), fetch=fake).data(card)
    assert data["parcels"][0]["milestone"] == "out_for_delivery"
    assert json.loads(fake.calls[0]["body"]) == {"trackingNumber": "1Z999AA10123456784"}


def test_tasks_read_a_regular_file_only(tmp_path):
    todo = tmp_path / "todo.txt"
    todo.write_text("(A) Call the plumber due:2026-12-22\n")
    fetcher = online.Online(NowBackground(), fetch=FakeHttp({}))
    assert fetcher.data(widget("tasks", file=str(todo)))["tasks"][0]["priority"] == "A"
    assert fetcher.data(widget("tasks", file=str(tmp_path / "missing.txt")))["error"] == "no-file"
    fifo = tmp_path / "pipe"
    os.mkfifo(fifo)
    assert online.read_local(str(fifo)) is None  # would block forever if opened


def test_backup_stamp_file(tmp_path):
    stamp = tmp_path / "done"
    stamp.write_text("")
    os.utime(stamp, (1797993453, 1797993453))
    data = online.Online(NowBackground(), fetch=FakeHttp({})).data(widget("backup", file=str(stamp)))
    assert (data["source"], data["last"], data["name"]) == ("file", 1797993453, "done")


def command_manifest(fmt="json"):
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
        "source": {"type": "command", "argv": ["my-script", "--json"], "format": fmt},
        "view": {"layout": "big", "value": "{data.value}"},
    }


def test_plugin_command_source_requires_exact_approval(tmp_path, monkeypatch):
    monkeypatch.setenv("XDG_DATA_HOME", str(tmp_path / "data"))
    plugins.install(json.dumps(command_manifest()).encode(), "test")
    calls = []

    def command(argv, timeout):
        calls.append((list(argv), timeout))
        return 0, '{"value": 42}'

    fetcher = online.Online(NowBackground(), fetch=FakeHttp({}), command=command)
    card = widget("plugin", plugin="command-demo", settings={})
    assert fetcher.data(card)["error"] == "command-not-approved"
    assert calls == []  # never spawned

    argv = ["my-script", "--json"]
    approvals.approve(approvals.plugin_id("command-demo"), argv)
    data = fetcher.data(card)
    assert data["json"] == {"value": 42}
    assert calls == [(argv, 15)]

    # A different argv is a different approval.
    approvals.approve(approvals.plugin_id("command-demo"), ["other"])
    assert fetcher.data(card)["json"] == {"value": 42}  # original still approved
    assert not approvals.is_approved(approvals.plugin_id("command-demo"), ["my-script"])


def test_plugin_command_runs_once_per_refresh(tmp_path, monkeypatch):
    """An approved command spawns once per refresh, not once per read."""

    from widgetry.providers import Background

    monkeypatch.setenv("XDG_DATA_HOME", str(tmp_path / "data"))
    plugins.install(json.dumps(command_manifest()).encode(), "test")
    argv = ["my-script", "--json"]
    approvals.approve(approvals.plugin_id("command-demo"), argv)
    calls = []
    done = threading.Event()
    started = threading.Event()
    release = threading.Event()

    def dispatch(function, *args):
        try:
            return function(*args)
        finally:
            done.set()

    def command(received, timeout):
        calls.append((list(received), timeout))
        if len(calls) == 1:
            # Hold the first worker so the initial read is deterministically
            # empty; a fast worker could otherwise finish before data() returns.
            started.set()
            release.wait(2)
        return 0, '{"value": 42}'

    background = Background(lambda: None, dispatch=dispatch)
    fetcher = online.Online(background, fetch=FakeHttp({}), command=command)
    card = widget("plugin", plugin="command-demo", settings={})
    assert fetcher.data(card) is None  # starts the first worker
    assert started.wait(2)
    release.set()
    assert done.wait(2)
    assert calls == [(argv, 15)]

    # Cached reads are free: no extra spawn inside the refresh interval.
    for _ in range(3):
        assert fetcher.data(card)["json"] == {"value": 42}
    assert calls == [(argv, 15)]

    # Simulate the 600 s refresh interval elapsing: exactly one more spawn.
    for key in list(background._started):  # noqa: SLF001
        background._started[key] -= 601  # noqa: SLF001
    done.clear()
    fetcher.data(card)
    assert done.wait(2)
    assert calls == [(argv, 15), (argv, 15)]


def test_plugin_command_argv_change_requires_a_fresh_approval(tmp_path, monkeypatch):
    monkeypatch.setenv("XDG_DATA_HOME", str(tmp_path / "data"))
    plugins.install(json.dumps(command_manifest()).encode(), "test")
    argv = ["my-script", "--json"]
    plugin_id = approvals.plugin_id("command-demo")
    approvals.approve(plugin_id, argv)
    calls = []

    def command(received, timeout):
        calls.append(list(received))
        return 0, '{"value": 42}'

    fetcher = online.Online(NowBackground(), fetch=FakeHttp({}), command=command)
    card = widget("plugin", plugin="command-demo", settings={})
    assert fetcher.data(card)["json"] == {"value": 42}
    assert calls == [argv]

    changed = command_manifest()
    changed["permissions"]["commands"] = [argv, ["other", "--flag"]]
    changed["source"] = {"type": "command", "argv": ["other", "--flag"], "format": "json"}
    plugins.install(json.dumps(changed).encode(), "test")
    assert fetcher.data(card)["error"] == "command-not-approved"
    assert calls == [argv]  # the changed command never spawned

    approvals.approve(plugin_id, ["other", "--flag"])
    assert fetcher.data(card)["json"] == {"value": 42}
    assert calls == [argv, ["other", "--flag"]]


def test_plugin_command_not_approved_card_text(tmp_path, monkeypatch):
    monkeypatch.setenv("XDG_DATA_HOME", str(tmp_path / "data"))
    plugins.install(json.dumps(command_manifest()).encode(), "test")
    calls = []
    fetcher = online.Online(NowBackground(), fetch=FakeHttp({}),
                            command=lambda argv, timeout: calls.append(argv) or (0, ""))
    card = widget("plugin", plugin="command-demo", settings={})
    data = fetcher.data(card)
    assert data["error"] == "command-not-approved"
    assert calls == []
    from widgetry import livecards

    model = livecards.model("plugin", card.options, {}, None, None, data, None)
    assert model["value"] == "Command not approved"
    assert model["primary"] == "Approve it with widgetry plugin approve <id>"


def test_plugin_command_text_and_failures(tmp_path, monkeypatch):
    monkeypatch.setenv("XDG_DATA_HOME", str(tmp_path / "data"))
    plugins.install(json.dumps(command_manifest("text")).encode(), "test")
    argv = ["my-script", "--json"]
    approvals.approve(approvals.plugin_id("command-demo"), argv)
    replies = [(0, "one\n\ntwo\n")]
    fetcher = online.Online(NowBackground(), fetch=FakeHttp({}),
                            command=lambda argv, timeout: replies.pop(0))
    card = widget("plugin", plugin="command-demo", settings={})
    assert fetcher.data(card)["json"] == {"text": "one\n\ntwo\n", "lines": ["one", "two"]}

    plugins.install(json.dumps(command_manifest("json")).encode(), "test")
    for status, output in ((1, ""), (0, "not json")):
        replies.append((status, output))
        assert fetcher.data(card)["error"] == "bad-reply"


def test_run_command_caps_output_and_kills(monkeypatch):
    monkeypatch.delenv("WIDGETRY_NO_HOST_ACCESS", raising=False)
    code = "import sys; sys.stdout.write('x' * (1024 * 1024 + 100))"
    status, output = run_command([sys.executable, "-c", code], 20)
    assert status == -1
    assert len(output) == MAX_OUTPUT

    # Exactly the cap is still a successful reply; one byte more is killed.
    code = "import sys; sys.stdout.write('x' * (1024 * 1024))"
    status, output = run_command([sys.executable, "-c", code], 20)
    assert status == 0
    assert len(output) == MAX_OUTPUT

    # stderr is discarded, so a chatty failing command cannot grow memory.
    code = "import sys; sys.stderr.write('e' * 1000000); print('ok')"
    assert run_command([sys.executable, "-c", code], 20) == (0, "ok\n")

    started = time.monotonic()
    status, _output = run_command([sys.executable, "-c", "import time; time.sleep(5)"], 0.2)
    assert status == -1
    assert time.monotonic() - started < 4


def test_run_command_times_out_when_child_closes_stdout(monkeypatch):
    monkeypatch.delenv("WIDGETRY_NO_HOST_ACCESS", raising=False)
    code = "import os, time; os.close(1); time.sleep(3)"
    started = time.monotonic()
    status, output = run_command([sys.executable, "-c", code], 0.2)
    assert status == -1
    assert output == ""
    assert time.monotonic() - started < 2

    # The background worker must clear its in-flight key when the run ends,
    # otherwise the widget would never refresh again.
    from widgetry.providers import Background

    done = threading.Event()

    def dispatch(function, *args):
        try:
            return function(*args)
        finally:
            done.set()

    background = Background(lambda: None, dispatch=dispatch)
    assert background.get("slow", 0, lambda: run_command(
        [sys.executable, "-c", code], 0.2)) is None
    assert done.wait(2)
    assert "slow" not in background._running  # noqa: SLF001


def test_output_cap_matches_javascript(tmp_path, monkeypatch):
    gjs = shutil.which("gjs")
    if gjs is None:
        pytest.skip("gjs is not installed")
    monkeypatch.delenv("WIDGETRY_NO_HOST_ACCESS", raising=False)
    code = "import sys; sys.stdout.write('x' * (1024 * 1024 + 100))"
    status, output = run_command([sys.executable, "-c", code], 20)
    result = subprocess.run(
        [gjs, "-m", str(PROJECT / "tests" / "run_command_cap.js"), code],
        cwd=PROJECT, capture_output=True, text=True, timeout=60, check=False)
    assert result.returncode == 0, result.stderr
    assert json.loads(result.stdout) == [status, len(output)] == [-1, MAX_OUTPUT]


def test_nothing_is_fetched_offline(monkeypatch):
    monkeypatch.setenv("WIDGETRY_WEATHER_OFFLINE", "1")
    fake = FakeHttp({})
    fetcher = online.Online(NowBackground(), fetch=fake)
    for kind in ("github", "pihole", "syncthing", "packages"):
        assert fetcher.data(widget(kind, **({"parcels": ["AB1234567"]} if kind == "packages" else {}))) is None
    assert fake.calls == []


def test_forget_removes_a_widgets_secrets():
    credentials.put("w", "token", "abc", "x")
    credentials.forget("w")
    assert credentials.get("w", "token", "x") is None


def test_pomodoro_reads_the_desktops_timer(tmp_path, monkeypatch):
    monkeypatch.setenv("XDG_RUNTIME_DIR", str(tmp_path))
    fetcher = online.Online(NowBackground(), fetch=FakeHttp({}))
    card = widget("pomodoro")
    assert fetcher.data(card) is None
    (tmp_path / "widgetry").mkdir()
    (tmp_path / "widgetry" / "pomodoro.json").write_text(json.dumps(
        {"version": 1, "timers": {card.id: {"phase": "short", "running": False, "remaining": 60, "round": 2}}}))
    assert fetcher.data(card)["phase"] == "short"
    (tmp_path / "widgetry" / "pomodoro.json").write_text("not json")
    assert fetcher.data(card) is None


def test_clipboard_is_never_visible_to_the_editor():
    assert online.Online(NowBackground(), fetch=FakeHttp({})).data(widget("clipboard")) is None


def test_photo_lists_pictures_only(tmp_path):
    for name in ("b.JPG", "a.png", ".hidden.jpg", "notes.txt"):
        (tmp_path / name).write_text("")
    (tmp_path / "folder.jpg").mkdir()
    fetcher = online.Online(NowBackground(), fetch=FakeHttp({}))
    data = fetcher.data(widget("photo", directory=str(tmp_path)))
    assert data == {"directory": str(tmp_path), "names": ["a.png", "b.JPG"], "offset": 0}
    assert fetcher.data(widget("photo", directory=str(tmp_path / "gone")))["error"] == "no-folder"


def _png(rgba: int) -> bytes:
    import gi

    gi.require_version("GdkPixbuf", "2.0")
    from gi.repository import GdkPixbuf

    pixbuf = GdkPixbuf.Pixbuf.new(GdkPixbuf.Colorspace.RGB, True, 8, 256, 256)
    pixbuf.fill(rgba)
    ok, data = pixbuf.save_to_bufferv("png", [], [])
    assert ok
    return bytes(data)


def test_radar_composes_one_picture_and_caches_the_basemap(tmp_path, monkeypatch):
    monkeypatch.setenv("XDG_CACHE_HOME", str(tmp_path / "cache"))
    maps = json.dumps({"host": "https://tiles.example",
                       "radar": {"past": [{"time": 1798125600, "path": "/v2/radar/abc"}]}}).encode()
    base, rain = _png(0x203040FF), _png(0x00FF0080)
    calls = []

    def fetch(url, *, method="GET", headers=None, body=None, timeout=None):
        calls.append(url)
        if url == sources.RADAR_MAPS_URL:
            return 200, maps
        if url.startswith("https://gibs.earthdata.nasa.gov/"):
            return 200, base
        if url.startswith("https://tiles.example/v2/radar/abc/256/7/"):
            return 200, rain
        return 404, b""

    card = widget("radar", location="Boston", latitude=42.3601, longitude=-71.0589)
    data = online.Online(NowBackground(), fetch=fetch).data(card)
    assert data["time"] == 1798125600
    assert data["path"].startswith(str(tmp_path / "cache" / "widgetry" / "radar"))
    from gi.repository import GdkPixbuf

    picture = GdkPixbuf.Pixbuf.new_from_file(data["path"])
    assert (picture.get_width(), picture.get_height()) == (512, 320)
    assert 4 <= sum(url.startswith("https://gibs") for url in calls) <= 9

    calls.clear()
    again = online.Online(NowBackground(), fetch=fetch).data(card)
    assert again["path"] == data["path"]
    assert calls == [sources.RADAR_MAPS_URL]  # same frame, basemap from disk


def test_radar_errors(tmp_path, monkeypatch):
    monkeypatch.setenv("XDG_CACHE_HOME", str(tmp_path / "cache"))
    card = widget("radar", latitude=52.52, longitude=13.405)
    assert online.Online(NowBackground(), fetch=FakeHttp({})).data(card)["error"] == "unreachable"
    bad = FakeHttp({("GET", sources.RADAR_MAPS_URL): [(200, b"{}")]})
    assert online.Online(NowBackground(), fetch=bad).data(card)["error"] == "bad-reply"
    assert online.Online(NowBackground(), fetch=bad).data(widget("radar")) is None
