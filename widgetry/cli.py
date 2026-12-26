"""Command-line interface for Widgetry's configuration and statistics."""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
from pathlib import Path
from typing import Any, Sequence

from . import __version__
from .model import (
    ANCHORS,
    APP_NAME,
    PRESETS,
    WIDGET_TYPES,
    ConfigBusy,
    ConfigError,
    default_options,
    ConfigStore,
    config_lock,
    ConfigUnavailable,
    ValidationError,
    Widget,
    atomic_write,
    config_path,
)
from .stats import StatsCollector, snapshot_text


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="widgetry",
        description="Friendly desktop widgets for Fedora and GNOME.",
    )
    parser.add_argument("--config", metavar="PATH", help="use a specific config file")
    parser.add_argument(
        "--json", action="store_true", dest="json_global", help="emit JSON"
    )
    parser.add_argument(
        "--version", action="version", version=f"{APP_NAME} {__version__}"
    )
    subparsers = parser.add_subparsers(dest="command", metavar="COMMAND")

    subparsers.add_parser("gui", help="open the visual editor (default)")

    list_parser = subparsers.add_parser("list", help="list configured widgets")
    list_parser.add_argument(
        "--json", action="store_true", dest="json_local", help="emit JSON"
    )

    add_parser = subparsers.add_parser("add", help="add a widget")
    add_parser.add_argument("type", choices=tuple(WIDGET_TYPES))
    add_parser.add_argument("--title")
    add_parser.add_argument("--monitor", type=int, default=0)
    add_parser.add_argument("--anchor", choices=ANCHORS, default="top-right")
    add_parser.add_argument("--x", type=int, default=32)
    add_parser.add_argument("--y", type=int, default=32)
    add_parser.add_argument("--width", type=int, default=250)
    add_parser.add_argument(
        "--city", help="weather only: look up this city with Open-Meteo"
    )
    add_parser.add_argument(
        "--arg", action="append", default=[],
        help="command only: one argument (repeat for each argument)",
    )

    remove_parser = subparsers.add_parser("remove", help="remove a widget by id")
    remove_parser.add_argument("id")

    set_parser = subparsers.add_parser(
        "set", help="change title, placement, refresh, enabled, or option.NAME"
    )
    set_parser.add_argument("id")
    set_parser.add_argument("key")
    set_parser.add_argument("value")

    move_parser = subparsers.add_parser("move", help="move a widget in the list")
    move_parser.add_argument("id")
    move_parser.add_argument("direction", choices=("up", "down"))

    preset_parser = subparsers.add_parser("preset", help="apply a ready-made layout")
    preset_parser.add_argument("name", choices=PRESETS)
    preset_parser.add_argument(
        "--replace", action="store_true", help="replace existing widgets"
    )

    snapshot_parser = subparsers.add_parser(
        "snapshot", help="show live system statistics"
    )
    snapshot_parser.add_argument(
        "types",
        nargs="*",
        choices=("cpu", "memory", "disk", "network", "battery", "temperature", "uptime", "system"),
    )
    snapshot_parser.add_argument(
        "--interval", type=float, default=0.25, help="sampling interval (default: 0.25)"
    )
    snapshot_parser.add_argument(
        "--json", action="store_true", dest="json_local", help="emit JSON"
    )

    weather_parser = subparsers.add_parser("weather", help="weather lookups")
    weather_commands = weather_parser.add_subparsers(dest="weather_command", metavar="ACTION")
    weather_commands.required = True
    search_parser = weather_commands.add_parser("search", help="find a city")
    search_parser.add_argument("query")
    search_parser.add_argument("--json", action="store_true", dest="json_local")
    show_parser = weather_commands.add_parser("show", help="current weather for a widget")
    show_parser.add_argument("id")
    show_parser.add_argument("--json", action="store_true", dest="json_local")

    approve_parser = subparsers.add_parser(
        "approve", help="approve a Command widget's exact argument list"
    )
    approve_parser.add_argument("id")

    subparsers.add_parser("validate", help="validate the configuration")
    subparsers.add_parser("path", help="print the configuration path")

    export_parser = subparsers.add_parser(
        "export", help="write the layout to a shareable file (no secrets or local paths)"
    )
    export_parser.add_argument("file", nargs="?", default="-", help="output file, or - for standard output")
    layout_parser = subparsers.add_parser("import", help="add the widgets from a layout file")
    layout_parser.add_argument("file", help="a file written by 'widgetry export'")
    layout_parser.add_argument(
        "--replace", action="store_true",
        help="replace the whole layout and appearance instead of adding widgets",
    )
    sync_parser = subparsers.add_parser(
        "sync", help="sync the layout through a shared folder (Syncthing, Nextcloud, ...)"
    )
    sync_parser.add_argument("folder", help="a folder every computer can read and write")
    sync_parser.add_argument(
        "--prefer", choices=("local", "remote"), default="local",
        help="which side wins when a setting changed on both (default: local)",
    )
    sync_parser.add_argument("--dry-run", action="store_true", help="show what would change")

    plugin_parser = subparsers.add_parser("plugin", help="install and manage community widgets")
    plugin_commands = plugin_parser.add_subparsers(dest="plugin_command", required=True)
    plugin_commands.add_parser("list", help="list installed plugins")
    available_parser = plugin_commands.add_parser("available", help="list plugins in the community index")
    available_parser.add_argument("--index", default=None, help="another index file or address")
    install_parser = plugin_commands.add_parser(
        "install", help="install a plugin from the index, a manifest file or folder, or an address")
    install_parser.add_argument("source", help="a plugin name from the index, a path, or an http(s) address")
    install_parser.add_argument("--yes", action="store_true", help="accept the permissions without asking")
    install_parser.add_argument("--index", default=None, help="another index file or address")
    update_parser = plugin_commands.add_parser("update", help="update installed plugins from where they came from")
    update_parser.add_argument("ids", nargs="*", help="plugins to update (default: all)")
    update_parser.add_argument("--yes", action="store_true", help="accept changed permissions without asking")
    update_parser.add_argument("--index", default=None, help="another index file or address")
    plugin_remove = plugin_commands.add_parser("remove", help="remove a plugin")
    plugin_remove.add_argument("id")
    plugin_approve = plugin_commands.add_parser(
        "approve", help="approve an API 2 plugin's exact command")
    plugin_approve.add_argument("id")

    import_parser = subparsers.add_parser(
        "import-conky", help="import a Conky configuration as a Template widget"
    )
    import_parser.add_argument("file", help="path to a Conky configuration")
    import_parser.add_argument(
        "--dry-run", action="store_true", help="show the parsed template without saving"
    )
    return parser


def _store(args: argparse.Namespace) -> ConfigStore:
    # Scripts should start from an empty layout, not the editor's starter
    # preset.  Adding one widget should not unexpectedly create four.
    return ConfigStore(args.config, use_starter=False).load()


def _json_requested(args: argparse.Namespace) -> bool:
    return bool(
        getattr(args, "json_global", False) or getattr(args, "json_local", False)
    )


def _load_for_write(args: argparse.Namespace) -> ConfigStore:
    store = _store(args)
    if store.load_error is not None:
        raise ConfigUnavailable(
            f"configuration is read-only: {store.load_error}"
        )
    return store


def _print_widget(widget: Widget) -> None:
    state = "on" if widget.enabled else "off"
    print(
        f"{widget.id}\t{widget.type}\t{state}\t{widget.anchor}\t"
        f"+{widget.x}+{widget.y}\t{widget.title}"
    )


def _parse_scalar(current: Any, value: str) -> Any:
    if current is None:  # optional numbers such as weather coordinates
        if value.lower() in ("", "none", "null"):
            return None
        try:
            return float(value)
        except ValueError as exc:
            raise ValidationError(f"expected a number or 'none', got {value!r}") from exc
    if isinstance(current, bool):
        lowered = value.lower()
        if lowered in ("1", "true", "yes", "on"):
            return True
        if lowered in ("0", "false", "no", "off"):
            return False
        raise ValidationError(f"expected true or false, got {value!r}")
    if isinstance(current, int) and not isinstance(current, bool):
        try:
            return int(value)
        except ValueError as exc:
            raise ValidationError(f"expected an integer, got {value!r}") from exc
    if isinstance(current, float):
        try:
            return float(value)
        except ValueError as exc:
            raise ValidationError(f"expected a number, got {value!r}") from exc
    return value


def _command_list(args: argparse.Namespace) -> int:
    store = _store(args)
    if store.load_error is not None:
        raise store.load_error
    if _json_requested(args):
        print(json.dumps(store.config.to_dict(), indent=2, ensure_ascii=False))
    elif not store.config.widgets:
        print("No widgets configured. Run: widgetry preset starter")
    else:
        for widget in store.config.widgets:
            _print_widget(widget)
    return 0


def _resolve_city(args: argparse.Namespace) -> None:
    """Look up --city before the configuration is locked, so the network
    request never holds up other Widgetry writers (prefs, the editor)."""

    args.place = None
    if not getattr(args, "city", None):
        return
    if args.type != "weather":
        raise ValidationError("--city only applies to weather widgets")
    from .weather import WeatherError, search

    try:
        places = search(args.city)
    except WeatherError as exc:
        raise ValidationError(f"could not look up {args.city!r}: {exc}") from exc
    if not places:
        raise ValidationError(f"no place called {args.city!r} was found")
    args.place = places[0]


def _command_add(args: argparse.Namespace) -> int:
    store = _load_for_write(args)
    changes = {
        "monitor": args.monitor,
        "anchor": args.anchor,
        "x": args.x,
        "y": args.y,
        "width": args.width,
    }
    if args.title:
        changes["title"] = args.title
    place = getattr(args, "place", None)
    if place:
        options = default_options("weather")
        options.update(
            location=place["name"],
            latitude=round(place["latitude"], 4),
            longitude=round(place["longitude"], 4),
        )
        changes["options"] = options
        print(f"Using {place['label']}")
    if args.type == "command":
        if not args.arg:
            raise ValidationError("command widgets need at least one --arg")
        options = default_options("command")
        options["argv"] = args.arg
        changes["options"] = options
    widget = Widget.create(args.type, **changes)
    store.config.add(widget)
    store.save(locked=True)
    print(f"Added {widget.type} widget {widget.id}")
    return 0


def _command_remove(args: argparse.Namespace) -> int:
    store = _load_for_write(args)
    widget = store.config.resolve(args.id)
    store.config.remove(widget.id)
    store.save(locked=True)
    print(f"Removed {widget.title} ({widget.id})")
    return 0


def _command_set(args: argparse.Namespace) -> int:
    store = _load_for_write(args)
    widget = store.config.resolve(args.id)
    key = args.key
    if key.startswith("option."):
        option = key.split(".", 1)[1]
        if option not in widget.options:
            raise ValidationError(f"unknown option for {widget.type}: {option}")
        current = None if option in ("latitude", "longitude") else widget.options[option]
        widget.options[option] = _parse_scalar(current, args.value)
    elif key in ("title", "anchor"):
        setattr(widget, key, args.value)
    elif key in ("monitor", "x", "y", "width"):
        setattr(widget, key, _parse_scalar(1, args.value))
    elif key == "refresh":
        setattr(widget, key, _parse_scalar(1.0, args.value))
    elif key == "enabled":
        widget.enabled = _parse_scalar(True, args.value)
    else:
        raise ValidationError(
            "settable fields: title, monitor, anchor, x, y, width, refresh, "
            "enabled, option.NAME"
        )
    widget.validate()
    store.save(locked=True)
    print(f"Updated {widget.id}: {key} = {args.value}")
    return 0


def _command_move(args: argparse.Namespace) -> int:
    store = _load_for_write(args)
    widget = store.config.resolve(args.id)
    store.config.move(widget.id, -1 if args.direction == "up" else 1)
    store.save(locked=True)
    print(f"Moved {widget.title} {args.direction}")
    return 0


def _command_preset(args: argparse.Namespace) -> int:
    store = _load_for_write(args)
    if store.config.widgets and store.loaded_from_disk and not args.replace:
        raise ValidationError(
            "this replaces the current layout; rerun with --replace to confirm"
        )
    store.replace_with_preset(args.name, locked=True)
    print(f"Applied the {args.name} preset ({len(store.config.widgets)} widgets)")
    return 0


def _command_snapshot(args: argparse.Namespace) -> int:
    if not 0.05 <= args.interval <= 30.0:
        raise ValidationError("snapshot interval must be between 0.05 and 30 seconds")
    collector = StatsCollector()
    collector.snapshot()
    time.sleep(args.interval)
    payload = collector.snapshot()
    if args.types:
        payload = {name: payload[name] for name in args.types}
    if _json_requested(args):
        print(json.dumps(payload, indent=2, ensure_ascii=False))
    elif args.types:
        for name in args.types:
            print(f"{name}: {json.dumps(payload[name], ensure_ascii=False)}")
    else:
        print(snapshot_text(payload))
    return 0


def _command_weather(args: argparse.Namespace) -> int:
    from .weather import WeatherError, condition, current, resolve_units, search

    try:
        if args.weather_command == "search":
            places = search(args.query)
            if _json_requested(args):
                print(json.dumps(places, indent=2, ensure_ascii=False))
            elif not places:
                print(f"No place called {args.query!r} was found")
            else:
                for place in places:
                    print(f"{place['latitude']:.4f}\t{place['longitude']:.4f}\t{place['label']}")
            return 0
        store = _store(args)
        if store.load_error is not None:
            raise store.load_error
        widget = store.config.resolve(args.id)
        if widget.type != "weather":
            raise ValidationError(f"{widget.id} is a {widget.type} widget, not weather")
        options = widget.options
        if options["latitude"] is None:
            raise ValidationError("this weather widget has no city yet")
        units = resolve_units(options["units"])
        data = current(options["latitude"], options["longitude"], units)
    except WeatherError as exc:
        raise ValidationError(str(exc)) from exc
    if _json_requested(args):
        print(json.dumps(data, indent=2, ensure_ascii=False))
        return 0
    symbol = "°F" if units == "fahrenheit" else "°C"
    description = condition(data["code"])[0]
    print(f"{options['location']}: {data['temperature']:.0f}{symbol}, {description}")
    for day in data.get("daily", [])[1:4]:
        print(f"  {day['date']}: {condition(day['code'])[0]}, "
              f"{day['max']:.0f}{symbol} / {day['min']:.0f}{symbol}")
    if data.get("stale"):
        print("  (offline: showing the last saved reading)")
    return 0


def _command_import_conky(args: argparse.Namespace) -> int:
    from . import conky

    try:
        parsed = conky.parse_file(args.file)
    except OSError as exc:
        print(f"widgetry: could not read {args.file}: {exc}", file=sys.stderr)
        return 1
    if args.dry_run:
        print(parsed["template"])
        for warning in parsed["warnings"]:
            print(f"warning: {warning}", file=sys.stderr)
        return 0
    store = _load_for_write(args)
    widget = Widget.create(
        "template",
        title=Path(args.file).stem[:80] or "Conky",
        anchor=parsed["anchor"],
        x=parsed["x"],
        y=parsed["y"],
        width=parsed["width"],
        refresh=parsed["refresh"],
        options={"template": parsed["template"], "align": "left"},
    )
    store.config.add(widget)
    store.save(locked=True)
    print(f"Imported {widget.id} ({widget.title})")
    for warning in parsed["warnings"]:
        print(f"warning: {warning}", file=sys.stderr)
    return 0


def _command_approve(args: argparse.Namespace) -> int:
    from . import approvals

    store = _load_for_write(args)
    widget = store.config.resolve(args.id)
    if widget.type != "command":
        raise ValidationError(f"{widget.id} is a {widget.type} widget, not a command")
    argv = list(widget.options.get("argv") or [])
    if not argv:
        raise ValidationError("the command has no arguments")
    if not approvals.approve(widget.id, argv):
        raise ValidationError("could not save the approval")
    print(f"Approved {widget.id}: {' '.join(argv)}")
    return 0


def _command_validate(args: argparse.Namespace) -> int:
    store = _store(args)
    if store.load_error is not None:
        raise store.load_error
    print(
        f"Valid configuration: {len(store.config.widgets)} widget(s), "
        f"schema {store.config.to_dict()['schema_version']}"
    )
    return 0


def _forget_removed(before: set[str], config) -> None:
    """Removed widgets take their stored passwords and tokens with them."""
    from . import credentials

    for widget_id in before - {widget.id for widget in config.widgets}:
        try:
            credentials.forget(widget_id)
        except OSError:
            pass


def _confirm(question: str, assume_yes: bool) -> bool:
    if assume_yes:
        return True
    if not sys.stdin.isatty():
        raise ValidationError("rerun with --yes to accept these permissions")
    return input(f"{question} [y/N] ").strip().lower() in ("y", "yes")


def _review(manifest: dict[str, Any], heading: str) -> None:
    from .plugins import review_lines

    print(heading)
    for line in review_lines(manifest):
        print(f"  {line}")


def _command_plugin(args: argparse.Namespace) -> int:
    from . import plugins

    index = args.index if getattr(args, "index", None) else plugins.INDEX_URL
    try:
        if args.plugin_command == "list":
            items = plugins.installed()
            if not items:
                print("No plugins installed. See: widgetry plugin available")
            for item in items:
                manifest = item["manifest"]
                if manifest:
                    print(f"{item['id']}\t{manifest['version']}\t{manifest['name']}")
                else:
                    state = {"not-approved": "changed since it was reviewed; run widgetry plugin update",
                             "bad-reply": "invalid manifest"}.get(item["error"], item["error"])
                    print(f"{item['id']}\t-\t({state})")
            return 0
        if args.plugin_command == "available":
            for entry in plugins.read_index(index):
                print(f"{entry['id']}\t{entry['name']}\t{entry['description']}")
            return 0
        if args.plugin_command == "install":
            payload, origin = plugins.fetch(args.source, index)
            manifest = plugins.parse_manifest(payload)
            _review(manifest, f"Install {manifest['id']}?")
            if not _confirm("Install this plugin?", args.yes):
                print("Not installed")
                return 1
            plugins.install(payload, origin)
            print(f"Installed {manifest['name']}. Add it in Widgetry: Add Widget → Community Widget")
            return 0
        if args.plugin_command == "update":
            items = plugins.installed()
            wanted = set(args.ids) if args.ids else {item["id"] for item in items}
            unknown = wanted - {item["id"] for item in items}
            if unknown:
                raise plugins.PluginError(f"not installed: {', '.join(sorted(unknown))}")
            status = 0
            for item in items:
                if item["id"] not in wanted:
                    continue
                if not item["source"]:
                    print(f"{item['id']}: no source recorded; reinstall it")
                    status = 1
                    continue
                payload, origin = plugins.fetch(plugins.update_source(item["source"]), index)
                manifest = plugins.parse_manifest(payload)
                if manifest["id"] != item["id"]:
                    raise plugins.PluginError(f"{item['source']} is now a different plugin ({manifest['id']})")
                old = item["manifest"]
                current = plugins.manifest_path(item["id"]).read_bytes()
                if plugins.digest(payload) == plugins.digest(current) and old is not None:
                    print(f"{item['id']}: up to date ({manifest['version']})")
                    continue
                if old is None or plugins.permissions_changed(old, manifest):
                    _review(manifest, f"{item['id']} asks for different access:")
                    if not _confirm("Accept?", args.yes):
                        print(f"{item['id']}: not updated")
                        status = 1
                        continue
                plugins.install(payload, origin)
                print(f"{item['id']}: updated to {manifest['version']}")
            return status
        if args.plugin_command == "remove":
            plugins.remove(args.id)
            print(f"Removed {args.id}. Widgets that used it show 'Plugin not installed'.")
            return 0
        if args.plugin_command == "approve":
            from . import approvals

            manifest, error = plugins.load(args.id)
            if manifest is None:
                reason = {"no-plugin": "not installed",
                          "not-approved": "changed since it was reviewed; run widgetry plugin update",
                          "bad-reply": "invalid manifest"}.get(error, error)
                raise plugins.PluginError(f"{args.id}: {reason}")
            if manifest["source"]["type"] != "command":
                raise plugins.PluginError(f"{args.id} does not use a command source")
            argv = manifest["source"]["argv"]
            print("Warning: this command runs on this computer with your user permissions;")
            print("it can read your files and secrets and use the network.")
            if not approvals.approve(approvals.plugin_id(args.id), argv):
                raise plugins.PluginError("could not save the approval")
            print(f"Approved {args.id}: {plugins.format_argv(argv)}")
            return 0
    except plugins.PluginError as exc:
        print(f"widgetry: {exc}", file=sys.stderr)
        return 1
    return 2


def _command_export(args: argparse.Namespace) -> int:
    from .layouts import dumps, export_bundle

    store = _store(args)
    if store.load_error is not None:
        raise store.load_error
    text = dumps(export_bundle(store.config))
    if args.file == "-":
        sys.stdout.write(text)
    else:
        atomic_write(Path(args.file), text.encode("utf-8"), mode=0o644)
        print(f"Exported {len(store.config.widgets)} widget(s) to {args.file}")
    return 0


def _command_import_layout(args: argparse.Namespace) -> int:
    from .layouts import import_bundle, read_bundle

    bundle = read_bundle(args.file)
    store = _load_for_write(args)
    before = {widget.id for widget in store.config.widgets}
    notes = import_bundle(store.config, bundle, replace=args.replace)
    store.save(locked=True)
    _forget_removed(before, store.config)
    verb = "Replaced the layout with" if args.replace else "Imported"
    print(f"{verb} {len(bundle.widgets)} widget(s)")
    for note in notes:
        print(note)
    return 0


def _command_sync(args: argparse.Namespace) -> int:
    from .layouts import sync

    store = _load_for_write(args)
    merged, report = sync(store.config, args.folder, prefer=args.prefer, dry_run=args.dry_run,
                          config_file=args.config or config_path())
    if not args.dry_run and merged.to_dict() != store.config.to_dict():
        before = {widget.id for widget in store.config.widgets}
        store.config = merged
        store.save(locked=True)
        _forget_removed(before, merged)
    for line in report.lines():
        print(line)
    if not report.lines():
        print("Already in sync")
    elif args.dry_run:
        print("(dry run: nothing was changed)")
    return 0


def _desktop_config_path() -> Path:
    """Where the desktop extension reads, ignoring the CLI's overrides."""
    base = os.environ.get("XDG_CONFIG_HOME")
    return (Path(base) if base else Path.home() / ".config") / "widgetry" / "config.json"


def main(argv: Sequence[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    effective_path = Path(args.config) if args.config else config_path()
    desktop_path = _desktop_config_path()
    if effective_path != desktop_path:
        print(f"the desktop reads {desktop_path}", file=sys.stderr)
    try:
        if args.command == "path":
            print(args.config or config_path())
            return 0
        if args.command == "validate":
            return _command_validate(args)
        if args.command == "list":
            return _command_list(args)
        writers = {"add": _command_add, "remove": _command_remove, "set": _command_set,
                   "move": _command_move, "preset": _command_preset,
                   "import-conky": _command_import_conky, "approve": _command_approve,
                   "import": _command_import_layout, "sync": _command_sync}
        if args.command == "add":
            _resolve_city(args)  # network I/O, before the lock
        if args.command in writers:
            # Load, change and save under one lock, so no other Widgetry
            # writer (prefs, the editor, another CLI) can slip in between.
            with config_lock(args.config or config_path(), tool="python-cli"):
                return writers[args.command](args)
        if args.command == "export":
            return _command_export(args)
        if args.command == "plugin":
            return _command_plugin(args)
        if args.command == "snapshot":
            return _command_snapshot(args)
        if args.command == "weather":
            return _command_weather(args)
        if args.command == "gui":
            from .application import run_gui

            return run_gui(args.config)
        if args.command is None:
            from .application import run_gui

            return run_gui(args.config)
        parser.error(f"unknown command: {args.command}")
    except ConfigBusy as exc:
        print(f"widgetry: {exc}; another Widgetry window is saving, try again", file=sys.stderr)
        return 75  # EX_TEMPFAIL
    except ConfigError as exc:
        print(f"widgetry: {exc}", file=sys.stderr)
        return 1
    except OSError as exc:
        print(f"widgetry: {exc}", file=sys.stderr)
        return 1
    return 2