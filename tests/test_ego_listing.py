"""EGO listing/metadata/dead-export checks for Item 2 (Asana 1221830469010465).

Submission itself is externally blocked (EGO account + human review); these
tests pin the locally prepared artefacts so they cannot silently drift.
"""
from __future__ import annotations

import json
import re
from pathlib import Path

PROJECT = Path(__file__).resolve().parents[1]
EXTENSION = PROJECT / "gnome-extension"
LISTING = PROJECT / "docs" / "ego-listing.md"


def _listing_text() -> str:
    return LISTING.read_text(encoding="utf-8")


def _flat(text: str) -> str:
    return re.sub(r"\s+", " ", text)


def test_ego_listing_exists_and_matches_metadata():
    assert LISTING.is_file(), "docs/ego-listing.md is missing"
    text = _listing_text()
    flat = _flat(text)
    metadata = json.loads((EXTENSION / "metadata.json").read_text(encoding="utf-8"))
    version = (PROJECT / "VERSION").read_text(encoding="utf-8").strip()

    assert metadata["version-name"] == version == "0.9.0"
    assert f'`version-name` "{version}"' in flat
    assert f"`version` {metadata['version']}" in flat
    assert f"`shell-version` {min(map(int, metadata['shell-version']))}-"
    f"{max(map(int, metadata['shell-version']))}" in flat
    assert metadata["uuid"] in flat
    # The short description in the listing must be the exact metadata text.
    assert _flat(metadata["description"]) in flat
    assert "scripts/make-zip.sh" in flat
    assert "test_extension_zip_allow_list" in flat


def test_ego_listing_discloses_network_commands_and_storage():
    flat = _flat(_listing_text())
    # Weather/location, connectivity probe, package caches, approved commands.
    for phrase in (
        "Open-Meteo", "coordinates", "4 decimals", "15 minutes",
        "ping", "1.1.1.1", "package caches", "Approved commands",
        "HMAC", "1 MiB", "no shell", "Clipboard", "0600",
        "credentials.json", "$XDG_RUNTIME_DIR", "IMAP",
    ):
        assert phrase.casefold() in flat.casefold(), phrase
    # Fixed third parties named by the code review (not just "user configured").
    for phrase in (
        "Yahoo Finance", "ESPN", "wheretheiss.at", "NOAA", "MBTA", "TfL",
        "Transitous", "Ship24", "Fedora Magazine", "RainViewer", "NASA GIBS",
    ):
        assert phrase.casefold() in flat.casefold(), phrase


def test_ego_listing_has_review_checklist_and_external_blockers():
    flat = _flat(_listing_text())
    for phrase in (
        "docs/PARITY_PLAN.md 4.10", "_backgroundGroup", "dateMenu._eventSource",
        "disable()", "No schemas", "No session modes", "AI-generated",
        "Executor", "No-commands zip", "settings-schema",
        "extensions.gnome.org", "What remains blocked",
    ):
        assert phrase.casefold() in flat.casefold(), phrase


def test_removed_dead_exports_are_gone_and_unreferenced():
    # These were deleted as EGO dead-code cleanup; the GJS runner and
    # tests/js/ego-prep.test.js prove the modules still import without them.
    removed = {
        "lib/scene.js": ["isAnchor"],
        "lib/sources.js": ["SYMBOL_RE", "TEAM_RE", "STOP_RE", "ENTITY_RE"],
    }
    for relative, symbols in removed.items():
        text = (EXTENSION / relative).read_text(encoding="utf-8")
        for symbol in symbols:
            assert not re.search(rf"\b{symbol}\b", text), f"{relative} still has {symbol}"
    # ANCHORS was a private constant in scene.js (the other ANCHORS constants
    # in config/forms/cli are unrelated and intentionally remain).
    scene = (EXTENSION / "lib" / "scene.js").read_text(encoding="utf-8")
    assert not re.search(r"\bANCHORS\b", scene)
    assert "export function nearestAnchor" in scene

    # No JS consumer may reference the removed names. The regression test
    # itself names them in order to assert their absence.
    regression = PROJECT / "tests" / "js" / "ego-prep.test.js"
    for root in (EXTENSION, PROJECT / "cli", PROJECT / "tests"):
        for path in root.rglob("*.js"):
            if path == regression:
                continue
            text = path.read_text(encoding="utf-8")
            for symbol in ("isAnchor", "SYMBOL_RE", "TEAM_RE", "STOP_RE", "ENTITY_RE"):
                assert not re.search(rf"\b{symbol}\b", text), f"{path} references {symbol}"