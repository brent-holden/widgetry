"""Visual diff of the Python and Shell (GJS) card renderers.

tests/render_goldens.js renders every case in
tests/fixtures/model_inputs.json (plus a few per-widget font cases) with
lib/render.js; tests/render_goldens.py renders the same list with
widgetry.render using tests/test_golden.py's oracle models. Both run as fresh
subprocesses with the same minimal private environment (temporary HOME/XDG,
the golden TZ/LC_ALL, no host fontconfig variables), so Pango/fontconfig
state from earlier tests in this pytest process cannot leak in. This process
only compares PNG bytes; it never creates a Pango layout.

Both sides go through the same PNG write/read, then premultiplied ARGB bytes
are compared. Dimensions must match exactly. A render fails when

* mean absolute error over all channel bytes is greater than 0.5, or
* pixels whose largest channel delta exceeds 16 number more than
  max(10, 0.2% of pixels).

Art is hermetic: the Python helper stubs widgetry.cards._load_art and the JS
harness supplies no art surfaces, so both draw placeholders whatever exists
at the fixtures' art paths (/tmp/art.png, photo and radar paths).

Results go to dist/visual-diff/report.json; failures also get an amplified
js/<theme>/<id>.diff.png.
"""

from __future__ import annotations

import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

import pytest

cairo = pytest.importorskip("cairo")

# Mirrors tests/test_golden.py's constants without importing it (or
# widgetry): this process only compares PNGs.
PROJECT = Path(__file__).resolve().parents[1]
INPUTS = PROJECT / "tests" / "fixtures" / "model_inputs.json"
GOLDEN_ENV = {"TZ": "America/New_York", "LC_ALL": "C.UTF-8"}

# Test-only overrides for the deliberate-drift self-check (render with a
# temporary renderer copy into another directory). Honored only when
# WIDGETRY_VISUAL_DIFF_DRIFT=1, so a leftover export cannot redirect a
# normal run.
DRIFT = os.environ.get("WIDGETRY_VISUAL_DIFF_DRIFT") == "1"
OUT = Path(os.environ["WIDGETRY_VISUAL_DIFF_OUT"]) if DRIFT and os.environ.get(
    "WIDGETRY_VISUAL_DIFF_OUT") else PROJECT / "dist" / "visual-diff"
SCRIPT = Path(os.environ["WIDGETRY_VISUAL_DIFF_SCRIPT"]) if DRIFT and os.environ.get(
    "WIDGETRY_VISUAL_DIFF_SCRIPT") else PROJECT / "tests" / "render_goldens.js"
PY_SCRIPT = PROJECT / "tests" / "render_goldens.py"
JS_OUT = OUT / "js"
PY_OUT = OUT / "python"
REPORT = OUT / "report.json"
# Written first into every output directory this test creates; only a
# directory carrying it (complete or partial) is ever deleted.
MARKER = ".widgetry-visual-diff-output"

# Art paths the fixtures reference (tests/fixtures/make_model_inputs.py).
ART_CASES = ["now-playing-playing", "now-playing-paused-no-art"]
SHARED_ART = Path("/tmp/art.png")

# Thresholds from the plan, kept after calibration. Both renderers use the
# same Pango/Cairo, so identical output is the norm; the headroom absorbs
# Pango/FreeType version differences on other hosts.
MEAN_ABS_ERROR_MAX = 0.5
MAX_CHANNEL_DELTA = 16
MIN_BAD_PIXELS = 10
BAD_PIXEL_FRACTION = 0.002
CALIBRATION = {
    "date": "2026-12-25",
    "host": "Fedora 45, gjs 1.90.2, pycairo 1.28.0",
    "first_run": "52 of 482 renders failed: max mean_abs_error 0.1936, max bad_pixels 891. "
                 "Two real bugs, not noise: the Python gauge ring had no new_path() (a stray "
                 "line from the title to the ring on cpu/memory/disk/battery/temperature/gpu), "
                 "and the JS Now Playing buttons used pill() with radius 8 on a 22px box "
                 "(16px tall). The mean criterion alone would have passed every case; the "
                 "bad-pixel criterion caught both.",
    "after_fixes": "482 of 482 renders byte-identical (mean_abs_error 0, bad_pixels 0).",
    "decision": "Keep the planned thresholds; no case needs a looser tolerance.",
}


def _prepare_out(path: Path) -> None:
    if path.exists() or path.is_symlink():
        if not path.is_dir() or path.is_symlink():
            raise AssertionError(f"{path} is not a directory; refusing to replace it")
        if (path / MARKER).exists():
            shutil.rmtree(path)
        elif any(path.iterdir()):
            raise AssertionError(f"{path} lacks {MARKER}; refusing to delete it")
    path.mkdir(parents=True, exist_ok=True)
    (path / MARKER).write_text("created by tests/test_visual_diff.py\n")


def private_env(root: Path) -> dict[str, str]:
    """A fresh minimal environment: nothing from the host but PATH."""

    env = {"PATH": os.environ.get("PATH", "/usr/bin:/bin"), **GOLDEN_ENV,
           "PYTHONPATH": f"{PROJECT}{os.pathsep}{PROJECT / 'tests'}",
           "PYTHONDONTWRITEBYTECODE": "1",
           "WIDGETRY_NO_HOST_ACCESS": "1", "WIDGETRY_WEATHER_OFFLINE": "1"}
    for name, directory in (("HOME", "home"), ("XDG_CACHE_HOME", "cache"),
                            ("XDG_CONFIG_HOME", "config"), ("XDG_DATA_HOME", "data"),
                            ("XDG_STATE_HOME", "state"), ("XDG_RUNTIME_DIR", "runtime")):
        (root / directory).mkdir(parents=True, exist_ok=True)
        env[name] = str(root / directory)
    (root / "runtime").chmod(0o700)
    return env


@pytest.fixture(scope="module")
def env():
    root = Path(tempfile.mkdtemp(prefix="widgetry-visual-diff-env-"))
    try:
        yield private_env(root)
    finally:
        shutil.rmtree(root, ignore_errors=True)


def _run(argv, env, marker):
    result = subprocess.run(argv, cwd=PROJECT, env=env, capture_output=True, text=True,
                            timeout=300, check=False)
    assert result.returncode == 0, result.stderr
    assert marker in result.stdout, result.stdout + result.stderr
    return result


def render_python(env, out: Path, ids=(), manifest: Path | None = None) -> dict:
    _prepare_out(out)
    _run([sys.executable, "-I", str(PY_SCRIPT), str(manifest or JS_OUT / "manifest.json"),
          str(out), *ids], env, "RENDER_GOLDENS_PY_OK")
    return json.loads((out / "manifest.json").read_text())


@pytest.fixture(scope="module")
def renders(env):
    gjs = shutil.which("gjs")
    if gjs is None:
        pytest.skip("gjs is not installed")
    _prepare_out(OUT)
    _prepare_out(JS_OUT)
    _run([gjs, "-m", str(SCRIPT), str(INPUTS), str(JS_OUT)], env, "RENDER_GOLDENS_OK")
    js = json.loads((JS_OUT / "manifest.json").read_text())
    py = render_python(env, PY_OUT)
    return js, py


def _argb32(surface):
    """An ARGB32 copy of a PNG surface (create_from_png may pick RGB24)."""

    if surface.get_format() == cairo.FORMAT_ARGB32:
        return surface
    converted = cairo.ImageSurface(cairo.FORMAT_ARGB32, surface.get_width(), surface.get_height())
    cr = cairo.Context(converted)
    cr.set_source_surface(surface, 0, 0)
    cr.paint()
    return converted


def load_png(path: Path):
    return _argb32(cairo.ImageSurface.create_from_png(str(path)))


def _rows(surface):
    surface.flush()
    data = bytes(surface.get_data())
    stride = surface.get_stride()
    width = surface.get_width()
    return [data[y * stride:y * stride + width * 4] for y in range(surface.get_height())]


def compare(actual, expected) -> tuple[float, int]:
    """(mean_abs_error, pixels with a channel delta > 16) for two ARGB32 surfaces."""

    assert (actual.get_width(), actual.get_height()) == (expected.get_width(), expected.get_height())
    total = 0
    bad = 0
    for row_a, row_b in zip(_rows(actual), _rows(expected)):
        if row_a == row_b:
            continue
        diffs = [abs(a - b) for a, b in zip(row_a, row_b)]
        total += sum(diffs)
        bad += sum(1 for i in range(0, len(diffs), 4) if max(diffs[i:i + 4]) > MAX_CHANNEL_DELTA)
    pixels = actual.get_width() * actual.get_height()
    return total / (pixels * 4), bad


def write_amplified_diff(path: Path, actual, expected) -> None:
    """Write |actual - expected| amplified 8x, opaque, for a failing render."""

    width, height = actual.get_width(), actual.get_height()
    out = cairo.ImageSurface(cairo.FORMAT_ARGB32, width, height)
    stride = out.get_stride()
    buf = bytearray(stride * height)
    little = sys.byteorder == "little"
    for y, (row_a, row_b) in enumerate(zip(_rows(actual), _rows(expected))):
        for x in range(width):
            i = x * 4
            amp = [min(255, abs(row_a[i + c] - row_b[i + c]) * 8) for c in range(4)]
            offset = y * stride + i
            # Memory order is B,G,R,A on little-endian and A,R,G,B on big-endian.
            buf[offset:offset + 4] = bytes((amp[0], amp[1], amp[2], 255) if little
                                           else (255, amp[1], amp[2], amp[3]))
    out.get_data()[:] = bytes(buf)
    out.mark_dirty()
    out.write_to_png(str(path))


def diff_renders(js: dict, py: dict, py_root: Path):
    py_by_key = {(item["theme"], item["id"]): item for item in py["renders"]}
    results, failures = [], []
    for render in js["renders"]:
        key = (render["theme"], render["id"])
        if key not in py_by_key:
            continue
        mine = py_by_key[key]
        assert (mine["width"], mine["height"]) == (render["width"], render["height"]), (
            f"{render['id']}/{render['theme']}: Python {mine['width']}x{mine['height']} "
            f"!= JS {render['width']}x{render['height']}"
        )
        js_surface = load_png(JS_OUT / render["file"])
        py_surface = load_png(py_root / mine["file"])
        mean_abs_error, bad_pixels = compare(py_surface, js_surface)
        pixels = render["width"] * render["height"]
        bad_limit = max(MIN_BAD_PIXELS, BAD_PIXEL_FRACTION * pixels)
        passed = mean_abs_error <= MEAN_ABS_ERROR_MAX and bad_pixels <= bad_limit
        result = {
            "id": render["id"], "base": render["base"], "theme": render["theme"],
            "width": render["width"], "height": render["height"],
            "font_family": render["font_family"], "font_scale": render["font_scale"],
            "mean_abs_error": round(mean_abs_error, 6), "bad_pixels": bad_pixels,
            "bad_pixel_limit": round(bad_limit, 3), "passed": passed,
        }
        results.append(result)
        if not passed:
            failures.append(result)
            write_amplified_diff(JS_OUT / render["theme"] / f"{render['id']}.diff.png",
                                 py_surface, js_surface)
    return results, failures


def test_manifest_covers_every_case_and_font_variant(renders):
    js, py = renders
    cases = json.loads(INPUTS.read_text())["cases"]
    assert len(cases) == 234
    items = js["renders"]
    assert len(items) == (len(cases) + len(js["font_cases"])) * len(js["themes"])
    assert {item["base"] for item in items} == {case["id"] for case in cases}
    assert {item["theme"] for item in items} == {"dark", "light"}
    assert len({(item["theme"], item["id"]) for item in items}) == len(items)
    assert len(py["renders"]) == len(items)
    fonts = [item for item in items if item["font_family"] or item["font_scale"]]
    assert {item["id"] for item in fonts} == {case["id"] for case in js["font_cases"]}
    assert any(item["font_family"] and item["font_scale"] for item in fonts)
    assert any(item["font_family"] and not item["font_scale"] for item in fonts)
    assert any(item["font_scale"] and not item["font_family"] for item in fonts)


def test_visual_diff_matches_shell(renders):
    js, py = renders
    results, failures = diff_renders(js, py, PY_OUT)
    assert len(results) == len(js["renders"])
    report = {
        "generator": "tests/test_visual_diff.py",
        "thresholds": {
            "mean_abs_error_max": MEAN_ABS_ERROR_MAX,
            "max_channel_delta": MAX_CHANNEL_DELTA,
            "min_bad_pixels": MIN_BAD_PIXELS,
            "bad_pixel_fraction": BAD_PIXEL_FRACTION,
            "rule": "fail when mean_abs_error > mean_abs_error_max or "
                    "bad_pixels > max(min_bad_pixels, bad_pixel_fraction * pixels)",
        },
        "calibration": CALIBRATION,
        "renders": len(results),
        "failures": len(failures),
        "max_mean_abs_error": max(item["mean_abs_error"] for item in results),
        "max_bad_pixels": max(item["bad_pixels"] for item in results),
        "worst_by_mean_abs_error": sorted(results, key=lambda i: i["mean_abs_error"], reverse=True)[:10],
        "worst_by_bad_pixels": sorted(results, key=lambda i: i["bad_pixels"], reverse=True)[:10],
        "failed_renders": failures,
    }
    REPORT.write_text(json.dumps(report, indent=2, sort_keys=True) + "\n")
    assert not failures, (
        f"{len(failures)} of {len(results)} renders differ; "
        f"worst mean_abs_error={report['max_mean_abs_error']}, "
        f"worst bad_pixels={report['max_bad_pixels']}; see {REPORT} and *.diff.png"
    )


def test_art_paths_are_intercepted_not_read(renders):
    """Fixture art paths must never reach either renderer.

    No file is created: the Python helper's stub records each requested path
    and always returns None, so whether /tmp/art.png (or a photo/radar file)
    exists cannot affect the render. This asserts the stub really saw the
    fixture art request in the baseline run, and that the art cases still
    match the JS placeholder renders (which never get an art surface).
    """

    js, py = renders
    art_loads = py["art_loads"]
    # The stub saw every kind of fixture art request: Now Playing's shared
    # /tmp path, photo directory entries, and the radar cache image.
    assert str(SHARED_ART) in art_loads, art_loads
    assert any(path and path.startswith("/home/me/Pictures/") for path in art_loads), art_loads
    assert any(path and path.startswith("/home/me/.cache/widgetry/radar/")
               for path in art_loads), art_loads
    # Nothing outside the fixture paths was requested (and nothing was read).
    assert all(path is None or path.startswith(("/tmp/", "/home/me/"))
               for path in art_loads), art_loads
    art_renders = {"renders": [item for item in py["renders"] if item["id"] in ART_CASES]}
    results, failures = diff_renders(js, art_renders, PY_OUT)
    assert len(results) == len(ART_CASES) * 2
    assert not failures, failures


def _artefact_hashes(root: Path) -> dict[str, str]:
    return {str(path.relative_to(root)): hashlib.sha256(path.read_bytes()).hexdigest()
            for path in root.rglob("*")
            if path.is_file() and path.name != MARKER}


def test_render_output_is_deterministic(renders, env, tmp_path):
    """Two independent renders in the same private env are byte-identical."""

    gjs = shutil.which("gjs")
    if gjs is None:
        pytest.skip("gjs is not installed")
    js_again = tmp_path / "js"
    py_again = tmp_path / "python"
    _prepare_out(js_again)
    _run([gjs, "-m", str(SCRIPT), str(INPUTS), str(js_again)], env, "RENDER_GOLDENS_OK")
    render_python(env, py_again, manifest=js_again / "manifest.json")
    assert _artefact_hashes(js_again) == _artefact_hashes(JS_OUT)
    assert _artefact_hashes(py_again) == _artefact_hashes(PY_OUT)


HOSTILE_FONTS_CONF = """<?xml version="1.0"?>
<!DOCTYPE fontconfig SYSTEM "fonts.dtd">
<fontconfig>
  <match target="font">
    <edit name="antialias" mode="assign"><bool>false</bool></edit>
    <edit name="hinting" mode="assign"><bool>false</bool></edit>
  </match>
</fontconfig>
"""


def _pollute_fontconfig(root: Path, monkeypatch) -> Path:
    """Point this process's fontconfig/HOME at a hostile throwaway config."""

    home = root / "hostile-home"
    config = root / "hostile-config"
    home.mkdir(parents=True)
    config.mkdir(parents=True)
    fonts_conf = root / "fonts.conf"
    fonts_conf.write_text(HOSTILE_FONTS_CONF)
    for name, value in (("HOME", str(home)), ("XDG_CONFIG_HOME", str(config)),
                        ("FONTCONFIG_FILE", str(fonts_conf)),
                        ("FONTCONFIG_PATH", str(root)),
                        ("FONTCONFIG_SYSROOT", str(root))):
        monkeypatch.setenv(name, value)
    return fonts_conf


def test_private_env_drops_host_fontconfig(tmp_path, monkeypatch):
    _pollute_fontconfig(tmp_path, monkeypatch)
    env = private_env(tmp_path / "private")
    assert env["HOME"] == str(tmp_path / "private" / "home")
    assert env["XDG_CONFIG_HOME"] == str(tmp_path / "private" / "config")
    assert not {"FONTCONFIG_FILE", "FONTCONFIG_PATH", "FONTCONFIG_SYSROOT"} & set(env)


def test_subprocess_renders_ignore_parent_fontconfig(renders, tmp_path, monkeypatch):
    """A polluted parent env/Pango state cannot change either renderer.

    In the full suite this runs after other tests have created Pango layouts
    in this process; both renderers still run in fresh minimal-env
    subprocesses, so their bytes match the baseline renders.
    """

    gjs = shutil.which("gjs")
    if gjs is None:
        pytest.skip("gjs is not installed")
    _pollute_fontconfig(tmp_path, monkeypatch)
    env = private_env(tmp_path / "private")
    ids = ["cpu-data", "note-text", "clock-24h-date"]
    py_out = tmp_path / "python"
    manifest = render_python(env, py_out, ids=ids)
    assert {item["id"] for item in manifest["renders"]} == set(ids)
    assert len(manifest["renders"]) == len(ids) * 2
    for item in manifest["renders"]:
        assert (py_out / item["file"]).read_bytes() == (PY_OUT / item["file"]).read_bytes(), item["id"]
    js_out = tmp_path / "js"
    _prepare_out(js_out)
    _run([gjs, "-m", str(SCRIPT), str(INPUTS), str(js_out)], env, "RENDER_GOLDENS_OK")
    js_manifest = json.loads((js_out / "manifest.json").read_text())
    for item in js_manifest["renders"]:
        assert (js_out / item["file"]).read_bytes() == (JS_OUT / item["file"]).read_bytes(), item["id"]


def _import_constants(env: dict[str, str]) -> dict:
    code = (
        "import json, sys; "
        f"sys.path.insert(0, {str(PROJECT / 'tests')!r}); "
        "import test_visual_diff as m; "
        "print(json.dumps({'drift': m.DRIFT, 'out': str(m.OUT), "
        "'script': str(m.SCRIPT), 'py_script': str(m.PY_SCRIPT)}))"
    )
    result = subprocess.run([sys.executable, "-c", code], cwd=PROJECT, env=env,
                            capture_output=True, text=True, timeout=60, check=False)
    assert result.returncode == 0, result.stderr
    return json.loads(result.stdout)


def test_drift_env_hooks_require_opt_in(tmp_path):
    env = private_env(tmp_path / "env")
    redirected = tmp_path / "redirected"
    env.update(WIDGETRY_VISUAL_DIFF_OUT=str(redirected),
               WIDGETRY_VISUAL_DIFF_SCRIPT=str(redirected / "render_goldens.js"))
    assert _import_constants(env) == {
        "drift": False,
        "out": str(PROJECT / "dist" / "visual-diff"),
        "script": str(PROJECT / "tests" / "render_goldens.js"),
        "py_script": str(PROJECT / "tests" / "render_goldens.py"),
    }
    env["WIDGETRY_VISUAL_DIFF_DRIFT"] = "1"
    assert _import_constants(env) == {
        "drift": True,
        "out": str(redirected),
        "script": str(redirected / "render_goldens.js"),
        "py_script": str(PROJECT / "tests" / "render_goldens.py"),
    }


def test_prepare_out_only_replaces_marked_directories(tmp_path):
    plain_file = tmp_path / "file"
    plain_file.write_text("keep")
    with pytest.raises(AssertionError):
        _prepare_out(plain_file)
    assert plain_file.read_text() == "keep"

    real = tmp_path / "real"
    real.mkdir()
    (real / "keep").write_text("keep")
    directory_link = tmp_path / "directory-link"
    directory_link.symlink_to(real, target_is_directory=True)
    with pytest.raises(AssertionError):
        _prepare_out(directory_link)
    assert (real / "keep").exists()

    file_link = tmp_path / "file-link"
    file_link.symlink_to(plain_file)
    with pytest.raises(AssertionError):
        _prepare_out(file_link)
    assert plain_file.read_text() == "keep"

    unmarked = tmp_path / "unmarked"
    unmarked.mkdir()
    (unmarked / "manifest.json").write_text("{}")
    with pytest.raises(AssertionError):
        _prepare_out(unmarked)
    assert (unmarked / "manifest.json").exists()

    # An empty directory has nothing to lose: reuse it, then replace it once
    # it carries our marker (including a partial render).
    empty = tmp_path / "empty"
    empty.mkdir()
    _prepare_out(empty)
    assert (empty / MARKER).is_file()
    (empty / "partial.png").write_text("partial")
    _prepare_out(empty)
    assert not (empty / "partial.png").exists()
    assert (empty / MARKER).is_file()
