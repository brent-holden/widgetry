"""Render the golden view models with the Python renderer for the visual diff.

    python3 tests/render_goldens.py <js-manifest.json> <out-dir> [id ...]

tests/test_visual_diff.py runs this in a fresh process with a private
HOME/XDG environment, so Pango/fontconfig are initialized here and not in the
pytest process (where earlier tests may already have created the font map).
For every render listed in the JS manifest (tests/render_goldens.js) it builds
the Python model with tests/test_golden.py's oracle, draws it with
widgetry.render at the same (40,40) offset and writes
<out-dir>/<theme>/<id>.png plus manifest.json. Optional ids limit the run.

Art is never read from disk: fixture art paths (/tmp/art.png, photo and
radar paths) are host-dependent, and the JS harness supplies no art
surfaces, so both renderers draw their placeholders.
"""

from __future__ import annotations

import json
import math
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
for entry in (HERE.parent, HERE):
    if str(entry) not in sys.path:
        sys.path.insert(0, str(entry))

import cairo  # noqa: E402
import pytest  # noqa: E402

from widgetry import cards  # noqa: E402
from widgetry.model import Appearance  # noqa: E402
from widgetry.render import draw_card, measure, palette_for  # noqa: E402

from test_golden import INPUTS, python_model, python_widget  # noqa: E402

ART_LOADS = []


def _no_art(path, *args, **kwargs):
    ART_LOADS.append(path)
    return None


def main(argv: list[str]) -> int:
    js_manifest = json.loads(Path(argv[0]).read_text())
    out = Path(argv[1])
    only = set(argv[2:])
    cases = {case["id"]: case for case in json.loads(INPUTS.read_text())["cases"]}
    margin = js_manifest["margin"]
    renders = []
    patch = pytest.MonkeyPatch()
    patch.setattr(cards, "_load_art", _no_art)
    try:
        for render in js_manifest["renders"]:
            if only and render["id"] not in only:
                continue
            case = cases[render["base"]]
            font = None
            if render["font_family"] is not None or render["font_scale"] is not None:
                font = {"font_family": render["font_family"], "font_scale": render["font_scale"]}
            model = python_model(case, patch, font)
            colors = palette_for(python_widget(case, font),
                                 Appearance(theme=render["theme"], accent="blue", opacity=0.9))
            width = case["width"]
            height = measure(model, width, colors["font"])
            width_px = math.ceil(width + margin * 2)
            height_px = math.ceil(height + margin * 2)
            surface = cairo.ImageSurface(cairo.FORMAT_ARGB32, width_px, height_px)
            cr = cairo.Context(surface)
            cr.translate(margin, margin)
            drawn = draw_card(cr, model, width, colors)
            if abs(drawn - height) > 0.01:
                raise SystemExit(f"{render['id']}/{render['theme']}: measure {height} != draw {drawn}")
            surface.flush()
            path = out / render["file"]
            path.parent.mkdir(parents=True, exist_ok=True)
            surface.write_to_png(str(path))
            renders.append({**{key: render[key] for key in ("id", "base", "theme", "file")},
                            "width": width_px, "height": height_px, "card_height": height})
    finally:
        patch.undo()
    (out / "manifest.json").write_text(json.dumps(
        {"generator": "tests/render_goldens.py", "renders": renders, "art_loads": ART_LOADS},
        indent=2) + "\n")
    print(f"RENDER_GOLDENS_PY_OK {len(renders)} renders -> {out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
