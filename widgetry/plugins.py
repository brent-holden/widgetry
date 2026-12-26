"""Community widgets: declarative plugins (API 1 and API 2).

A plugin is one ``manifest.json`` in ~/.local/share/widgetry/plugins/<id>/.
It declares:

* where its data comes from: an http(s) JSON address on a host it lists
  under ``permissions.hosts``, a file it lists under ``permissions.files``
  (read as JSON or text), or (API 2) a static command listed in
  ``permissions.commands``. Settings can fill parts of an http address after
  the host, URL-encoded; they can never change the host or a command argv.
* how the card looks: a "big" value or a "list" of rows, as templates such
  as ``{data.main.temp|round}°`` or ``{item.title}``.

Installing shows these permissions for review. The review is bound to the
manifest's SHA-256 (~/.local/state/widgetry/plugins.json), so a manifest
edited afterwards does nothing until it is reviewed again. A command source
also needs an exact-argv approval (``widgetry plugin approve <id>``); install
and update never grant it.

gnome-extension/lib/plugins.js mirrors the validation, templates and card
model; tests/test_plugins.py requires the two to agree.
"""

from __future__ import annotations

import hashlib
import json
import math
import os
import re
import shutil
import time
import urllib.parse
from pathlib import Path
from typing import Any

from .approvals import plugin_id as approval_plugin_id
from .approvals import revoke as revoke_approval
from .approvals import state_dir
from .model import atomic_write, has_forbidden_controls

API = 2
MAX_MANIFEST = 64 * 1024
MAX_TEXT = 200
MAX_ROWS = 10
INDEX_URL = "https://raw.githubusercontent.com/brent-holden/widgetry/main/plugins/index.json"
DEFAULT_ICON = "application-x-addon-symbolic"

ID_RE = re.compile(r"^[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?$")
KEY_RE = re.compile(r"^[a-z_][a-z0-9_]{0,31}$")
HOST_RE = re.compile(r"^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*(?::[0-9]{1,5})?$")
ICON_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$")
VERSION_RE = re.compile(r"^[0-9A-Za-z][0-9A-Za-z.+-]{0,19}$")
PATH_SEGMENT_RE = re.compile(r"^(?:[A-Za-z_][A-Za-z0-9_-]{0,63}|[0-9]{1,4})$")
FILTERS = ("round", "round1", "upper", "lower", "percent", "thousands")
KINDS = ("text", "int", "switch", "choice")


class PluginError(ValueError):
    """A manifest or plugin operation that cannot go ahead."""


# -- Templates ---------------------------------------------------------------

def _split_template(template: str) -> list[tuple[str, str]]:
    """[("text", s) | ("expr", s)]; "{{" and "}}" are literal braces."""
    parts: list[tuple[str, str]] = []
    text = []
    index = 0
    while index < len(template):
        char = template[index]
        if template.startswith("{{", index) or template.startswith("}}", index):
            text.append(char)
            index += 2
        elif char == "{":
            end = template.find("}", index)
            if end < 0:
                raise PluginError(f"unclosed {{ in template: {template}")
            if text:
                parts.append(("text", "".join(text)))
                text = []
            parts.append(("expr", template[index + 1:end].strip()))
            index = end + 1
        elif char == "}":
            raise PluginError(f"stray }} in template: {template}")
        else:
            text.append(char)
            index += 1
    if text:
        parts.append(("text", "".join(text)))
    return parts


def _parse_expr(expr: str, roots: tuple[str, ...]) -> tuple[list[str], list[str]]:
    pieces = [piece.strip() for piece in expr.split("|")]
    path = pieces[0].split(".") if pieces[0] else []
    if not path or path[0] not in roots:
        raise PluginError(f"template value must start with {', '.join(roots)}: {{{expr}}}")
    if len(path) > 12 or not all(PATH_SEGMENT_RE.fullmatch(segment) for segment in path):
        raise PluginError(f"bad template path: {{{expr}}}")
    filters = pieces[1:]
    for name in filters:
        if name not in FILTERS:
            raise PluginError(f"unknown template filter {name!r}; use {', '.join(FILTERS)}")
    return path, filters


def check_template(template: Any, roots: tuple[str, ...], what: str) -> str:
    if not isinstance(template, str) or len(template) > 500:
        raise PluginError(f"{what} must be text of at most 500 characters")
    for kind, value in _split_template(template):
        if kind == "expr":
            _parse_expr(value, roots)
    return template


def resolve(path: list[str], context: dict[str, Any]) -> Any:
    value: Any = context
    for segment in path:
        if isinstance(value, dict):
            value = value.get(segment)
        elif isinstance(value, list) and segment.isdigit():
            number = int(segment)
            value = value[number] if number < len(value) else None
        else:
            return None
    return value


def _number(value: Any) -> float | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        return float(value) if math.isfinite(value) else None
    if isinstance(value, str):
        if not re.fullmatch(r"[\s+-]*[0-9.eE+-]+\s*", value):
            return None
        try:
            number = float(value.strip())
        except ValueError:
            return None
        return number if math.isfinite(number) else None
    return None


def _round_half_up(number: float, digits: int = 0) -> float:
    scale = 10 ** digits
    return math.floor(number * scale + 0.5) / scale


def to_text(value: Any) -> str:
    """How a value prints: like JavaScript's String() for the plain types."""
    if value is None or isinstance(value, (dict, list)):
        return ""
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, int):
        return str(value)
    if isinstance(value, float):
        if not math.isfinite(value):
            return ""
        if value == int(value) and abs(value) < 1e21:
            return str(int(value))
        return repr(value)
    return str(value)


def apply_filter(name: str, value: Any) -> Any:
    if name in ("upper", "lower"):
        text = to_text(value)
        return text.upper() if name == "upper" else text.lower()
    number = _number(value)
    if number is None:
        return value
    if name == "round":
        return int(_round_half_up(number))
    if name == "round1":
        return f"{_round_half_up(number, 1):.1f}"
    if name == "percent":
        return f"{int(_round_half_up(number * 100))}%"
    if name == "thousands":
        whole = int(_round_half_up(number))
        return f"{whole:,}"
    return value


def render(template: str, context: dict[str, Any]) -> str:
    out = []
    for kind, value in _split_template(template):
        if kind == "text":
            out.append(value)
            continue
        pieces = [piece.strip() for piece in value.split("|")]
        result = resolve(pieces[0].split("."), context)
        for name in pieces[1:]:
            result = apply_filter(name, result)
        out.append(to_text(result))
    return "".join(out)[:MAX_TEXT]


# -- Manifests ----------------------------------------------------------------

def _text(raw: dict, key: str, maximum: int, *, required: bool = True, default: str = "") -> str:
    value = raw.get(key, None if required else default)
    if not isinstance(value, str) or (required and not value.strip()) or len(value) > maximum:
        raise PluginError(f"{key} must be text of 1-{maximum} characters" if required
                          else f"{key} must be text of at most {maximum} characters")
    if any(ord(char) < 32 for char in value):
        raise PluginError(f"{key} cannot contain control characters")
    return value.strip()


def _int(value: Any, what: str, low: int, high: int) -> int:
    if not isinstance(value, int) or isinstance(value, bool) or not low <= value <= high:
        raise PluginError(f"{what} must be a whole number from {low} to {high}")
    return value


def _http_url(value: Any, what: str) -> str:
    if not isinstance(value, str) or len(value) > 500 or not re.match(r"^https?://", value):
        raise PluginError(f"{what} must be an http(s) address")
    return value


def url_host(url: str) -> str:
    """The host[:port] of an http(s) address, lower-cased."""
    rest = url.split("://", 1)[1]
    return re.split(r"[/?#]", rest, maxsplit=1)[0].lower()


def _check_setting(raw: Any) -> dict[str, Any]:
    if not isinstance(raw, dict):
        raise PluginError("each setting must be an object")
    key = raw.get("key")
    if not isinstance(key, str) or not KEY_RE.fullmatch(key):
        raise PluginError("setting keys must be 1-32 lower-case letters, digits or _")
    kind = raw.get("kind")
    if kind not in KINDS:
        raise PluginError(f"setting {key}: kind must be one of {', '.join(KINDS)}")
    result: dict[str, Any] = {"key": key, "kind": kind, "label": _text(raw, "label", 60)}
    default = raw.get("default")
    if kind == "text":
        result["max_length"] = _int(raw.get("max_length", 100), f"setting {key} max_length", 1, MAX_TEXT)
        pattern = raw.get("pattern", "")
        if not isinstance(pattern, str) or len(pattern) > 200:
            raise PluginError(f"setting {key}: pattern must be text of at most 200 characters")
        try:
            re.compile(pattern)
        except re.error as exc:
            raise PluginError(f"setting {key}: pattern is not a valid regular expression") from exc
        result["pattern"] = pattern
        if not isinstance(default, str) or not text_setting_ok(result, default):
            raise PluginError(f"setting {key}: default must be valid text")
    elif kind == "int":
        low = _int(raw.get("min"), f"setting {key} min", -1_000_000, 1_000_000)
        high = _int(raw.get("max"), f"setting {key} max", low, 1_000_000)
        result.update(min=low, max=high)
        result["default"] = _int(default, f"setting {key} default", low, high)
    elif kind == "switch":
        if not isinstance(default, bool):
            raise PluginError(f"setting {key}: default must be true or false")
    else:
        choices = raw.get("choices")
        if not isinstance(choices, list) or not 1 <= len(choices) <= 20 or not all(
                isinstance(choice, list) and len(choice) == 2 and all(isinstance(part, str) and 0 < len(part) <= 60
                                                                      for part in choice) for choice in choices):
            raise PluginError(f"setting {key}: choices must be 1-20 [value, label] pairs")
        result["choices"] = [list(choice) for choice in choices]
        if default not in [value for value, _label in choices]:
            raise PluginError(f"setting {key}: default must be one of the choices")
    result["default"] = default
    return result


def text_setting_ok(setting: dict[str, Any], value: Any) -> bool:
    if not isinstance(value, str) or len(value) > setting["max_length"]:
        return False
    if any(ord(char) < 32 for char in value):
        return False
    return not setting["pattern"] or re.fullmatch(setting["pattern"], value) is not None


def _local_path(value: Any) -> str:
    if not isinstance(value, str) or not 1 < len(value) <= 256 or \
            not (value.startswith("/") or value.startswith("~/")) or "/../" in value + "/" or "\0" in value:
        raise PluginError("file permissions must be absolute paths or start with ~/")
    return value


def _command_argv(value: Any, what: str) -> list[str]:
    """A static command argument list (API 2), with the shared Cc/Cf/Cs policy."""

    if not isinstance(value, list) or not 1 <= len(value) <= 16:
        raise PluginError(f"{what} must be 1-16 arguments")
    argv = []
    for arg in value:
        if not isinstance(arg, str) or not 1 <= len(arg) <= 512 or has_forbidden_controls(arg):
            raise PluginError("command arguments must be 1-512 printable characters")
        argv.append(arg)
    return argv


def format_argv(argv: list[str]) -> str:
    """Unambiguous, single-line argv for review (matches JS formatArgv)."""

    return json.dumps(argv, separators=(",", ":"))


def validate_manifest(raw: Any) -> dict[str, Any]:
    """A checked, normalised manifest; raises PluginError."""
    if not isinstance(raw, dict):
        raise PluginError("a manifest must be a JSON object")
    api = raw.get("api")
    if not isinstance(api, int) or isinstance(api, bool) or api < 1:
        raise PluginError("api must be a positive whole number")
    if api > API:
        raise PluginError(f"this plugin needs a newer Widgetry (plugin API {api})")
    plugin_id = raw.get("id")
    if not isinstance(plugin_id, str) or not ID_RE.fullmatch(plugin_id):
        raise PluginError("id must be 1-64 lower-case letters, digits, '.', '_' or '-'")
    version = raw.get("version", "")
    if not isinstance(version, str) or not VERSION_RE.fullmatch(version):
        raise PluginError("version must look like 1.0.0")
    icon = raw.get("icon", DEFAULT_ICON)
    if not isinstance(icon, str) or not ICON_RE.fullmatch(icon):
        raise PluginError("icon must be an icon name")
    homepage = raw.get("homepage", "")
    if homepage:
        _http_url(homepage, "homepage")
    manifest: dict[str, Any] = {
        "api": api, "id": plugin_id, "name": _text(raw, "name", 60),
        "description": _text(raw, "description", MAX_TEXT, required=False),
        "version": version, "author": _text(raw, "author", 80, required=False),
        "homepage": homepage, "icon": icon,
        "refresh": _int(raw.get("refresh", 600), "refresh", 60, 86400),
    }
    permissions = raw.get("permissions", {})
    allowed = {"hosts", "files"} | ({"commands"} if api >= 2 else set())
    if not isinstance(permissions, dict) or set(permissions) - allowed:
        raise PluginError("permissions may only list hosts, files and commands" if api >= 2
                          else "permissions may only list hosts and files")
    hosts = permissions.get("hosts", [])
    files = permissions.get("files", [])
    if not isinstance(hosts, list) or len(hosts) > 8 or not all(
            isinstance(host, str) and HOST_RE.fullmatch(host) for host in hosts):
        raise PluginError("permissions.hosts must be up to 8 lower-case host names")
    if not isinstance(files, list) or len(files) > 8:
        raise PluginError("permissions.files must be up to 8 paths")
    manifest["permissions"] = {"hosts": list(hosts), "files": [_local_path(path) for path in files]}
    if api >= 2:
        commands = permissions.get("commands", [])
        if not isinstance(commands, list) or len(commands) > 4:
            raise PluginError("permissions.commands must be up to 4 argument lists")
        manifest["permissions"]["commands"] = [
            _command_argv(argv, "each command") for argv in commands
        ]

    settings = raw.get("settings", [])
    if not isinstance(settings, list) or len(settings) > 12:
        raise PluginError("settings must be a list of up to 12 settings")
    manifest["settings"] = [_check_setting(item) for item in settings]
    keys = [item["key"] for item in manifest["settings"]]
    if len(keys) != len(set(keys)):
        raise PluginError("setting keys must be unique")

    source = raw.get("source")
    if not isinstance(source, dict):
        raise PluginError("source must be an object")
    if source.get("type") == "http-json":
        url = _http_url(source.get("url"), "source.url")
        host = url_host(url)
        if "{" in host or "}" in host:
            raise PluginError("settings cannot change the host of source.url")
        if host not in manifest["permissions"]["hosts"]:
            raise PluginError(f"source.url uses {host}, which permissions.hosts does not list")
        for kind, value in _split_template(url):
            if kind == "expr":
                path, filters = _parse_expr(value, ("settings",))
                if len(path) != 2 or path[1] not in keys or filters:
                    raise PluginError("source.url may only use {settings.KEY} of declared settings")
        manifest["source"] = {"type": "http-json", "url": url}
    elif source.get("type") == "file":
        path = source.get("path")
        if path not in manifest["permissions"]["files"]:
            raise PluginError("source.path must be one of permissions.files")
        fmt = source.get("format", "json")
        if fmt not in ("json", "text"):
            raise PluginError("source.format must be json or text")
        manifest["source"] = {"type": "file", "path": path, "format": fmt}
    elif api >= 2 and source.get("type") == "command":
        argv = _command_argv(source.get("argv"), "source.argv")
        if argv not in manifest["permissions"]["commands"]:
            raise PluginError("source.argv must be one of permissions.commands")
        fmt = source.get("format", "json")
        if fmt not in ("json", "text"):
            raise PluginError("source.format must be json or text")
        # Static argv only: no {settings.*} interpolation for commands.
        manifest["source"] = {"type": "command", "argv": list(argv), "format": fmt}
    else:
        raise PluginError("source.type must be http-json, file or command" if api >= 2
                          else "source.type must be http-json or file")

    view = raw.get("view")
    if not isinstance(view, dict):
        raise PluginError("view must be an object")
    layout = view.get("layout")
    card_roots = ("data", "settings")
    result_view: dict[str, Any] = {"layout": layout}
    if layout == "big":
        result_view["value"] = check_template(view.get("value"), card_roots, "view.value")
        for key in ("primary", "link"):
            if key in view:
                result_view[key] = check_template(view[key], card_roots, f"view.{key}")
    elif layout == "list":
        for key in ("headline", "headline_detail", "empty", "link"):
            if key in view:
                result_view[key] = check_template(view[key], card_roots, f"view.{key}")
        items = view.get("items", "data")
        if not isinstance(items, str):
            raise PluginError("view.items must be a path such as data.results")
        _parse_expr(items, ("data",))
        result_view["items"] = items
        count = view.get("count", 5)
        if isinstance(count, str):
            check_template(count, ("settings",), "view.count")
        else:
            _int(count, "view.count", 1, MAX_ROWS)
        result_view["count"] = count
        row = view.get("row")
        if not isinstance(row, dict) or "label" not in row or set(row) - {"label", "value", "detail", "link"}:
            raise PluginError("view.row needs a label and may have value, detail and link")
        row_roots = ("data", "settings", "item", "index")
        result_view["row"] = {key: check_template(value, row_roots, f"view.row.{key}") for key, value in row.items()}
    else:
        raise PluginError("view.layout must be big or list")
    manifest["view"] = result_view
    return manifest


def parse_manifest(payload: bytes) -> dict[str, Any]:
    if len(payload) > MAX_MANIFEST:
        raise PluginError("the manifest is too large")
    try:
        raw = json.loads(payload.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise PluginError(f"the manifest is not valid JSON: {exc}") from exc
    return validate_manifest(raw)


def digest(payload: bytes) -> str:
    return hashlib.sha256(payload).hexdigest()


# -- Settings, addresses and the card ----------------------------------------

def effective_settings(manifest: dict[str, Any], raw: Any) -> dict[str, Any]:
    """The widget's saved settings, with defaults for anything missing or invalid."""
    raw = raw if isinstance(raw, dict) else {}
    result = {}
    for setting in manifest["settings"]:
        key, kind, value = setting["key"], setting["kind"], raw.get(setting["key"])
        if kind == "text":
            ok = text_setting_ok(setting, value)
        elif kind == "int":
            ok = isinstance(value, int) and not isinstance(value, bool) and setting["min"] <= value <= setting["max"]
        elif kind == "switch":
            ok = isinstance(value, bool)
        else:
            ok = value in [choice for choice, _label in setting["choices"]]
        result[key] = value if ok else setting["default"]
    return result


def source_url(manifest: dict[str, Any], settings: dict[str, Any]) -> str:
    out = []
    for kind, value in _split_template(manifest["source"]["url"]):
        if kind == "text":
            out.append(value)
        else:
            out.append(urllib.parse.quote(to_text(resolve(value.split("."), {"settings": settings})), safe=""))
    url = "".join(out)
    if url_host(url) not in manifest["permissions"]["hosts"]:
        raise PluginError("the address left the declared hosts")
    return url


def text_data(text: str) -> dict[str, Any]:
    lines = [line for line in text.splitlines() if line.strip()][:50]
    return {"text": text[:4000], "lines": lines}


def _link(value: str) -> str | None:
    return value if re.match(r"^https?://\S+$", value) else None


def plugin_model(manifest: dict[str, Any], data: Any, raw_settings: Any) -> dict[str, Any]:
    """The card for a plugin's data (layout big or list)."""
    settings = effective_settings(manifest, raw_settings)
    view = manifest["view"]
    context = {"data": data, "settings": settings}
    link = _link(render(view["link"], context)) if view.get("link") else None
    if view["layout"] == "big":
        model: dict[str, Any] = {"layout": "big", "value": render(view["value"], context) or "–",
                                 "primary": render(view.get("primary", ""), context)}
    else:
        count = view["count"]
        if isinstance(count, str):
            number = _number(render(count, context))
            count = int(number) if number is not None else 5
        count = max(1, min(MAX_ROWS, count))
        items = resolve(view["items"].split("."), context)
        rows = []
        if isinstance(items, list):
            for index, item in enumerate(items[:count]):
                row_context = {**context, "item": item, "index": index + 1}
                row = {key: render(view["row"].get(key, ""), row_context) for key in ("label", "value", "detail")}
                row_link = _link(render(view["row"]["link"], row_context)) if "link" in view["row"] else None
                if row_link:
                    row["link"] = row_link
                rows.append(row)
        model = {"layout": "list", "rows": rows,
                 "empty": render(view.get("empty", "Nothing to show"), context) if not rows else ""}
        if "headline" in view:
            model["headline"] = render(view["headline"], context)
            model["headline_detail"] = render(view.get("headline_detail", ""), context)
    if link:
        model["link"] = link
    return model


# -- Installed plugins --------------------------------------------------------

def plugins_dir() -> Path:
    base = os.environ.get("XDG_DATA_HOME")
    return (Path(base) if base else Path.home() / ".local" / "share") / "widgetry" / "plugins"


def grants_path() -> Path:
    return state_dir() / "plugins.json"


def read_grants() -> dict[str, Any]:
    try:
        raw = json.loads(grants_path().read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    plugins = raw.get("plugins") if isinstance(raw, dict) else None
    return plugins if isinstance(plugins, dict) else {}


def _write_grants(grants: dict[str, Any]) -> None:
    payload = json.dumps({"version": 1, "plugins": grants}, indent=2, sort_keys=True).encode("utf-8")
    atomic_write(grants_path(), payload, mode=0o600)


def manifest_path(plugin_id: str) -> Path:
    if not ID_RE.fullmatch(plugin_id):
        raise PluginError(f"not a plugin id: {plugin_id!r}")
    return plugins_dir() / plugin_id / "manifest.json"


def load(plugin_id: str) -> tuple[dict[str, Any] | None, str | None]:
    """(manifest, None) for an installed and reviewed plugin, else (None, code):
    no-plugin, not-approved (changed since its review) or bad-reply (invalid)."""
    try:
        payload = manifest_path(plugin_id).read_bytes()
    except (OSError, PluginError):
        return None, "no-plugin"
    grant = read_grants().get(plugin_id)
    if not isinstance(grant, dict) or grant.get("sha256") != digest(payload):
        return None, "not-approved"
    try:
        manifest = parse_manifest(payload)
    except PluginError:
        return None, "bad-reply"
    if manifest["id"] != plugin_id:
        return None, "bad-reply"
    return manifest, None


def installed() -> list[dict[str, Any]]:
    """Every plugin folder, with its state, sorted by name."""
    grants = read_grants()
    result = []
    try:
        folders = sorted(plugins_dir().iterdir())
    except OSError:
        folders = []
    for folder in folders:
        if not ID_RE.fullmatch(folder.name):
            continue
        manifest, error = load(folder.name)
        grant = grants.get(folder.name) if isinstance(grants.get(folder.name), dict) else {}
        result.append({"id": folder.name, "manifest": manifest, "error": error,
                       "source": grant.get("source", "")})
    return sorted(result, key=lambda item: (item["manifest"] or {}).get("name", item["id"]).lower())


def review_lines(manifest: dict[str, Any]) -> list[str]:
    lines = [f"{manifest['name']} {manifest['version']}" + (f" by {manifest['author']}" if manifest["author"] else "")]
    if manifest["description"]:
        lines.append(manifest["description"])
    source = manifest["source"]
    if source["type"] == "command":
        lines.append("Runs: " + format_argv(source["argv"]))
        lines.append("Runs on this computer with your user permissions.")
        lines.append("It can read your files and secrets and use the network.")
        lines.append(f"Refreshes at most every {manifest['refresh']} s.")
        return lines
    if source["type"] == "http-json":
        lines.append(f"Fetches: {source['url']}")
    else:
        lines.append(f"Reads: {source['path']} ({source['format']})")
    lines.append("May contact: " + (", ".join(manifest["permissions"]["hosts"]) or "nothing"))
    lines.append("May read: " + (", ".join(manifest["permissions"]["files"]) or "no files"))
    lines.append(f"Refreshes at most every {manifest['refresh']} s. It cannot run commands.")
    return lines


def permissions_changed(old: dict[str, Any] | None, new: dict[str, Any]) -> bool:
    return old is None or old["permissions"] != new["permissions"] or old["source"] != new["source"]


def install(payload: bytes, source: str) -> dict[str, Any]:
    """Saves a reviewed manifest and records the review."""
    manifest = parse_manifest(payload)
    path = manifest_path(manifest["id"])
    atomic_write(path, payload, mode=0o644)
    grants = read_grants()
    grants[manifest["id"]] = {"sha256": digest(payload), "source": source, "version": manifest["version"],
                              "reviewed_at": int(time.time())}
    _write_grants(grants)
    return manifest


def remove(plugin_id: str) -> None:
    folder = manifest_path(plugin_id).parent
    if not folder.exists() and plugin_id not in read_grants():
        raise PluginError(f"{plugin_id} is not installed")
    shutil.rmtree(folder, ignore_errors=True)
    grants = read_grants()
    grants.pop(plugin_id, None)
    _write_grants(grants)
    # A command approval belongs to this installation; a reinstall must be
    # approved again rather than inherit it. Removal itself must not fail
    # just because the approval store is unwritable.
    try:
        revoke_approval(approval_plugin_id(plugin_id))
    except OSError:
        pass


def fetch(source: str, index_url: str = INDEX_URL) -> tuple[bytes, str]:
    """A manifest's bytes from a path, an http(s) address or an index id;
    returns (payload, where to update it from)."""
    from .online import RedirectBlocked, http

    def get(url: str, allowed_hosts=None) -> bytes:
        try:
            status, body = http(url, allowed_hosts=allowed_hosts)
        except RedirectBlocked as exc:
            raise PluginError("redirected to an undeclared host") from exc
        if status is None:
            raise PluginError(f"could not reach {url}")
        if status >= 400:
            raise PluginError(f"{url} answered HTTP {status}")
        return body

    if re.match(r"^https?://", source):
        # Pin a direct manifest download to the host it was fetched from.
        return get(source, [url_host(source)]), source
    path = Path(source).expanduser()
    if path.is_dir():
        path = path / "manifest.json"
    if path.is_file():
        with path.open("rb") as handle:
            return handle.read(MAX_MANIFEST + 1), str(path.resolve())
    if ID_RE.fullmatch(source):
        entry = next((item for item in read_index(index_url) if item["id"] == source), None)
        if entry is None:
            raise PluginError(f"no plugin called {source} in the index")
        payload = get(entry["manifest"], [url_host(entry["manifest"])])
        if entry.get("sha256") and digest(payload) != entry["sha256"]:
            raise PluginError(f"{source} does not match the index; try again later")
        return payload, f"index:{source}"
    raise PluginError(f"not a file, address or plugin name: {source}")


def read_index(index_url: str = INDEX_URL) -> list[dict[str, Any]]:
    from .online import RedirectBlocked, http

    if re.match(r"^https?://", index_url):
        try:
            status, body = http(index_url, allowed_hosts=[url_host(index_url)])
        except RedirectBlocked as exc:
            raise PluginError("redirected to an undeclared host") from exc
        if status is None or status >= 400:
            raise PluginError(f"could not read the plugin index at {index_url}")
    else:
        body = Path(index_url).expanduser().read_bytes()
    return parse_index(body)


def _index_value(value: Any) -> Any:
    """Normalize JSON the way JavaScript's JSON.parse does (1.0 -> 1)."""

    if isinstance(value, float) and value.is_integer():
        return int(value)
    if isinstance(value, list):
        return [_index_value(item) for item in value]
    if isinstance(value, dict):
        return {key: _index_value(item) for key, item in value.items()}
    return value


def _index_text(value: Any) -> str:
    """Python's str() for index fields, with integral floats normalized to
    the integer form JavaScript's JSON.parse produces (1.0 -> "1")."""

    return str(_index_value(value))


def parse_index(body: bytes) -> list[dict[str, Any]]:
    try:
        raw = json.loads(body.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise PluginError("the plugin index is not valid JSON") from exc
    if not isinstance(raw, dict) or raw.get("format") != "widgetry-plugin-index" or raw.get("version") != 1:
        raise PluginError("not a Widgetry plugin index")
    items = raw.get("plugins", [])
    if not isinstance(items, list):
        raise PluginError("not a Widgetry plugin index")
    result = []
    for item in items:
        if isinstance(item, dict) and isinstance(item.get("id"), str) and ID_RE.fullmatch(item["id"]) and \
                isinstance(item.get("manifest"), str) and re.match(r"^https?://", item["manifest"]):
            result.append({"id": item["id"], "name": _index_text(item.get("name", item["id"]))[:60],
                           "description": _index_text(item.get("description", ""))[:MAX_TEXT],
                           "manifest": item["manifest"],
                           "sha256": _index_text(item.get("sha256", ""))})
    return result


def update_source(source: str, index_url: str = INDEX_URL) -> str:
    """The fetch() argument that refreshes a plugin installed from `source`."""
    return source[len("index:"):] if source.startswith("index:") else source
