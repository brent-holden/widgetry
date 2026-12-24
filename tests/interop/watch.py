"""Interop watcher: reads the config every 5 ms until STOP exists. Every read
must be valid JSON, and no widget's title counter may ever go backwards."""

import json
import sys
import time
from pathlib import Path

path, stop = Path(sys.argv[1]), Path(sys.argv[2])
last = {"wa": -1, "wb": -1, "wc": -1}
observations = 0
while not stop.exists():
    try:
        text = path.read_text(encoding="utf-8")
    except FileNotFoundError:
        print("config.json vanished", file=sys.stderr)
        sys.exit(1)
    data = json.loads(text)  # a torn write would fail here
    for widget in data["widgets"]:
        if widget["id"] in last:
            title = widget["title"]
            counter = int(title[1:]) if title[1:].isdigit() else -1
            if counter < last[widget["id"]]:
                print(f"{widget['id']} went backwards: {last[widget['id']]} -> {counter}", file=sys.stderr)
                sys.exit(1)
            last[widget["id"]] = counter
    observations += 1
    time.sleep(0.005)
print(json.dumps({"observations": observations, "last": last}))
