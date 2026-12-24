"""Fetchers for the account and local widgets (widgetry/online.py).

Requests go to an injected fake, so nothing leaves the machine. Secrets are
written to a temporary XDG_STATE_HOME.
"""

from __future__ import annotations

import json
import os
import types

import pytest

from widgetry import credentials, online, sources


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
