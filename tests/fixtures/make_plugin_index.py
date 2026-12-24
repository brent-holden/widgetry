"""Writes plugins/index.json from plugins/*/manifest.json."""

import hashlib
import json
import sys
from pathlib import Path

PROJECT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(PROJECT))

from widgetry.plugins import parse_manifest  # noqa: E402

entries = []
for folder in sorted((PROJECT / "plugins").iterdir()):
    path = folder / "manifest.json"
    if not path.is_file():
        continue
    payload = path.read_bytes()
    manifest = parse_manifest(payload)
    assert manifest["id"] == folder.name, folder
    entries.append({
        "id": manifest["id"], "name": manifest["name"], "description": manifest["description"],
        "manifest": f"https://raw.githubusercontent.com/brent-holden/widgetry/main/plugins/{folder.name}/manifest.json",
        "sha256": hashlib.sha256(payload).hexdigest(),
    })
(PROJECT / "plugins" / "index.json").write_text(
    json.dumps({"format": "widgetry-plugin-index", "version": 1, "plugins": entries}, indent=2) + "\n")
print(f"{len(entries)} plugins")
