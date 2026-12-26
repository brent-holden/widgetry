#!/usr/bin/env python3
"""Freeze tests/test_config_oracle.py's corpus and its expected verdicts.

    python3 tests/fixtures/make_config_corpus.py [OUTPUT.json]

Default output: tests/fixtures/config_corpus.json.

``valid`` is the Python oracle's strict accept/reject verdict
(``Config.from_dict``), which is what tests/js/config_corpus.test.js checks
``validateConfig`` against. ``normalized`` is a deterministic snapshot of the
extension's lenient ``normalizeConfig`` (captured through
``normalize_config_corpus.js``); Python has no lenient normalizer, so that half
is JS-derived regression data rather than an oracle.

The output is deterministic: the corpus order and JSON formatting are fixed,
no timestamps or tool versions are recorded, and the random UUIDs that
``default_config()`` gives the starter widgets are canonicalized to stable
12-digit lowercase hex ids. Re-running the command reproduces the committed
file byte-for-byte. Only the ``starter`` entry is canonicalized; literal ids
in every other corpus case are preserved exactly.
"""

from __future__ import annotations

import copy
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile

PROJECT = Path(__file__).resolve().parents[2]
TESTS = PROJECT / "tests"
sys.path.insert(0, str(PROJECT))
sys.path.insert(0, str(TESTS))

from test_config_oracle import CORPUS, _python_ok  # noqa: E402

NORMALIZER = TESTS / "fixtures" / "normalize_config_corpus.js"
DEFAULT_OUTPUT = TESTS / "fixtures" / "config_corpus.json"
RANDOM_ID = re.compile(r"^[0-9a-f]{12}$")


def canonicalize_starter(raw: object) -> object:
    """Replace the starter's random UUIDs with stable 12-hex ids.

    ``default_config()`` calls ``Widget.create``, which uses ``uuid4`` for the
    three starter ids. They are 12 lowercase hex characters and may start with
    a digit, so the replacements stay in that lexical class (for example
    ``000000000000``) rather than becoming letter-prefixed ids. Duplicate ids
    would be preserved, and the verdict is asserted unchanged.
    """

    raw = copy.deepcopy(raw)
    if not isinstance(raw, dict) or not isinstance(raw.get("widgets"), list):
        return raw
    replacements: dict[str, str] = {}
    for widget in raw["widgets"]:
        if not isinstance(widget, dict):
            continue
        old = widget.get("id")
        if not isinstance(old, str) or not RANDOM_ID.match(old):
            continue
        if old not in replacements:
            replacements[old] = f"{len(replacements):012x}"
        widget["id"] = replacements[old]
    return raw


def normalized_snapshots(raw_cases: list[object]) -> list[object]:
    gjs = shutil.which("gjs")
    if gjs is None:
        raise SystemExit("gjs is required to freeze normalizeConfig expectations")
    with tempfile.TemporaryDirectory(prefix="widgetry-corpus-") as work:
        source = Path(work) / "corpus.json"
        source.write_text(json.dumps(raw_cases, ensure_ascii=True), encoding="utf-8")
        result = subprocess.run(
            [gjs, "-m", str(NORMALIZER), str(source)],
            cwd=PROJECT,
            env={**os.environ, "TZ": "America/New_York", "LC_ALL": "C.UTF-8"},
            capture_output=True,
            text=True,
            timeout=120,
            check=False,
        )
    if result.returncode != 0:
        raise SystemExit(f"normalize_config_corpus.js failed:\n{result.stderr}")
    return json.loads(result.stdout)


def main() -> None:
    output = Path(sys.argv[1]) if len(sys.argv) > 1 else DEFAULT_OUTPUT
    raw_cases = [
        canonicalize_starter(raw) if name == "starter" else copy.deepcopy(raw)
        for name, raw in CORPUS
    ]
    # Canonicalization must not change the oracle's verdict.
    for (name, original), canonical in zip(CORPUS, raw_cases, strict=True):
        assert _python_ok(original) == _python_ok(canonical), name
    normalized = normalized_snapshots(raw_cases)
    assert len(normalized) == len(CORPUS)
    cases = [
        {
            "name": name,
            "config": raw,
            "valid": _python_ok(raw),
            "normalized": snapshot,
        }
        for (name, _), raw, snapshot in zip(CORPUS, raw_cases, normalized, strict=True)
    ]
    payload = {
        "comment": (
            "Frozen from tests/test_config_oracle.py by "
            "tests/fixtures/make_config_corpus.py. 'valid' is the Python "
            "Config.from_dict verdict; 'normalized' is the lenient "
            "lib/config.js snapshot. Only the starter's random UUIDs are "
            "canonicalized (to stable 12-hex ids). Regenerate while the "
            "Python oracle exists with: python3 "
            "tests/fixtures/make_config_corpus.py; after its deletion this "
            "file is frozen."
        ),
        "cases": cases,
    }
    output.write_text(
        json.dumps(payload, indent=1, ensure_ascii=True) + "\n", encoding="utf-8"
    )
    accepted = sum(1 for case in cases if case["valid"])
    print(f"{len(cases)} cases ({accepted} accepted, {len(cases) - accepted} rejected) -> {output}")


if __name__ == "__main__":
    main()