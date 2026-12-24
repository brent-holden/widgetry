"""Sharing layouts between computers.

A *bundle* is a versioned JSON file ("widgetry-layout", version 1) with the
appearance and the widgets of a layout. It never holds secrets (those live in
credentials.json), and options that only make sense on one computer (local
files and folders, approved commands) are left blank, so a shared file does
not reveal home folder names or carry a command to run.

``sync`` keeps a bundle in a shared folder (Syncthing, Nextcloud, a USB
stick…) in step with this computer's layout using a three-way merge against
the last synced state, which is kept in ~/.local/state/widgetry. Where a
widget sits (display, corner, position) and the local-only options stay per
computer; everything else follows whichever side changed it.
"""

from __future__ import annotations

import copy
import hashlib
import json
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from . import __version__
from .approvals import state_dir
from .model import (
    MAX_WIDGETS,
    Appearance,
    Config,
    ConfigUnavailable,
    SchemaError,
    ValidationError,
    Widget,
    atomic_write,
    default_options,
)

FORMAT = "widgetry-layout"
VERSION = 1
MAX_BUNDLE_BYTES = 1024 * 1024
SYNC_FILE = "widgetry-layout.json"

# Options that point at this computer: blanked in bundles, kept per computer
# by sync.
LOCAL_OPTIONS: dict[str, tuple[str, ...]] = {
    "command": ("argv",),
    "tasks": ("file",),
    "backup": ("file",),
    "photo": ("directory",),
}
PLACEMENT = ("monitor", "anchor", "x", "y")
LOCAL_APPEARANCE = ("scale",)  # follows each computer's displays


def _local_keys(widget_type: str) -> tuple[str, ...]:
    return LOCAL_OPTIONS.get(widget_type, ())


def _blank_locals(data: dict[str, Any]) -> dict[str, Any]:
    defaults = default_options(data["type"])
    for key in _local_keys(data["type"]):
        data["options"][key] = copy.deepcopy(defaults[key])
    return data


def export_bundle(config: Config) -> dict[str, Any]:
    """The layout as a shareable bundle."""
    return {
        "format": FORMAT,
        "version": VERSION,
        "generator": f"Widgetry {__version__}",
        "appearance": config.appearance.to_dict(),
        "widgets": [_blank_locals(widget.to_dict()) for widget in config.widgets],
    }


def dumps(bundle: dict[str, Any]) -> str:
    return json.dumps(bundle, indent=2, ensure_ascii=False) + "\n"


@dataclass
class Bundle:
    appearance: dict[str, Any]
    widgets: list[dict[str, Any]]


def parse_bundle(raw: Any) -> Bundle:
    """Checks a bundle and every widget in it; raises SchemaError."""
    if not isinstance(raw, dict) or raw.get("format") != FORMAT:
        raise SchemaError("not a Widgetry layout file")
    version = raw.get("version")
    if not isinstance(version, int) or isinstance(version, bool) or version < 1:
        raise SchemaError("layout version must be a positive integer")
    if version > VERSION:
        raise ConfigUnavailable(f"layout version {version} is newer than this Widgetry supports")
    appearance = Appearance.from_dict(raw.get("appearance", {})).to_dict()
    items = raw.get("widgets", [])
    if not isinstance(items, list):
        raise SchemaError("widgets must be a list")
    if len(items) > MAX_WIDGETS:
        raise SchemaError(f"a layout holds at most {MAX_WIDGETS} widgets")
    widgets = []
    for item in items:
        widget = Widget.from_dict(item).to_dict()
        widgets.append(_blank_locals(widget))
    ids = [widget["id"] for widget in widgets]
    if len(ids) != len(set(ids)):
        raise SchemaError("widget ids must be unique")
    return Bundle(appearance, widgets)


def read_bundle(path: Path | str) -> Bundle:
    path = Path(path)
    with path.open("rb") as handle:
        payload = handle.read(MAX_BUNDLE_BYTES + 1)
    if len(payload) > MAX_BUNDLE_BYTES:
        raise SchemaError("layout file is too large")
    try:
        raw = json.loads(payload.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise SchemaError(f"layout file is not valid JSON: {exc}") from exc
    return parse_bundle(raw)


def _fresh_id(taken: set[str]) -> str:
    while True:
        candidate = uuid.uuid4().hex[:12]
        if candidate not in taken:
            return candidate


def import_bundle(config: Config, bundle: Bundle, *, replace: bool = False) -> list[str]:
    """Adds the bundle's widgets to `config` (or replaces the layout and
    appearance with `replace`). Returns notes for the user."""
    notes: list[str] = []
    if replace:
        previous = {widget.id: widget for widget in config.widgets}
        widgets = []
        for data in bundle.widgets:
            data = copy.deepcopy(data)
            old = previous.get(data["id"])
            if old is not None and old.type == data["type"]:
                for key in _local_keys(data["type"]):
                    data["options"][key] = copy.deepcopy(old.options[key])
            widgets.append(Widget.from_dict(data))
        scale = config.appearance.scale
        config.appearance = Appearance.from_dict({**bundle.appearance, "scale": scale})
        config.widgets = widgets
    else:
        if len(config.widgets) + len(bundle.widgets) > MAX_WIDGETS:
            raise ValidationError(
                f"importing {len(bundle.widgets)} widget(s) would pass the limit of {MAX_WIDGETS}")
        taken = {widget.id for widget in config.widgets}
        imported = []
        for data in bundle.widgets:
            data = copy.deepcopy(data)
            if data["id"] in taken:
                data["id"] = _fresh_id(taken)
            taken.add(data["id"])
            imported.append(config.add(Widget.from_dict(data)))
    for widget in (config.widgets if replace else imported):
        if any(not widget.options.get(key) for key in _local_keys(widget.type)):
            notes.append(f"{widget.title} ({widget.id}) needs a local setting in Widgetry")
    return notes


# -- Sync ------------------------------------------------------------------

def _shared(data: dict[str, Any]) -> dict[str, Any]:
    """The parts of a widget that sync between computers."""
    result = {key: copy.deepcopy(value) for key, value in data.items()
              if key not in PLACEMENT and key != "options"}
    result["options"] = {key: copy.deepcopy(value) for key, value in data["options"].items()
                         if key not in _local_keys(data["type"])}
    return result


@dataclass
class SyncReport:
    added: list[str] = field(default_factory=list)      # from the shared file
    removed: list[str] = field(default_factory=list)    # removed elsewhere
    updated: list[str] = field(default_factory=list)    # changed elsewhere
    conflicts: list[str] = field(default_factory=list)  # changed on both sides
    skipped: list[str] = field(default_factory=list)    # over the widget limit
    sent: bool = False  # the shared file now has this computer's changes

    @property
    def changed(self) -> bool:
        return bool(self.added or self.removed or self.updated)

    def lines(self) -> list[str]:
        result = []
        for label, items in (("Added", self.added), ("Removed", self.removed),
                             ("Updated", self.updated), ("Changed on both sides", self.conflicts),
                             ("Skipped (widget limit)", self.skipped)):
            result.extend(f"{label}: {item}" for item in items)
        if self.sent:
            result.append("Shared this computer's changes")
        return result


_ABSENT = object()


def _merge_value(base: Any, local: Any, remote: Any, prefer: str) -> tuple[Any, bool, bool]:
    """Three-way merge of one value: (result, taken_from_remote, conflict)."""
    if local == remote:
        return local, False, False
    if base is not _ABSENT and local == base:
        return remote, True, False
    if base is not _ABSENT and remote == base:
        return local, False, False
    return (remote, True, True) if prefer == "remote" else (local, False, True)


def _merge_dict(base: dict | None, local: dict, remote: dict, prefer: str) -> tuple[dict, bool, bool]:
    keys = list(local) + [key for key in remote if key not in local]
    result, changed, conflict = {}, False, False
    for key in keys:
        value, from_remote, clash = _merge_value(
            base.get(key, _ABSENT) if base is not None else _ABSENT,
            local.get(key, _ABSENT), remote.get(key, _ABSENT), prefer)
        changed |= from_remote
        conflict |= clash
        if value is not _ABSENT:
            result[key] = value
    return result, changed, conflict


def _merge_widget(base: dict | None, local: dict, remote: dict, prefer: str) -> tuple[dict, bool, bool]:
    top_base = {k: v for k, v in base.items() if k != "options"} if base else None
    top, changed, conflict = _merge_dict(
        top_base, {k: v for k, v in local.items() if k != "options"},
        {k: v for k, v in remote.items() if k != "options"}, prefer)
    options, options_changed, options_conflict = _merge_dict(
        base["options"] if base else None, local["options"], remote["options"], prefer)
    top["options"] = options
    return top, changed or options_changed, conflict or options_conflict


def merge(config: Config, remote: Bundle | None, base: Bundle | None,
          prefer: str = "local") -> tuple[Config, SyncReport]:
    """Merges the shared file into this computer's layout. Returns the new
    layout (a copy) and what changed."""
    report = SyncReport()
    if remote is None:
        return Config.from_dict(config.to_dict()), report
    local_full = {widget.id: widget.to_dict() for widget in config.widgets}
    local = {key: _shared(value) for key, value in local_full.items()}
    theirs_full = {data["id"]: data for data in remote.widgets}
    theirs = {key: _shared(value) for key, value in theirs_full.items()}
    known = {data["id"]: _shared(data) for data in base.widgets} if base else {}

    def label(data: dict) -> str:
        return f"{data['title']} ({data['id']})"

    merged: list[dict[str, Any]] = []
    for widget_id, mine in local.items():
        full = local_full[widget_id]
        if widget_id not in theirs:
            if widget_id in known and mine == known[widget_id]:
                report.removed.append(label(full))
                continue
            merged.append(full)  # new here, or changed here after a removal elsewhere
            continue
        shared, changed, conflict = _merge_widget(known.get(widget_id), mine, theirs[widget_id], prefer)
        if shared.get("type") != full["type"]:
            # A widget id reused for another type: keep both.
            merged.append(full)
            continue
        result = {**shared, **{key: full[key] for key in PLACEMENT if key in full}}
        result["options"] = {**shared["options"],
                             **{key: full["options"][key] for key in _local_keys(full["type"])}}
        merged.append(result)
        if conflict:
            report.conflicts.append(label(result))
        if changed:
            report.updated.append(label(result))
    for widget_id, data in theirs_full.items():
        if widget_id in local:
            continue
        if widget_id in known and theirs[widget_id] == known[widget_id]:
            continue  # removed here; stays removed
        if len(merged) >= MAX_WIDGETS:
            report.skipped.append(label(data))
            continue
        merged.append(copy.deepcopy(data))
        report.added.append(label(data))

    mine_appearance = config.appearance.to_dict()
    shared_keys = [key for key in mine_appearance if key not in LOCAL_APPEARANCE]
    appearance, appearance_changed, appearance_conflict = _merge_dict(
        {key: base.appearance[key] for key in shared_keys} if base else None,
        {key: mine_appearance[key] for key in shared_keys},
        {key: remote.appearance[key] for key in shared_keys}, prefer)
    for key in LOCAL_APPEARANCE:
        appearance[key] = mine_appearance[key]
    if appearance_changed:
        report.updated.append("Appearance")
    if appearance_conflict:
        report.conflicts.append("Appearance")

    result = Config.from_dict({"schema_version": config.to_dict()["schema_version"],
                               "appearance": appearance, "widgets": merged})
    return result, report


def _shared_state(bundle: dict[str, Any]) -> Any:
    appearance = {k: v for k, v in bundle["appearance"].items() if k not in LOCAL_APPEARANCE}
    return appearance, [_shared(widget) for widget in bundle["widgets"]]


def base_path(directory: Path | str, config_file: Path | str | None = None) -> Path:
    """Where the last synced state for this folder and configuration is kept."""
    key = str(Path(directory).expanduser().resolve())
    if config_file is not None:
        key += "\0" + str(Path(config_file).expanduser().resolve())
    digest = hashlib.sha256(key.encode()).hexdigest()[:16]
    return state_dir() / f"sync-base-{digest}.json"


def _read_optional(path: Path) -> Bundle | None:
    try:
        return read_bundle(path)
    except FileNotFoundError:
        return None


def sync(config: Config, directory: Path | str, *, prefer: str = "local",
         dry_run: bool = False, config_file: Path | str | None = None) -> tuple[Config, SyncReport]:
    """Merges the shared folder's layout with `config`, then writes the
    result back to the folder and remembers it as the new base. The caller
    saves the returned layout."""
    directory = Path(directory).expanduser()
    if not directory.is_dir():
        raise ValidationError(f"not a folder: {directory}")
    shared_path = directory / SYNC_FILE
    remote = _read_optional(shared_path)
    base_file = base_path(directory, config_file)
    base = _read_optional(base_file)
    merged, report = merge(config, remote, base, prefer)
    shared = export_bundle(merged)
    report.sent = remote is None or _shared_state(shared) != _shared_state(
        {"appearance": remote.appearance, "widgets": remote.widgets})
    if not dry_run:
        payload = dumps(shared).encode("utf-8")
        atomic_write(shared_path, payload, mode=0o644)
        atomic_write(base_file, payload, mode=0o600)
    return merged, report
