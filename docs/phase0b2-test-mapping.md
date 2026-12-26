# Phase 0b-2 test disposition map (D1c2)

Base: `main` @ `00924ab` plus batches D1a-D1c1. This document is the
file-by-file disposition required before the Python runtime can be deleted.

**Deletion is still blocked.** PARITY_PLAN.md N12/G-0b1 requires owner
real-session sign-off, which this run cannot obtain. `widgetry/`,
`pyproject.toml`, and every Python test listed below remain in place. The
JS oracles added in D1c2 make the eventual deletion a mechanical,
revertable commit.

## Frozen oracles (new in D1c2)

| Fixture / test | Source of truth | Regeneration |
|---|---|---|
| `tests/fixtures/config_corpus.json` | `tests/test_config_oracle.py` corpus. `valid` is the Python `Config.from_dict` verdict; `normalized` is a deterministic snapshot of the extension's lenient `normalizeConfig` (Python has no lenient normalizer). Only the starter's random UUIDs are canonicalized, to stable 12-hex ids that preserve digit-leading coverage; all other ids are literal. | `python3 tests/fixtures/make_config_corpus.py` (uses `tests/fixtures/normalize_config_corpus.js`; byte-for-byte deterministic). **After the Python deletion this fixture is frozen and must not be regenerated.** |
| `tests/js/config_corpus.test.js` | Runs all 112 corpus cases through `validateConfig` and `normalizeConfig` and compares both to the frozen expectations; also checks normalization idempotence and the starter ids' 12-hex lexical class. | n/a |
| `tests/fixtures/models.json` (unchanged) | Python `widgetry.render.view_model`, reduced through `model_contract.json` by `tests/test_golden.py`. | `python3 -m pytest tests/test_golden.py --regen-golden` while Python exists |
| `tests/js/golden.test.js` | Builds all 234 `model_inputs.json` cases with `tests/golden_models.js`, applies `model_contract.json`, and compares to `models.json`; also checks raw/golden key-set equality, case/type coverage, camelCase raw-model shape, and known-difference justification. | n/a |
| `tests/js/render.test.js` | JS renderer regression matrix: all 48 widget types in all 4 themes with non-blank output and Python's 90-300 height bounds, provider-rich states, palettes, high-contrast rendering, `measure == draw`, per-widget fonts, the gauge stray-line regression, the full 8-code x day/night weather-icon matrix, frosted-card backdrop pixels, and `levelColor`. Complements `font.test.js`, `scene.test.js`, `render_smoke.js`, and `cards_smoke.js`. | n/a |

`tests/js/runner.js` discovers `tests/js/*.test.js` automatically. The new
files run in the full runner and through `tests/test_js.py`, which
`tests/headless.sh` invokes with `TZ=America/New_York` and `LC_ALL=C.UTF-8`.
`tests/js/pixels.js` is a non-test helper (PNG/GdkPixbuf pixel inspection)
shared by `render.test.js` and `backdrop.test.js`. The full runner takes about
33 s locally; the new/extended suites add about 2 s.

## Python test files: port / freeze / retain / delete

"Delete later" means in the single revertable deletion commit after the
pre-deletion gate below is green and the owner sign-off exists. "Port" means
the JS target must contain the listed scenarios before that commit.

### Port to GJS tests, then delete

| Python file | JS destination / notes |
|---|---|
| `tests/test_approvals.py` | `tests/js/approvals.test.js` (including plugin-approval id cases) plus CLI plugin approval coverage in `tests/js/cli.test.js`. |
| `tests/test_backdrop.py` | `tests/js/backdrop.test.js`: full placement options, slideshow frames, frost size/colour/softening, async image loading (including unreadable images and solid colours), and `forMonitor` card mapping; `tests/js/art.test.js` covers decoded art surfaces. |
| `tests/test_cli.py` | `tests/js/cli.test.js` + `tests/cli/run.sh` (the latter still to be added for installed-layout end-to-end coverage). |
| `tests/test_extended.py` | `tests/js/providers.test.js`, `stats.test.js`, `scene.test.js`, `wind.test.js`, `radar.test.js`, `tests/cards_smoke.js` (retained runner: `tests/test_js.py`), and a new `tests/js/astro.test.js` for the sun/moon cases (astro.test.js still to be added). |
| `tests/test_gallery.py` | New `tests/js/gallery.test.js`; `tests/gallery_dump.js` is the existing JS dump to build on. Still to be added. |
| `tests/test_layouts.py` | `tests/js/layouts.test.js`. |
| `tests/test_model.py` | `tests/js/config.test.js` + `tests/js/store.test.js`; preset/limit/read-only/symlink cases must be present before deletion. |
| `tests/test_online.py` | `tests/js/online.test.js` + new `tests/js/sources.test.js` (parser fixtures under `tests/fixtures/sources/`; some coverage already lives in `online.test.js`/`weather.test.js`). |
| `tests/test_plugins.py` | `tests/js/plugins.test.js` + CLI plugin install/update/remove/approve coverage in `tests/js/cli.test.js`. |
| `tests/test_render.py` | `tests/js/scene.test.js`, `tests/render_smoke.js` (retained runner: `tests/test_js.py`), `tests/js/golden.test.js`, and `tests/js/render.test.js` (all types/themes, non-blank/height bounds, palettes, high contrast, gauge arc, weather icons, frost, `levelColor`, measure==draw). Placement/gravity and network-history cases are in `scene.test.js`; detailed font geometry is in `font.test.js`. |
| `tests/test_sources.py` | New `tests/js/sources.test.js` using `tests/fixtures/sources/*`; Open-Meteo parser wrappers also remain covered by `weather.test.js`/`online.test.js`. Still to be added. |
| `tests/test_stats.py` | `tests/js/stats.test.js` (including selected-interface cases). |
| `tests/test_template.py` | `tests/js/template.test.js` + `tests/js/conky.test.js`. |
| `tests/test_weather.py` | `tests/js/weather.test.js` + `tests/js/geocoding.test.js` (URL, parse, cache, units, offline) plus CLI weather coverage in `tests/js/cli.test.js` (`weather search`, `add --city` from the first city result, `weather show` through `WeatherService.current`, cache reuse, `--set` none handling). |
| `tests/test_store_interop.py` | Replace with a GJS/shell interop test using multiple GJS writers plus `tests/interop/watch.py`, asserting non-zero contention. `tests/interop/gjs_writer.js` stays; `py_editor.py` is replaced by a GJS editor-shaped writer (see below). |

### Freeze as fixtures / final parity run, then delete

| Python file | Frozen destination / notes |
|---|---|
| `tests/test_config_oracle.py` | `tests/fixtures/config_corpus.json` + `tests/js/config_corpus.test.js`. Keep the Python file until the final green parity run, then delete it. |
| `tests/test_golden.py` | `tests/fixtures/models.json` (unchanged) + `tests/js/golden.test.js`. Keep until the final green parity run, then delete it. |
| `tests/test_lib_parity.py` | Gravity/placement cases are in `scene.test.js`; `resolve_zone` in `zones.test.js`; geocoding/URL cases in `geocoding.test.js`/`weather.test.js`; source parser parity in `online.test.js`/`weather.test.js` (and `sources.test.js` when added). Delete after the final green parity run. |
| `tests/test_cli_parity.py` | Temporary Python/JS differential; delete with Python. Lasting CLI coverage is `cli.test.js` and `tests/cli/run.sh`. |
| `tests/test_layouts_parity.py` | Temporary Python/JS differential; delete with Python. Lasting coverage is `layouts.test.js`. |
| `tests/test_conky_parity.py` | Temporary Python/JS differential; delete with Python. Lasting coverage is `conky.test.js`. |
| `tests/test_scalar_fuzz.py` | Temporary differential fuzz for `_parse_scalar`; deterministic scalar/error cases are already in `cli.test.js`. Delete with Python. |
| `tests/test_visual_diff.py` + `tests/render_goldens.py` | Temporary Python-vs-Shell pixel oracle; run once more before deletion and keep `dist/visual-diff/report.json`. Lasting renderer coverage is `golden.test.js`, `render.test.js`, `render_smoke.js`, `cards_smoke.js` (both smoke scripts run by retained `test_js.py`), and the shell-harness screenshot. Both files import/run `widgetry` and go with Python. |
| `tests/fixtures/make_config_corpus.py` | **Delete with `tests/test_config_oracle.py`.** It imports `CORPUS` / `_python_ok` from the Python oracle, so the documented regeneration command cannot work after that deletion. `tests/fixtures/config_corpus.json` then becomes a frozen artifact and must not be regenerated. |
| `tests/fixtures/normalize_config_corpus.js` | Generator helper only; delete it alongside `make_config_corpus.py`. It has no `widgetry` import, but the fixture it refreshes is frozen at deletion. |

### Retain as packaging / pytest tooling (remove `widgetry` imports)

| Python file | Retained role and required edits |
|---|---|
| `tests/test_packaging.py` | **Keep, not constants-only.** Remove `widgetry.shell`, `widgetry.providers`, and `widgetry.stats` imports. Move `test_apt_and_pacman_parsers` / `test_system_updates_falls_through_missing_tools` to `providers.test.js` (parsers plus `systemUpdates` with an injected runner); move `test_extension_dirs_*` / `test_state_*` to `extension.test.js`/`launcher.test.js`. Keep stage/manifest/zip/version tests and the `manifest()` helper, reading `VERSION` and a literal UUID. |
| `tests/test_flatpak.py` | Keep only manifest-permission and script-syntax tests. Move `test_flatpak_installs_bundled_extension_without_downgrading` to `extension.test.js` and `test_shell_state_*` / `test_enable_uses_shell_dbus` to `launcher.test.js`/`extension.test.js`; remove the `widgetry.shell` import. |
| `tests/test_install.py` | Keep as installer tooling. It has no direct `widgetry` import; it keeps `from test_packaging import manifest` (the helper stays in `test_packaging.py`). Update expected install paths as the deletion lands. |
| `tests/test_metadata.py` | Keep as metadata/script-syntax tooling; replace `from widgetry import __version__` / `widgetry.model` constants with `VERSION` and literal `APP_ID`/`EXTENSION_UUID`. |
| `tests/test_web_installer.py` | Keep as `site/install.sh` tooling; it already uses literal UUID/constants and has no `widgetry` import. |
| `tests/test_isolation.py` | Keep as private-environment tooling; no `widgetry` import. |
| `tests/test_shell_harness.py` | Keep as the headless Shell harness driver; no `widgetry` import. |
| `tests/test_js.py` | Keep as the GJS runner driver; no `widgetry` import. It also runs `tests/render_smoke.js` and `tests/cards_smoke.js`, so both PNG smokes survive deletion of `test_render.py` / `test_extended.py`. |
| `tests/test_optionspec.py` | **Delete with Python.** Its JS-side coverage already exists in `tests/js/optionspec.test.js`; the Python `OPTION_SPEC` parity check is only meaningful while Python exists. |
| `tests/conftest.py` | Keep as pytest tooling (path setup). Drop the `--regen-golden` option when `test_golden.py` is deleted; the `config_file` fixture may remain for retained tests. |
| `tests/gtk_smoke.py` | **Delete.** Replaced by `tests/prefs/host_smoke.js` (real prefs host). |
| `tests/interop/watch.py` | Keep: generic JSON/torn-write watcher with no `widgetry` import; used by the GJS interop test. |
| `tests/interop/py_editor.py` | **Delete.** Replace with a GJS editor-shaped writer (load once, 50 saves, reload/re-apply on conflict) so contention coverage no longer imports `widgetry.model`. |
| `tests/fixtures/make_model_inputs.py` | Port to `tests/fixtures/make_model_inputs.js` (uses `lib/plugins.js` for plugin cases). Verify generated cases are structurally identical to the committed `model_inputs.json` (parsed JSON, not bytes, because of the float-format difference) and keep the committed fixture unchanged. Delete the Python generator after verification. |
| `tests/fixtures/make_plugin_index.py` | Port to `scripts/make-plugin-index.js`; verify it reproduces `plugins/index.json` (parsed JSON) before deleting the Python generator. |

## Files that still import `widgetry` (current tree)

Direct imports (`from widgetry` / `import widgetry`), from `git grep`:

- `tests/test_approvals.py`, `tests/test_backdrop.py`, `tests/test_cli.py`,
  `tests/test_cli_parity.py`, `tests/test_config_oracle.py`,
  `tests/test_conky_parity.py`, `tests/test_extended.py`,
  `tests/test_flatpak.py`, `tests/test_gallery.py`, `tests/test_golden.py`,
  `tests/test_layouts.py`, `tests/test_layouts_parity.py`,
  `tests/test_lib_parity.py`, `tests/test_metadata.py`, `tests/test_model.py`,
  `tests/test_online.py`, `tests/test_optionspec.py`,
  `tests/test_packaging.py`, `tests/test_plugins.py`, `tests/test_render.py`,
  `tests/test_scalar_fuzz.py`, `tests/test_sources.py`, `tests/test_stats.py`,
  `tests/test_store_interop.py`, `tests/test_template.py`,
  `tests/test_weather.py`, `tests/gtk_smoke.py`, `tests/render_goldens.py`,
  `tests/fixtures/make_model_inputs.py`,
  `tests/fixtures/make_plugin_index.py`, `tests/interop/py_editor.py`.
- `tests/test_visual_diff.py` has no in-process import but runs
  `tests/render_goldens.py`, which imports `widgetry`; both are deleted
  together.
- `tests/test_install.py` imports `test_packaging` (which imports
  `widgetry`), so the retained `manifest()` helper must be importable without
  `widgetry` before the deletion commit.
- `tests/fixtures/make_config_corpus.py` imports `test_config_oracle`, which
  imports `widgetry.model`; both files are deleted together. The deletion grep
  below includes imports of `test_config_oracle` so an orphaned generator
  cannot pass as clean.

No `widgetry` import remains in `tests/test_isolation.py`,
`tests/test_js.py`, `tests/test_shell_harness.py`,
`tests/test_web_installer.py`, `tests/conftest.py`, or
`tests/interop/watch.py`.

## Deletion gate (not passed)

Before `git rm -r widgetry` and the associated test deletions:

1. Owner real-session sign-off per N12/G-0b1 (external blocker).
2. Green: `tests/headless.sh`, `gjs -m tests/js/runner.js`,
   `tests/shell/run.sh`, `tests/prefs/host-env.sh`, CLI parity,
   layouts/Conky parity, store interop, package build/install tests, and
   `tests/ci-ubuntu.sh` in podman. Record results in
   `dist/phase0b2/REPORT.md`.
3. Explicitly run the **retained** pytest set so a missed import fails the
   gate, not the deletion commit:
   `tests/test_install.py tests/test_metadata.py tests/test_web_installer.py
   tests/test_isolation.py tests/test_shell_harness.py tests/test_js.py` plus
   the slimmed `test_packaging.py` / `test_flatpak.py`.
4. Confirm the frozen fixtures are unchanged:
   `git diff --exit-code -- tests/fixtures/models.json
   tests/fixtures/model_inputs.json tests/fixtures/model_contract.json`
   (`config_corpus.json` is regenerated, not hand-edited).
5. After the deletion commit, verify the code/test tree is clean (docs are
   historical and intentionally excluded):

   ```sh
   git grep -n -E "from widgetry|import widgetry|python3 -m widgetry|from test_config_oracle|import test_config_oracle" -- . ':!docs'
   ```

   Expected: no output. This covers `tests/fixtures/*.py` (including the
   corpus generator's indirect dependency on the Python oracle) and
   `tests/interop/*.py`.
6. Delete `pyproject.toml` in favour of `pytest.ini`, update
   `tests/headless.sh` to the retained set, and keep the deletion as one
   revertable commit (`git revert` restores Python).