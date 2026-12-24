"""Interop writer shaped like the Python editor: one ConfigStore loaded once,
50 times set widget wb's title to B<n> and save; on a conflict reload and
re-apply, as the editor's reload does."""

import json
import random
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from widgetry.model import ConfigBusy, ConfigConflict, ConfigStore  # noqa: E402

store = ConfigStore(sys.argv[1]).load()
stats = {"lock_waits": 0, "conflicts": 0, "stamp_retries": 0}
for n in range(50):
    while True:
        store.config.get("wb").title = f"B{n}"
        try:
            store.save()
            break
        except ConfigConflict:
            stats["conflicts"] += 1
            store.load()
        except ConfigBusy:
            stats["lock_waits"] += 1
    time.sleep(random.randint(0, 20) / 1000)
print(json.dumps(stats))
