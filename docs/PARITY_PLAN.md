# Widgetry: extension-first migration and parity plan

Status: proposal, revision 2 (after `docs/PARITY_PLAN_REVIEW.md`). Written
against commit `4ca2210` (Widgetry 0.3.1). File and line references point at
that commit.

| Phase | What | When |
|---|---|---|
| **0a** | Extension core: module split, JS config normalization, golden models from Python, main-loop work, correct `disable()`, headless Shell harness, EGO zip | **This session** |
| 0b | Preferences window replaces the Python editor. GJS CLI, packaging and launcher. Python retired. | Later session(s) |
| 1 | Command widget (Conky `exec` family) | After 0b, plus a containment spike |
| M2–M5 | Interactivity, templates and `.conkyrc` import, stacks and sizes, data sources | Later |

**Phase 0a makes no new parity claim.** The README keeps "does not claim
feature parity with Conky or macOS widgets" and gains a short, factual
roadmap note (section 3.4).

---

## Changes after review

Every Blocker and Major finding was checked. The ones that matter were
re-verified on this machine. No finding was rejected; two were accepted
with modifications (marked).

| Finding | Decision | Evidence or change |
|---|---|---|
| **B1** one session can't do Phase 0 plus 1 | **Accepted** | This session is Phase 0a only. The 0b and 1 designs stay in the document. Gates now require artefacts a reviewer can inspect (section 4.11). |
| **B2** golden models have no oracle and are nondeterministic | **Accepted** | Re-verified: `cards.js:206` calls `GLib.DateTime.new_now_local()` and ignores the injected `now`. The golden fixture is now generated **from Python**, which stays as the live oracle. JS must match a defined display contract (section 4.5). `cards.js:206` gets fixed. There is no bare `UPDATE_GOLDEN`. |
| **B3** first run and upgrade break the app grid and enable flow | **Accepted, Phase 0b** | Phase 0b keeps a launcher as the `.desktop` `Exec` (enable or queue via `gsettings`, then open prefs or explain the re-login). The prefs "widgets are off" banner becomes a Must. Section 5.1. |
| **B4** systemd runner logs argv to the journal, and the probe is weak | **Accepted, Phase 1** | Re-verified: `journalctl --user` holds `Started widgetry-test-….scope - [systemd-run] /usr/bin/sh -c "echo hi; …"` plus two more lines from my earlier experiment. Phase 1 now starts with a containment spike in a VM or container that must pick a design with no argv in the journal and bounded log volume, and read the limits back. Unit names get random suffixes. Section 6.4. |
| **M1** `disable()` finding misdiagnosed; the real leak | **Accepted** | Re-read: `providers.js:209-241` never checks `cancellable` before spawning, and cancelling `communicate_utf8_async` doesn't kill the child. `systemUpdates()` (`:107-124`) treats `-1` as "missing tool" and moves on to the next one. My original "timer not removed" claim was wrong: the callback does remove it. The fix and tests are in Phase 0a task 6. |
| **M2** missed thermal stall; new NFS thread-pool risk | **Accepted** | Re-measured: `snapshot()` best of 5 is **7.09 ms**. Reading all 10 thermal zones' `temp` alone is **6.03 ms**. Phase 0a reads only what enabled widgets need, picks one thermal zone, single-flights disk queries, reads processes from `stat` only in batches of 16, and covers the extra sync calls. The G1 grep is widened. Section 4.6. |
| **M3** CLI and zip layout contradict each other | **Accepted, Phase 0b** | The CLI lives outside the extension directory and dynamically imports `lib/` from the active extension. Section 5.3. |
| **M4** schema v2 unnecessary | **Accepted** | Verified: `extension.js:157` returns `null` for unknown types and `:220` filters them out. `model.py:420-422` raises `SchemaError` and `:735-736` makes the store read-only. Additive widget types stay at `schema_version: 1`. The backup and lowest-version-write logic is dropped. |
| **M5** prefs canvas clamped to 576 px; prefs lifecycle | **Accepted, Phase 0b** | Phase 0b prototypes the canvas on an unclamped `Adw.NavigationPage` first, and tears down all sources on `close-request`, with a test. Section 5.2. |
| **M6** concurrent writers lose updates | **Accepted, Phase 0b** | etag-guarded writes (`replace_contents_async` with the last etag, retry on `WRONG_ETAG`). No implicit pruning of approvals. Sections 5.4 and 6.3. |
| **M7** approval spoofing, overstated claim | **Accepted, Phase 1** | Reject control, bidi and zero-width characters in argv. Monospace, escaped, scrollable approval view showing the resolved path. HMAC approvals keyed to the machine and user. Commands don't inherit `LC_ALL=C`. Locale-aware decimal parsing. Section 6.3. |
| **M8** ids become paths | **Accepted, Phase 0a** | `normalizeConfig` enforces `^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$` and drops duplicates. Phase 1 additionally checks that path and unit components are the bare id. |
| **M9** generous matrix rows and claim | **Accepted** | Command row is **Partial** (standalone cards, inline in M3). Battery, Calendar/time and macOS placement are Partial. Added rows: accessibility, localisation, resource use, X11 session, `tcp_portmon`. Phase 1 claim reworded. Trade-off against M2 stated (section 2.4). |
| **M10** EGO reality | **Accepted** | Section 4.10 notes: AI-generated-code scrutiny (wording to verify), a human cleanup pass before submission, a small code base, no-commands zip deferred until asked (needs a staged copy). The calendar cache moves to `$XDG_RUNTIME_DIR` in Phase 0a. |
| **M11** tests too weak | **Accepted, modified** | The harness asserts per-widget model invariants, clean logs, reposition-without-rebuild and disable cleanup, and is attempted in CI with an explicit skip. Async behaviour has unit tests. `unshare -rn` is optional. *Modification:* the per-tick budget is asserted in the harness only as a loose ceiling (16 ms on CI software rendering). The 4 ms target is checked on real hardware and recorded, because CI timing is not representative. |
| Minor 1–12 | Accepted | Section 8 maps each one to a phase. |

The other structural change is that the parity matrix and Phase 1 claim
moved behind Phase 0a. Phase 0b gained B3, M3, M5 and M6. Phase 1 gained
B4, M7 and M8.

---

## 1. Verified facts

All checked on Fedora 45, GNOME Shell 51.2, systemd 262, gjs, libadwaita
1.10.

| Fact | Evidence |
|---|---|
| Two cooperating parts share `~/.config/widgetry/config.json`. Python validates strictly; JS normalizes leniently. | `model.py`, `extension.js:156-222` |
| Parity tests compare providers, astronomy and weather helpers only. Card view models are tested only in Python. | `test_extended.py:455`, `test_render.py:193`; JS only smoke-draws (`tests/cards_smoke.js`, `tests/render_smoke.js`) |
| `extension.js` is never executed by tests (CI runs `node --check`) | `.github/workflows/ci.yml` |
| Subprocess output is capped only after it has all been buffered. Cancel doesn't kill the child. Spawn ignores cancellation. | `providers.js:209-241`, `providers.py:53` |
| JS providers ignore `WIDGETRY_NO_HOST_ACCESS` | Only `providers.py:50,195` checks it |
| `snapshot()` costs about 7 ms per second, about 6 ms of it reading thermal zones | gjs micro-benchmark, best of 5: 7.09 ms; 10 zones' `temp`: 6.03 ms |
| `world_clock` JS uses wall-clock time, not the injected `now` | `cards.js:206` |
| 0.3.x tolerates unknown widget types: the extension skips them; the editor goes read-only | `extension.js:157,220`; `model.py:420-422,735-736` |
| Headless GNOME Shell plus a helper extension can screenshot and introspect | Ran `gnome-shell --headless --wayland --no-x11 --virtual-monitor 1280x800` under `dbus-run-session` with a temporary HOME and `GSETTINGS_BACKEND=keyfile`. Gotchas: the session starts in the overview (call `Main.overview.hide()`); a new virtual pointer at (0,0) triggers the hot corner (set `enable-hot-corners=false`). |
| Background-layer actors can be interactive | A `reactive: true` actor in `_backgroundGroup` got enter, press and release from a virtual pointer on 51. `Clutter.ClickAction` is gone in Mutter 51. |
| systemd user scopes kill detached grandchildren at `RuntimeMaxSec` | Verified. **But** the manager logs `Started … - [systemd-run] <full argv>` to the user journal (B4). |
| `gnome-extensions` ships with `gnome-shell` on Fedora | `rpm -qf /usr/bin/gnome-extensions` gives `gnome-shell-51.2-1.fc45` |
| Packaging copies the extension flat | `packaging/stage.sh:27-28`, `scripts/widgetry-extension.sh:66-71` |
| The Python preview reads the calendar copy from `~/.cache/widgetry/calendar.json` | `providers.py:331-341` |
| Conky 1.24.2 has 426 objects | Man page extracted from `conky-1.24.2-3.fc45` RPM (not installed) |

---

## 2. What "parity" means here

### 2.1 Definition

Parity is judged per capability, not per object name.

- **Matches**: the same outcome for similar effort.
- **Better**: clearly less effort, or more reliable on GNOME/Wayland.
- **Partial**: some of the outcome, with the gap named.
- **Missing**: planned in a named milestone.
- **Won't do**: impossible, inappropriate, or contrary to the safety model,
  with the reason given.

Widgetry never claims blanket parity.

### 2.2 Capability matrix

"Now" is 0.3.1, which Phase 0a does not change. "After P1" is after
Phases 0b and 1.

**Conky: data**

| Capability (Conky objects) | Conky | macOS | Now | After P1 | Later |
|---|---|---|---|---|---|
| CPU total, per core, load | yes | no | CPU, Cores, load | Matches | – |
| CPU frequency and governor (`freq*`, `cpugovernor`) | yes | no | Intel GPU clock only | Partial (Command widget) | M5 |
| Memory and swap (`mem*`, `swap*`) | yes | no | Memory | Partial (no swap) | M5 |
| Processes (`top*`, `pid_*`) | yes | no | Top 1–10 by CPU or memory | Partial (no I/O or time sort, no per-PID detail) | M5 |
| Filesystems and disk I/O | yes | no | Usage per path, aggregate I/O | Partial | M5 |
| Network rates and graphs | yes | no | Aggregate | Partial (no per-interface) | M5 |
| Addresses, gateway, Wi-Fi | yes | no | none | Partial (Command) | M5 |
| Port monitor (`tcp_portmon`) | yes | no | none | Partial (Command, e.g. `ss -tn`) | Won't do natively |
| Latency, jitter, loss | basic (`tcp_ping`) | no | Network Performance | **Better** | – |
| Sensors (`hwmon`, `i2c`, `acpi*`, vendor objects) | yes | no | One thermal sensor, GPU | Partial | M5 hwmon picker |
| Battery and UPS | yes | Batteries | Battery (**first battery only, no time remaining**, `stats.js:103-122`), UPower peripherals | Partial | M5 multi-battery and time |
| Music (`mpd_*`, `cmus_*`, … 84 objects) | per-player | Music | MPRIS, any player | **Better** for display | M2 controls |
| Mail | yes | no | none | Partial (Command) | Won't do natively (credentials in the compositor) |
| Web data (`curl`, `rss`, `stock`) | yes | Stocks, News | Weather | Partial (Command) | M5 RSS. Stocks won't do natively. |
| Calendar and time (`time FORMAT`, `tztime`, `ical`) | yes | Calendar, Clock | Clock, World Clock, Calendar (GOA) | Partial (no custom strftime) | M3 `${time FORMAT}` |
| Package updates | pacman only | no | dnf, apt, pacman, Flatpak | **Better** | – |
| Audio mixer | yes | no | none | Missing | M5 |
| System info | yes | no | System card | Partial | M3 variables |
| Command output (`exec`, `execi`, `texeci`, `execbar`, `execgauge`, `execgraph`) | **inline** in `conky.text` | no | none | **Partial**: each command is its own titled card. Inline composition arrives in M3. `execp` (markup output) **won't do**: output is always plain text. | M3 |
| Files (`cat`, `head`, `tail`, `journal`) | yes | no | none | Partial (Command) | M5 |
| Databases and misc (`mysql`, `irc`, `sysctlbyname`) | yes | no | none | Partial (Command) | Won't do natively |

**Conky: configuration and presentation**

| Capability | Conky | macOS | Now | After P1 | Later |
|---|---|---|---|---|---|
| Free-form text layout with variables | yes | no | none | Missing | M3 |
| Per-element font, colour, alignment | yes | no | Global theme and accent | Missing | M3 |
| Conditionals (`if_*`) | yes | no | none | Missing | M3 safe subset |
| Bars, gauges, graphs for any value | yes | no | Fixed per widget | Partial (Command values) | M3 |
| Images | yes | Photos | none | Missing | M4 |
| Lua scripts and Cairo hooks | yes | no | none | **Won't do**: user code inside the compositor can freeze or crash the session | – |
| Multiple instances | yes | yes | Up to 40 widgets, any monitor | Matches | – |
| Transparency and borders | yes | n/a | Themes, opacity, frosted glass | **Better** | – |
| Placement in a file | yes | n/a | Drag on a preview, corner anchoring | **Better** than Conky's file offsets | – |
| Per-object intervals; on-battery throttle | yes | system | Per-widget refresh | Partial | M5 |
| Console, HTTP, ncurses output | yes | no | `widgetry snapshot` | Partial. The rest **won't do**. | – |
| Mouse hooks | yes (Lua) | yes | none | Missing | M2 |
| `.conkyrc` import | n/a | n/a | none | Missing | M3 (no Lua execution) |
| Resource use (Conky's selling point) | very low, separate process | n/a | Runs inside GNOME Shell. Steady cost about 7 ms/s, mostly thermal reads. | Measured after Phase 0a (target: under 1.5 ms/s without a Temperature widget). Reported, not claimed. | – |
| Wayland on GNOME | regular or XWayland window | yes | Drawn by GNOME Shell | **Better** | – |
| X11 session (GNOME 46–48 still offer one) | native | n/a | Untested | Untested. Manual test added. | – |

**macOS desktop widgets**

| Capability | macOS | Now | After P1 | Later |
|---|---|---|---|---|
| Placement and snapping on the desktop itself | yes | Drag on a preview in another window, corner anchoring | **Partial** | M2 could allow drag on the desktop |
| Sizes with size-specific layouts | yes | Free width, content height | Partial | M4 |
| Gallery with previews | yes | Catalog with descriptions | Partial | M4 |
| Edit-widget options | yes | yes | Matches | – |
| Interactive buttons and toggles | yes | none | Missing | M2 (feasibility verified) |
| Media controls | yes | Display only | Partial | M2 |
| Reminders checkboxes | yes | none | Missing | M4 |
| Smart Stack | yes | none | Missing | M4 |
| Dim while an app is in use | yes | none | Missing | M2 (focus semantics unverified) |
| Clock, World Clock, Calendar, Weather | yes | yes | Matches | – |
| Batteries | yes | Partial (first laptop battery, see above) plus peripherals | Partial | M5 |
| Notes | iCloud | Static note | Partial. Sync **won't do**. | – |
| Photos | yes | none | Missing | M4 |
| Shortcuts | yes | none | Missing | M2 |
| Stocks, News | yes | none | Partial (Command) | Won't do natively |
| Screen Time | yes | none | Missing | Investigate |
| Home, Find My, Contacts, iPhone widgets | Apple services | none | **Won't do** | – |
| Tips | yes | Daily Discovery | Matches in spirit | – |
| Lock screen and Notification Center widgets | yes | none | **Won't do** | – |
| Accessibility (screen reader, keyboard) | yes | Cairo cards are invisible to screen readers and not focusable | **Missing** (no plan yet beyond M2 notes) | Investigate `St` accessible names per card |
| Localisation | yes | English only, no gettext | Missing | M5 gettext |

### 2.3 Conky object grouping (426 objects, conky 1.24.2)

| Group | Objects |
|---|---|
| Music players | 84 |
| Processes | 48 |
| Sensors and vendor hardware | 42 |
| Network | 35 |
| System, session, desktop | 31 |
| Memory and swap | 28 |
| Battery and UPS | 26 |
| Formatting and layout | 26 |
| Command and file output | 19 |
| Disks and filesystems | 17 |
| Conditionals | 17 |
| Mail | 17 |
| CPU, load, frequency | 13 |
| Audio mixer | 13 |
| Time and calendar | 6 |
| Lua | 4 |

### 2.4 Why commands are the first parity slice

For Conky users, a Command widget unlocks any data source, and M3 templates
build on it. For macOS users, interactivity (M2) matters more. Commands come
first because they serve Widgetry's stated audience (the README positions it
against Conky) and because M2's actions reuse Phase 1's approved-command
runner. This is a judgement call; the owner may reorder Phase 1 and M2.

---

## 3. This session: Phase 0a scope

### 3.1 Goal

An extension core that is faster, clean on `disable()`, tested against the
Python oracle, and zip-packable. No features are added and no Python is
deleted. The Python editor and CLI keep working against the same JSON file,
unchanged except for the calendar-cache path (task 5.6).

### 3.2 In scope

| ID | Item |
|---|---|
| A1 | Module split into `gnome-extension/lib/` and `gnome-extension/shell/`. `stage.sh` and `widgetry-extension.sh install` are updated in the same step. Import-boundary test. |
| A2 | `lib/config.js` `normalizeConfig` with id validation and dedup. A strict `validateConfig` cross-checked against `model.py` is a Should. |
| A3 | Golden view-model fixtures generated from Python. JS must match the display contract. Fix `cards.js:206`. |
| A4 | Main-loop work (section 4.6) and the measured per-tick budget |
| A5 | Correct `disable()` and process cleanup, with tests |
| A6 | Headless Shell harness with per-widget assertions, attempted in CI |
| A7 | `scripts/make-zip.sh` and an allow-list test |
| A8 | Factual README and docs updates |

### 3.3 Not in this session

Prefs, the GJS CLI, packaging and launcher rework, deleting Python, the
Command widget, and any `metadata.json` description change that mentions
preferences.

### 3.4 What the README says after Phase 0a

- Keep: "This is an early release. It does not claim feature parity with
  Conky or macOS widgets."
- Add under "Development and tests": the JS unit tests, the golden-model
  check against the Python reference, and the headless Shell test (and
  whether CI runs it).
- Add one honest performance line: the measured steady cost from task 7
  ("about N ms of GNOME Shell main-loop time per second with the starter
  layout on a ThinkPad P1 Gen 8"). Leave it out if not measured.
- Add **Roadmap** (three bullets, no dates):
  - Widgetry is becoming a single GNOME Shell extension with built-in
    preferences, so it can be installed from extensions.gnome.org.
  - A Command widget will show your own scripts' output, similar to Conky's
    `exec` family, with approval and resource limits.
  - Interactive widgets, Conky-style text templates and stacks are planned
    after that.
- Correct the "Where the data comes from" calendar paragraph to the new
  `$XDG_RUNTIME_DIR/widgetry/calendar.json` location.
- Do not add an extensions.gnome.org install section.

---

## 4. Phase 0a design

### 4.1 Layout after A1

```
gnome-extension/
  metadata.json  extension.js  stylesheet.css
  lib/     astro.js backdrop.js cards.js config.js facts.js io.js providers.js render.js stats.js weather.js
  shell/   desktop.js (from extension.js:224-692)  calendar.js (from extension.js:574-627)
```

- `extension.js` keeps only the `Extension` subclass: `enable()` creates
  `new Desktop(this)` and `disable()` destroys it.
- `lib/facts.js` holds `FACTS` (`extension.js:96-114`) and
  `WIDGET_DEFAULTS` moves to `lib/config.js`.
- `lib/io.js` holds the async helpers: `readTextAsync`, `listDirAsync`,
  `writePrivateAsync` (`replace_contents_async`, `PRIVATE |
  REPLACE_DESTINATION`), `ensurePrivateDir` (mkdir plus chmod 0700), and the
  bounded `runCommand`.
- Import rules (`tests/js/imports.test.js`, a static scan):
  - `lib/` imports nothing from `gi://St|Clutter|Meta|Shell|Gtk|Gdk|Adw` or
    `resource:///`.
  - `shell/` and `extension.js` import nothing from `gi://Gtk|Gdk|Adw`.
  - No module-scope `new` of GObjects or `TextDecoder` (create lazily).
- Language floor: gjs 1.80 (SpiderMonkey 115, GNOME 46). No `Set`
  algebra, no `Promise.withResolvers`, no RegExp `v` flag.
- `packaging/stage.sh:27-28` and `scripts/widgetry-extension.sh:66-71` copy
  the tree (`metadata.json`, `stylesheet.css`, `*.js`, `lib/*.js`,
  `shell/*.js`) preserving directories, in the **same commit** as the move.
  `tests/test_packaging.py` and `tests/test_install.py` assert the new
  layout.
- Test and smoke scripts update their import paths
  (`../gnome-extension/lib/render.js` and so on).

### 4.2 Config normalization (A2)

- `lib/config.js` exports `CONFIG_SCHEMA = 1`, `WIDGET_DEFAULTS`,
  `normalizeConfig(raw)` (moved from `extension.js:116-222`), and
  `defaultConfig()`.
- New rules in `normalizeConfig`:
  - `id` must match `^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$` (the same as
    `model.py:253`). Widgets with a missing or invalid id are **dropped**;
    the current fallback `widget-${index}` (`extension.js:184`) goes away.
  - Duplicate ids keep the first and drop the rest.
  - Everything else keeps today's lenient clamping.
- **Schema stays 1** (M4). Unknown types are skipped, as today.
- Should (do it only if the gate time allows): a strict `validateConfig`
  that mirrors `model.py`. `tests/test_config_oracle.py` runs a corpus of
  about 60 valid and invalid configs through both and asserts the same
  accept or reject result. This is cheap insurance for Phase 0b. If it's
  skipped, record that in the gate report.

### 4.3 Hermetic flags in JS

`WIDGETRY_NO_HOST_ACCESS` and `WIDGETRY_WEATHER_OFFLINE` are read in
`Providers` and `WeatherService` methods, not inside `runCommand`, so tests
can still run fixture commands. With `NO_HOST_ACCESS`, ping, dnf, apt,
pacman, flatpak, nvidia-smi and UPower return "unavailable" without
spawning or calling D-Bus.

### 4.4 Test runner

- `tests/js/runner.js`, about 100 lines with no dependencies:
  - `describe`, `it` (supports async), `assert`, `assertEqual`
    (deep equality), `assertThrows`.
  - Discovers `tests/js/*.test.js`.
  - Prints `ok` or `not ok` per test plus a summary.
  - Exits 1 on any failure.
- `tests/test_js.py` runs `gjs -m tests/js/runner.js` and skips if gjs is
  missing, as existing tests do. That way `tests/headless.sh`, `pytest` and
  CI pick it up without changes.

### 4.5 Golden view models from the Python oracle (A3)

- **Inputs.** `tests/fixtures/model_inputs.json` holds a matrix of cases.
  Each case has `type`, `options`, `title`, `width`, `now` (ISO, naive local
  time), `clock_format`, `snapshot`, `history` (arrays), `data` (in the
  Python provider shape, snake_case) and `weather`, `disk` and `fact`
  extras.
  - Cover every one of the 23 types.
  - Cover the representative states:
    - no data and data
    - error and empty
    - battery absent
    - weather: no city, waiting, fresh, stale, no forecast
    - calendar: no calendars, empty, events today and tomorrow, all-day
    - now playing: none, playing, paused
    - netperf: no router, measuring, quality levels
    - updates: unknown, zero, some
    - world clock: zones across the date line and DST
  - Avoid exact .5 rounding ties except one deliberate case per formatter,
    whose expected value is written down. Python's `format` and JS
    `toFixed`/`Math.round` differ on ties; that is real drift and must be
    resolved, not hidden.
- **Determinism.** Tests run with `TZ=America/New_York` and `LC_ALL=C.UTF-8`
  set by the test itself (the JS test spawns gjs with that env; pytest uses
  `monkeypatch.setenv` and `time.tzset()`). `cards.js:206` is fixed to
  derive local time from the injected `now`, matching `cards.py:208`.
  `weekStartsSunday` is pinned through the same env.
- **Oracle.** `tests/test_golden.py`:
  1. Builds Python `Widget` objects and calls `widgetry.render.view_model`
     for every case.
  2. Converts the result to a **display contract**: keys converted to
     snake_case; floats rounded to 4 places; tuples converted to lists;
     non-display keys dropped (`art_surface`, `artSurface`, `average`, any
     key starting with `_`). The contract is an explicit per-layout
     allow-list in `tests/fixtures/model_contract.json`, for example
     `latency: [kind,title,layout,value,primary,secondary,history,show_graph]`.
  3. Writes `tests/fixtures/models.json` **only when it is missing or when
     `--regen-golden` is passed**. Otherwise it asserts that Python output
     equals the committed file, so Python drift is caught too.
  4. Runs `gjs -m tests/golden_models.js tests/fixtures/model_inputs.json`.
     That script maps the inputs into the JS shapes (for example
     `art_path→artPath`, `fetched_at→fetchedAt`, `received_per_second`
     kept), calls `viewModel` from `lib/render.js`, and prints JSON.
  5. Applies the same contract conversion and asserts equality case by
     case, with a readable diff.
- **Mismatches.** Fix JS, unless Python is clearly wrong. In that case fix
  Python too and regenerate with `--regen-golden`, listing every changed
  case and the reason in the commit message. Known acceptable differences go
  into `tests/fixtures/model_known_differences.json` with a reason per
  entry. The target is empty, and every entry is reported in the gate
  report.

### 4.6 Main-loop work (A4)

**Rule.** Nothing on the main loop does disk or sysfs I/O except the
documented exception. Every read goes through `lib/io.js` async helpers.
Parsers stay pure and take text.

| Item | Change |
|---|---|
| Snapshot on demand | `StatsProvider` takes `needs` (a set of fields derived from enabled widget types: `cpu`, `memory`, `network`, `battery`, `temperature`, `uptime`, `system`, `cores`, `disk_io`). `sample(needs)` is async and single-flight, and reads only those files. `_tick` (`extension.js:524-539`) calls `sample()` once per second if anything needs it. History records only the series whose widgets are enabled. The first frame shows the existing placeholder states. |
| Thermal | Pick a zone once: list `/sys/class/thermal/thermal_zone*`, read the `type` files, prefer `/cpu\|x86_pkg\|package/i`, else the first zone that returns a valid `temp`. Then read only that zone's `temp`, asynchronously. If a read fails, rescan once a minute at most. `temperatureInfo` selection semantics must still match `stats.py` `read_temperature` for the golden and parity fixtures. |
| Readers injectable | `StatsProvider({read, list})`, with `lib/io.js` as the default. Tests pass an in-memory filesystem map and count reads. |
| Disk | `readDiskAsync(path)` with `query_filesystem_info_async`. **Single-flight per path**: no new query while one is pending, so a hung NFS mount ties up at most one GLib worker per path. Shows the last value or "Checking…". |
| Processes | Read `/proc/<pid>/stat` only. RSS is field 24 (pages); drop `statm` (`stats.js:271`). Read `cmdline` only for names that need it, as today. Async enumeration. Batches of 16, single-flight. Comparison test: on a fake `/proc` where `statm` and `stat` agree, the results equal today's output. |
| Config | Monitor-driven `load_contents_async`. Fallback poll every 10 s using `query_info_async` (`time::modified`, `standard::size`), reading content only if either changed. This replaces the 3 s sync poll (`extension.js:270-276`) and the sync read (`:341-348`). |
| Weather cache | `get()` is memory-only. Load the cache files async on start and on a `FileMonitor` event for the cache directory. Write with `writePrivateAsync`. `ensurePrivateDir` chmods the directory to 0700 (Minor 3; `weather.js:183` used 0755). |
| Calendar copy | Moves to `$XDG_RUNTIME_DIR/widgetry/calendar.json` (0600, directory 0700, written async) (M10). `providers.py:331-334` reads the new path, with the old `~/.cache` path as a read-only fallback for one release. The extension deletes the old `~/.cache/widgetry/calendar.json` once, asynchronously. Update `test_calendar_cache_is_sanitized`. |
| Netperf gateway | `defaultGateway()` text comes from an async read of `/proc/net/route`, at most every 10 s (`providers.js:63`) |
| Sync probes | `providers.js:109` `file_test` (dnf cache directory) is checked once per updates run, asynchronously. `stats.js:252` `file_test` and `:337` `file_read_link` (GPU) are cached at first use, asynchronously. |
| GPU | `readGpu` becomes async. The card list is cached for 60 s. Don't read amdgpu `gpu_busy_percent` when `power/runtime_status` is `suspended`; show "Asleep" instead of waking a hybrid laptop's dGPU. Add the "Asleep" state to Python `read_gpu` too, so the golden fixtures cover it. |
| Program lookup | `find_program_in_path` results cached for 60 s (`providers.js:211,417`) |
| Bounded subprocess | `runCommand` reads stdout with `read_bytes_async(8192)` into a byte list, up to 1 MiB, then `force_exit()`. It decodes once at the end (Minor 4). |
| Stream closes | `stream.close(null)` (`backdrop.js:130`, `extension.js:650`) becomes `close_async` |
| Documented exception | `backdrop.js:18-27` `pixbufToSurface` (synchronous temporary PNG), run only on wallpaper or album-art change. Write it into `$XDG_RUNTIME_DIR` (tmpfs) instead of `/tmp`. |
| Rebuild diff | `_rebuild` compares the old and new normalized configs. If only `x`, `y`, `anchor` or `monitor` changed for existing ids and appearance is unchanged, call `_position()` on the existing actors. Otherwise do a full rebuild. |
| Timing | `WIDGETRY_DEBUG_TIMING=<ms>` logs every `_tick`, `_update`, provider resolution and `_paint` longer than `<ms>` as `Widgetry timing: <name> <ms>`. Read once at `enable()`. To use it on real hardware, put it in `~/.config/environment.d/widgetry.conf` and log in again (Minor 6). |

**Budget (measured, not assumed).**

| Check | Where | Pass condition |
|---|---|---|
| Unit test | `stats.test.js` | With no Temperature widget enabled, `sample()` performs **zero** reads under `/sys/class/thermal`. With one enabled, it reads at most one `temp` file per sample after the first scan. |
| Micro-benchmark | `tests/perf/snapshot_bench.js` (prints, doesn't assert) | Run before and after on this machine. Record both numbers in the commit message and the gate report. Expected: well under 1.5 ms per sample for the starter layout (clock, CPU, memory). |
| Harness ceiling | Harness with all 23 widget types, `WIDGETRY_DEBUG_TIMING=0`, after a 5 s warm-up | No JS callback (tick, update, provider) over 16 ms. Report max and p95 per callback name. |
| Manual | `docs/manual-tests.md` | On real hardware, p95 under 4 ms with Top Processes and Disk on an NFS path |

### 4.7 `disable()` and process cleanup (A5)

- `runCommand(argv, timeout, cancellable, registry)`:
  - If `cancellable.is_cancelled()`, return `[-2, '']` **before** any PATH
    lookup or spawn.
  - Register each `Gio.Subprocess` in `registry` (a `Set`) and remove it on
    exit.
  - Connect `cancellable.connect(() => process.force_exit())` and disconnect
    it on completion.
  - Remove the timeout source in every path.
- `-2` means "cancelled". `systemUpdates()` (`providers.js:107-124`) returns
  immediately on `-2` instead of falling through to apt and pacman. The
  flatpak loops (`:331-352`) break out of both loops on `-2`. So does every
  other caller.
- `Providers.destroy()`:
  - Cancel.
  - `force_exit()` every registered process.
  - Clear `_windows`, `_players` and the throttle maps.
  - Set `_onUpdate = null`.
- `Throttle.get` never starts a producer after destroy, guarded by a
  `destroyed` flag.
- `WeatherService.destroy()` is unchanged (it already aborts), plus the
  file monitor gets disconnected.
- `Desktop.destroy()`:
  - Remove `_tickId`, `_configPollId` and `_reloadSource`.
  - Cancel and null the config monitor.
  - Disconnect all settings, layout and overview signals.
  - Destroy actors.
  - Destroy providers, weather and backdrops.
  - Cancel `_artCancellable` and null it.
  - Null `_config`, `_configText` and `_configPath`.
  - Disconnect the calendar source.
  - Every async callback checks `this._destroyed` first.
- **Tests (`tests/js/cleanup.test.js`, hermetic, local processes only):**
  1. Start `runCommand(['sleep', '1000.<random>'])`, cancel it, wait
     200 ms. No process with that cmdline exists (scan
     `/proc/*/cmdline`).
  2. `runCommand` on an already-cancelled cancellable returns `-2`. No
     process with a unique marker argv is ever created; poll for 500 ms.
  3. `systemUpdates` with a fake `run` that returns `-2` on the first call
     makes exactly one call.
  4. `Providers.updates` → `destroy()` mid-run. No further fake-runner calls
     happen after destroy.
  5. Results that resolve after `destroy()` don't call `onUpdate`.
  6. Disk single-flight: two `readDiskAsync` calls for the same path while
     the first is pending produce one query (via an injected query
     function).

### 4.8 Headless Shell harness (A6)

- **Files:**
  - `tests/shell/run.sh`
  - `tests/shell/helper@widgetry.test/` (`metadata.json`, `extension.js`)
  - `tests/shell/config.json` (all 23 types, deterministic options, weather
    with a seeded cache, a fake calendar is not possible, so the calendar
    asserts its "no calendars" state)
- **`run.sh`:**
  1. `mktemp -d` and set temporary HOME and XDG directories.
  2. Install Widgetry **from the zip** (`scripts/make-zip.sh`, then
     `gnome-extensions install --force` with the temporary
     `XDG_DATA_HOME`), so the zip itself is tested.
  3. Copy the helper.
  4. Write a keyfile with `enabled-extensions` (both), `enable-hot-corners=false`
     and `welcome-dialog-last-shown-version='999'`.
  5. Export `GSETTINGS_BACKEND=keyfile`, `WIDGETRY_NO_HOST_ACCESS=1`,
     `WIDGETRY_WEATHER_OFFLINE=1`, `WIDGETRY_DEBUG_TIMING=0` and
     `HELPER_OUT`.
  6. Run `dbus-run-session -- timeout 90 gnome-shell --headless --wayland
     --no-x11 --virtual-monitor 1280x800`. Wrap it in `unshare -rn` only if
     `WIDGETRY_HARNESS_UNSHARE=1`, which is optional because it may break
     D-Bus credentials.
- **Helper sequence:**
  1. Wait for `startup-complete`, then `Main.overview.hide()`, then wait for
     `hidden`.
  2. Get `const ext = Main.extensionManager.lookup(UUID)` and assert
     `ext.state === 1` (ENABLED).
  3. Wait up to 10 s until every enabled widget has a model.
  4. For each entry, assert:
     - `layout` equals the expected layout for its type (map in the
       helper).
     - No string field of the model (recursively, including rows) contains
       `undefined`, `NaN` or `[object`.
     - `title` is non-empty.
     - The actor is a child of `_backgroundGroup` with a positive size
       inside the monitor.
  5. Screenshot to `$HELPER_OUT/desktop.png`.
  6. Tag one actor (`actor._probe = 1`). Write a config changing only that
     widget's `x`. After 1 s, assert the same actor object is still
     present (`_probe === 1`) at the new position: reposition without
     rebuild.
  7. Write a config adding one widget. Assert the actor count is +1.
  8. `Main.extensionManager.disableExtension(UUID)`, wait 1 s. Assert zero
     Widgetry actors remain in `_backgroundGroup`, and
     `ext.stateObj?._desktop` is null.
  9. Re-enable it and assert actors return.
  10. Write `$HELPER_OUT/result.json` and call `global.context.terminate()`.
- **`run.sh` then asserts:**
  - `result.json` has `ok: true`.
  - The Shell log has no `JS ERROR`, `Widgetry: could not update` or
    `Widgetry: could not draw`.
  - It parses the `Widgetry timing:` lines and applies the 16 ms ceiling
    (section 4.6).
  - It prints max and p95 per callback name, and copies the screenshot,
    log and timing table to `dist/phase0a/harness/`.
- **Exit codes:** 0 pass, 1 assertion failure, **77 skipped** (gnome-shell
  missing, or the Shell did not reach `startup-complete` within 45 s; the
  first 50 log lines are printed).
- **CI.** A new step in the `test` job: `tests/shell/run.sh || [ $? -eq 77 ]
  && echo "::warning::headless GNOME Shell harness skipped"`. Written as a
  small wrapper script so a real failure still fails the job. Upload
  `dist/phase0a/harness/` as an artefact. Add `mesa-dri-drivers` to the CI
  dnf install line (for llvmpipe).

### 4.9 EGO zip (A7)

- `scripts/make-zip.sh`: `gnome-extensions pack gnome-extension
  --extra-source=lib --extra-source=shell --out-dir=dist --force`. Prints
  the zip path.
- `tests/test_packaging.py::test_extension_zip_allow_list` (skipped if
  `gnome-extensions` is missing) builds the zip and asserts that
  `zipfile.namelist()` equals exactly:
  - `metadata.json`, `extension.js`, `stylesheet.css`
  - `lib/{astro,backdrop,cards,config,facts,io,providers,render,stats,weather}.js`
  - `shell/{calendar,desktop}.js`

  It also asserts there are no `__pycache__`, tests or dotfiles.
- `metadata.json` changes in Phase 0a: none, apart from leaving `version` as
  is. The description is updated in Phase 0b, once prefs exist.

### 4.10 EGO notes (M10)

Still Phase 0b/1 work, recorded here:

- **Likely to pass with written justification:**
  - `_backgroundGroup` (desktop-widget extensions on EGO use it).
  - `dateMenu._eventSource`.
  - Async ping, dnf, apt, pacman and flatpak with clean exit.
  - User commands (Executor-style precedent).
- **Would fail today, fixed by Phase 0a:** sync I/O, post-disable
  processes.
- **Fixed by Phase 0b:** a description that points to an external app.
- **Review-cost risk.** The EGO guidelines were reportedly tightened in
  late 2025 to reject code showing signs of being mostly AI-generated
  (superfluous code, blanket `try/catch`, imaginary APIs). **Verify the
  current wording before submission.** Plan a human cleanup pass: remove
  dead paths and blanket `try/catch`, unify style, keep the extension
  small. Phase 0a should *remove* defensive code where a failure cannot
  happen, not add more.
- **The no-commands zip is deferred** until a reviewer asks. It needs a
  staged copy, because `--extra-source=lib` copies the whole directory.
- **No session modes:** the extension is disabled on the lock screen, which
  is the reviewer-preferred behaviour.

### 4.11 Gate artefacts (B1)

The agent writes `dist/phase0a/REPORT.md`, which the coordinator or reviewer
checks. It contains:

- The baseline and final `tests/headless.sh` summaries (pass, skip, fail
  counts).
- `gjs -m tests/js/runner.js` output.
- The golden check: case count, mismatches fixed (list), known differences
  (list with reasons).
- The before and after snapshot benchmark numbers.
- The harness result (pass, fail or skip with the reason), max and p95
  timing per callback, and the screenshot path.
- `unzip -l` of the EGO zip.
- The widened grep output (G1 check 4) with each remaining hit justified.
- A list of Should items skipped.

---

## 5. Phase 0b (later): prefs, CLI, packaging, retire Python

Each item carries the review's findings. Phase 0b starts with a prototype
(task 0b.1) and keeps Python until the golden fixtures and the prefs smoke
test pass.

### 5.1 First run and upgrade enablement (B3)

- `.desktop` `Exec=widgetry-launch`, a small POSIX `sh` script installed by
  packages and `install.sh`. It does this:
  1. Run `gnome-extensions info UUID`. If that succeeds and shows `State:
     ACTIVE` with prefs available, run `gnome-extensions prefs UUID`.
  2. If it succeeds but the extension is disabled, run `gnome-extensions
     enable UUID`, then open prefs.
  3. If the Shell doesn't know the extension (fresh package install) or the
     loaded version has no prefs (upgrade from 0.3.1), add the UUID to
     `org.gnome.shell enabled-extensions` with `gsettings` if it isn't
     there. Then show `notify-send` (if present, otherwise `gdbus call` to
     `org.freedesktop.Notifications`): "Log out and back in to finish
     installing Widgetry."
  4. Exit 0 in every branch.

  `scripts/widgetry-extension.sh` gets the same `gsettings` logic and drops
  its `python3` dependency.
- In prefs, a **Must** banner: "Desktop widgets are off", with an
  **Enable** button. It reads the state from
  `org.gnome.Shell.Extensions.GetExtensionInfo` and enables with
  `EnableExtension`, both over D-Bus.
- Manual tests: a fresh package install before re-login, and an upgrade
  from 0.3.1 before re-login.

### 5.2 Prefs window (M5)

- **Prototype first.** Build the desktop canvas on an unclamped
  `Adw.NavigationPage`, pushed with `push_subpage`, or set as the first
  page's content without `Adw.PreferencesPage`. Confirm it gets the full
  window width at 1100 px. If that isn't possible, accept a 576 px preview
  and document it.
- `prefs.js` is a shim around `prefs/editor.js`. `prefs/` never imports
  `St`, `Clutter`, `Meta`, `Shell` or `resource:///org/gnome/shell/`. That
  is enforced by `imports.test.js`.
- **Lifecycle.** The prefs host is a single shared process and its windows
  must not be `destroy()`ed. On `close-request`, remove every timeout,
  cancel every `FileMonitor`, `destroy()` the providers (which kills
  children, section 4.7), and abort Soup. The prefs smoke test opens and
  closes the window twice, then asserts that the editor's registry of
  sources, monitors and processes is empty.
- The prefs preview runs the same host probes as 0.3.1 (ping, dnf, flatpak,
  nvidia-smi) in the prefs process. This is documented (Minor 8). It never
  runs user commands (Phase 1 publishes their results).
- libadwaita floor 1.5: no Adw 1.6+ widgets.

### 5.3 CLI (M3)

- `widgetry-cli.js` is installed **outside** the extension:
  `/usr/share/widgetry/cli.js` (packages) or
  `~/.local/share/widgetry/cli.js` (`install.sh`).
- The launcher `/usr/bin/widgetry` (or `~/.local/bin/widgetry`) runs `gjs
  -m <cli.js>`.
- `cli.js` locates the active extension directory: user
  (`$XDG_DATA_HOME/gnome-shell/extensions/UUID`), then system
  (`/usr/share/gnome-shell/extensions/UUID`). It then `await import()`s
  `lib/config.js`, `lib/stats.js` and `lib/weather.js` from there, so the
  CLI always matches the running extension. It errors clearly when neither
  exists.
- EGO-only users have no CLI. This is documented.
- TTY detection uses `GLib.log_writer_supports_color(fd)`, which is
  `isatty` on Unix (Minor 7).
- Port `tests/test_cli.py` to spawn the GJS CLI.

### 5.4 Concurrent writers (M6)

- Prefs and the CLI keep the etag from their last `load_contents_async` and
  write with `replace_contents_async(…, etag, …)`.
- On `WRONG_ETAG`: reload, re-apply the pending edit (drag position, or a
  field change), revalidate and retry, up to 3 times. Then show "Changed
  elsewhere; reloaded".
- Test: a CLI write during a simulated prefs drag window. Both edits
  survive.

### 5.5 Packaging and retirement

- **Packages.** Install the extension tree, `cli.js` and the launcher.
  Drop the Python dependencies. Keep `(gnome-shell >= 46 with gnome-shell
  < 52)` in step with `metadata.json` (Minor 1).
- **Leftover bytecode.** Remove leftover `/usr/share/widgetry/widgetry/__pycache__`
  in `%posttrans`, or document it (Minor 10).
- **AppStream.** Consider `type="addon"` with
  `<extends>org.gnome.Shell</extends>` (Minor 9).
- **`install.sh`.** Install from the zip, install `cli.js` and the launcher
  outside the extension, and remove the 0.3.x Python leftovers.
- **Retire Python last.** Delete `widgetry/*.py` only after the golden
  check and the prefs smoke test are green. After deletion, a change to
  `tests/fixtures/models.json` must be listed and justified in the commit
  message.
- Set `metadata.json` `"version-name": "0.4.0"` and the description
  "Configure it in the extension's preferences". Update the Soup UA
  (`weather.js:217`) from the version (Minor 11).

---

## 6. Phase 1 (later): Command widget

### 6.1 Claim (only if Phase 1 ships)

> Beyond its built-in widgets, Widgetry can show the output of your own
> commands as separate cards (text, number, bar, gauge or graph), similar to
> Conky's `exec` family. Conky's inline composition of command output with
> other variables comes later, with text templates. Each command runs only
> after you approve its exact command line, without a shell unless you ask
> for one, and, when a systemd user session is available, with time,
> memory and task limits outside GNOME Shell's own process group.

### 6.2 Behaviour and schema

Same as revision 1, with these changes:

- **Schema.** `schema_version` stays 1 (M4). Widget `type: "command"`.
- **Options:**
  - `argv`: 1–32 strings, each 1–1024 characters.
  - `mode`: `text|value|bar|gauge|graph`.
  - `font`: `sans|monospace`.
  - `max_lines`: 1–20.
  - `timeout`: 1–60 s.
  - `unit`: at most 16 characters.
  - `min` < `max`.
  - `scale`: `fixed|auto`.
- **Refresh floor.** The minimum refresh for `command` is **2 s** until
  spawn cost is measured under `WIDGETRY_DEBUG_TIMING` (Minor 5). The
  default is 10 s.
- **Number parsing.** The first number on the first line. If the user's
  `LC_NUMERIC` uses a decimal comma, a token matching `^-?\d+,\d+$` is read
  as decimal; otherwise commas are thousands separators. Tests: `"1,5"`
  under `de_DE` is 1.5, `"1,500"` under `en_US` is 1500.

### 6.3 Trust model (M7, M8)

- **Not a privilege boundary.** Same-user files can be edited by anything
  running as the user. Approval protects against accidental execution of
  imported or shared configs.
- **Argv character rules.** Reject C0 and C1 control characters (including
  `\n`, `\r`, `\t`), U+200B–200F, U+202A–202E, U+2060–2064, U+2066–2069 and
  U+FEFF in `argv`. Multi-line scripts belong in a script file. This
  applies to both config validation and normalization; a widget with such
  an argv is dropped by `normalizeConfig`.
- **Approval view.**
  - A scrollable monospace `Gtk.TextView` (read-only) shows one argument
    per line, with non-ASCII shown as `\u{…}` escapes.
  - It shows the resolved absolute path of a bare `argv[0]`, resolved in
    **GNOME Shell's** environment: the extension publishes its `PATH` to
    the runtime directory.
  - It shows the interval and limits.
  - Approve is never the default button.
- **Approvals.** Stored as `HMAC-SHA256(key, JSON.stringify(argv))`, where
  `key = SHA256(/etc/machine-id ‖ per-user random 32 bytes in
  $XDG_STATE_HOME/widgetry/approval.key (0600))`. Copied approval files then
  don't validate on another machine or account.
- **Pruning.** Never implicit. Only on explicit revoke or widget removal,
  after a fresh etag-guarded read (M6).
- **Environment.** Inherited from GNOME Shell, **without** `LC_ALL=C`
  (that stays only for built-in parsers), plus `WIDGETRY_WIDGET_ID`.
- **Ids.** Ids are already validated by `normalizeConfig` (Phase 0a). File
  and unit names are additionally built only after checking that
  `GLib.path_get_basename(name) === name`.
- **Output.** Plain text only (`set_text`). ANSI and control characters are
  stripped. Bytes are concatenated and decoded once.

### 6.4 Containment spike first (B4)

**Do this before any Phase 1 code, in a Fedora 45 VM or a systemd-enabled
container. Never on the owner's session.** Evaluate:

- **(a) Per-run scope with logging suppressed.**
  `systemd-run --user --scope --quiet --collect
  --description="Widgetry command" -p LogLevelMax=warning
  --unit=widgetry-cmd-<uuid> -p RuntimeMaxSec=… -p MemoryMax=… -p
  TasksMax=…`. Check whether `--description` keeps the argv out of the
  manager's "Started" line, and whether `LogLevelMax` also suppresses the
  manager's own start and stop messages for scope units.
- **(b) One contained runner per session.** A small GJS helper started once
  per `enable()` in a scope (`--description="Widgetry command runner"`,
  aggregate `MemoryMax` and `TasksMax`). It spawns each command under
  `setsid`. On timeout it kills the process group with `kill -KILL --
  -<pgid>`. It talks to the extension over its stdin and stdout (JSON
  lines).

**Pass criteria for the chosen design:**

- Zero argv text in `journalctl --user` across 100 runs.
- At most 2 journal lines per session (b), or per 100 runs (a).
- After the probe, `systemctl --user show -p MemoryMax,TasksMax <unit>`
  returns the requested values, or the README says the limits are
  unavailable on that system.
- Detached grandchildren die at the timeout.
- Unit names use `GLib.uuid_string_random()`, never counters.

The probe runs **with the same properties** and reads them back. If no
design passes, Phase 1 ships with the `timeout` runner only and the README
drops the containment sentence.

### 6.5 Remaining design (unchanged from revision 1)

- **Runner.** 64 KiB output cap, at most 4 concurrent runs, at most 1 per
  widget.
- **Backoff.** After 3 failures, doubling up to 10 minutes.
- **Preview.** Results are published to
  `$XDG_RUNTIME_DIR/widgetry/commands/<id>.json`, so prefs never re-runs a
  command.
- **Prefs UI.** Approve, Revoke and "Run once".
- **CLI.** `widgetry add command -- PROG ARGS`, `command list|approve|revoke`,
  and TTY confirmation via Minor 7.
- **Acceptance tests.** Config rules; hash and HMAC stability; parser;
  runner with real local processes; unapproved commands never spawn; card
  states; prefs approval flow; CLI; harness; local containment test skipped
  without a user manager.

---

## 7. Later milestones (designs kept from revision 1)

- **M2 Interactivity.**
  - Reactive only for widgets that have actions. Hit regions come from the
    model. Use raw `button-release-event`, `enter-event` and `leave-event`,
    not `ClickAction` (gone in 51) or `ClickGesture` (missing in 46).
  - Actions: MPRIS controls, launch an app, open a URI, run an approved
    command, "Edit widget…".
  - Risks:
    - Desktop-icon extensions (Ubuntu default) take the clicks.
    - Reactive cards block the background right-click menu over their area.
    - No keyboard access.
    - "Dim while busy" depends on unverified Mutter focus semantics: test
      in the harness first.
- **M3 Template widget and `.conkyrc` import.**
  - A Conky-subset parser with no eval.
  - Variables registered with arg schemas.
  - Pango attributes built programmatically (no markup strings).
  - Safe conditionals.
  - `${exec ID}` refers to an approved Command widget.
  - The importer extracts `conky.text` and whitelisted `conky.config` keys
    without running Lua, turns `exec*` into unapproved Command widgets, and
    produces an import report.
- **M4 Stacks, sizes, to-do, photos, gallery previews.**
  - Stack: 2–6 member ids, rotation, max-member height.
  - Sizes: width presets plus density rules (honest Partial).
  - To-do: item list in config, checked state in a file written only by
    the extension.
  - Photo: local folder.
  - Gallery: previews rendered with fixtures.
- **M5 Data sources.**
  - Swap; CPU frequency and governor.
  - Multiple batteries with time remaining.
  - Per-interface network, IP and SSID via NetworkManager.
  - hwmon picker; per-device disk I/O; process I/O and time sort.
  - Audio volume: the source is to be decided; the Shell's `Gvc` typelib is
    private.
  - RSS; file tail; on-battery multiplier; gettext localisation.

---

## 8. Minor findings mapped

| # | Phase | Action |
|---|---|---|
| 1 version range | 0b | Keep `gnome-shell < 52` in step with metadata |
| 2 flat copies | **0a task 3** | Same commit as the module split |
| 3 weather directory 0755 | **0a task 7** | `ensurePrivateDir` chmods to 0700 |
| 4 UTF-8 splits | **0a task 7** | Concatenate bytes, decode once |
| 5 spawn cost | 1 | 2 s floor until measured |
| 6 timing env | **0a task 7** | Documented in manual tests |
| 7 TTY detection | 0b | `GLib.log_writer_supports_color` |
| 8 prefs runs host tools | 0b | Documented |
| 9 metainfo addon | 0b | Consider |
| 10 leftover pycache | 0b | `%posttrans` or document |
| 11 UA version | 0b | From metadata |
| 12 `.xml` slideshows | – | Out of scope; README already says so |

---

## 9. Risk register (Phase 0a)

| Risk | Mitigation |
|---|---|
| The golden check surfaces many Python/JS differences | Expected; that is its purpose. Fix them in JS. Cap the time spent: unresolved differences go to the known-differences file with reasons and appear in the report. They don't block the gate if each is justified. |
| The async refactor changes first-frame behaviour | Placeholders are covered by the golden "no data" cases and by the harness "no `undefined`" check |
| The harness can't run in the CI container | Exit 77, a visible CI warning, and artefacts from local runs in the report |
| The thermal zone choice differs from Python's | Same selection order. Fixture cases for "cpu zone present" and "only acpitz". |
| Moving the calendar copy breaks the Python preview | Python reads the new path with the old one as a fallback. The test is updated. |
| Scope creep (prefs and CLI temptations) | Out of scope by definition. The gate report lists anything extra as a defect. |

---

## 10. Phase 0a task list (ordered and gated)

**Conventions:**

- Work on branch `feat/extension-core` from `main`.
- Run every command from the repo root.
- Commit after each task with its acceptance check green. Don't push.
- Use `dist/phase0a/` for gate artefacts. It is gitignored through `dist/`.
- **(gate)** means: stop and report if it fails.

| # | Task | Commands | Acceptance check |
|---|---|---|---|
| 1 | **Baseline.** Record the current state. | `git switch -c feat/extension-core`; `mkdir -p dist/phase0a`; `tests/headless.sh 2>&1 \| tee dist/phase0a/baseline.log` | Passes (about 290 cases plus `GTK_SMOKE_OK`). Note any gjs skips in `REPORT.md`. |
| 2 | **JS test runner.** `tests/js/runner.js`, one trivial `tests/js/runner.test.js`, and `tests/test_js.py` that runs it. | `gjs -m tests/js/runner.js`; `python3 -m pytest tests/test_js.py` | Runner prints `ok` lines and exits 0. A deliberately failing test (temporary) exits 1. pytest passes. |
| 3 | **Module split (A1).** Move the files into `lib/` and `shell/`. Slim `extension.js` to the `Extension` subclass. Fix all imports, including tests and smoke scripts. Update `packaging/stage.sh` and `scripts/widgetry-extension.sh install` to copy `lib/` and `shell/`. Add `tests/js/imports.test.js`. Create `TextDecoder` lazily. | `gjs -m tests/js/runner.js`; `for f in gnome-extension/*.js gnome-extension/*/*.js; do node --check "$f"; done`; `python3 -m pytest tests/test_packaging.py tests/test_install.py tests/test_metadata.py`; `tests/headless.sh` | Everything green. `stage.sh` output contains `lib/render.js` and `shell/desktop.js` (assert in `test_packaging.py`). No behaviour change. |
| 4 | **Config normalization (A2).** `lib/config.js` with `normalizeConfig` and `defaultConfig`. Id regex, dedup, drop invalid ids. Schema stays 1. | `gjs -m tests/js/runner.js` (new `config.test.js`) | Tests cover: an invalid id is dropped; `../x` is dropped; a duplicate keeps the first; an unknown type is skipped; schema 2 returns `null`; v1 starter round-trips. *Should:* `validateConfig` plus `python3 -m pytest tests/test_config_oracle.py` (corpus agreement with `model.py`). |
| 5 | **Golden models from Python (A3).** `model_inputs.json`, `model_contract.json`, `tests/golden_models.js`, `tests/test_golden.py`. Fix `cards.js:206` to use the injected `now`. Reconcile the mismatches. | `python3 -m pytest tests/test_golden.py --regen-golden` (first run only); then `python3 -m pytest tests/test_golden.py -v` | All 23 types are covered. JS equals Python under the contract for every case, or the case is in `model_known_differences.json` with a reason. Running at two different system times and TZs gives identical results (the test sets TZ itself). The report lists the mismatches fixed. |
| 6 | **Process cleanup (A5).** `runCommand` cancellation semantics, `-2` handling in `systemUpdates` and the flatpak loops, the process registry, `Providers.destroy()`, the `Throttle` destroyed guard, and the `Desktop.destroy()` nulling. Hermetic flags in JS (section 4.3). | `gjs -m tests/js/runner.js` (new `cleanup.test.js`, `providers.test.js`) | The six tests in section 4.7 pass. A `NO_HOST_ACCESS` test shows `netperf()`, `updates()`, `devices()` and `nvidia()` spawn nothing (via an injected runner that counts calls). |
| 7 | **Main-loop work (A4).** Everything in the section 4.6 table, including the calendar move (Python reader updated), `WIDGETRY_DEBUG_TIMING`, and the rebuild diff. Add `tests/perf/snapshot_bench.js`. | `gjs -m tests/perf/snapshot_bench.js` (before, using `git stash` or the previous commit, and after); `gjs -m tests/js/runner.js`; `python3 -m pytest tests/test_extended.py tests/test_golden.py`; `tests/headless.sh` | The thermal zero-read test and the single-flight tests pass. The bench numbers are recorded in the commit message. The widened grep (`grep -rnE "file_get_contents\|enumerate_children\(\|query_filesystem_info\(\|file_test\(\|file_read_link\(\|replace_contents\(\|file_set_contents\(\|load_contents\(\|query_info\(\|query_exists\(\|next_file\(\|communicate_utf8\(\|spawn_sync" gnome-extension/`) shows only `lib/io.js` async wrappers, test-only paths, or the `pixbufToSurface` exception, each justified in `REPORT.md`. |
| 8 | **EGO zip (A7).** `scripts/make-zip.sh` and the allow-list test. | `scripts/make-zip.sh`; `unzip -l dist/widgetry@brent-holden.github.io.shell-extension.zip \| tee dist/phase0a/zip.txt`; `python3 -m pytest tests/test_packaging.py -k zip` | The zip contents equal the allow-list exactly (section 4.9). |
| 9 | **Headless Shell harness (A6).** `tests/shell/run.sh`, the helper and the config. Install from the zip. Add the CI step with the 77-skip wrapper and the artefact upload. Add `mesa-dri-drivers` to CI. Wire it into `scripts/verify.sh`. | `tests/shell/run.sh; echo "exit=$?"` | Exit 0 locally. `dist/phase0a/harness/` holds `desktop.png`, `shell.log`, `timing.txt` and `result.json` with `ok: true`. Every assertion in section 4.8 runs, including reposition-without-rebuild and disable/re-enable. No `JS ERROR` or `could not update/draw`. Max JS callback under 16 ms. |
| 10 | **(gate) G1.** Run the full suite and write `dist/phase0a/REPORT.md` (section 4.11). | `tests/headless.sh 2>&1 \| tee dist/phase0a/final.log`; `gjs -m tests/js/runner.js \| tee dist/phase0a/js.log`; `tests/shell/run.sh`; `scripts/make-zip.sh` | All green (the harness may be exit 77 **only** in CI, never locally). The report is complete. Python is still present and its tests pass. |
| 11 | **Docs (A8).** README per section 3.4. `docs/manual-tests.md`: the timing check via `environment.d`, the NFS disk check, the X11-session smoke test (GNOME 46–48), the calendar copy location, and the harness instructions. `PLAN.md`: "Delivered in the extension core (Phase 0a)" plus a pointer to this file for 0b and 1. | `git diff --stat README.md docs/manual-tests.md PLAN.md` | The README still says "does not claim feature parity". It has the roadmap bullets and the measured performance line (or none). No EGO install section. No mention of prefs as existing. |
| 12 | **(gate) Final.** Re-run task 10's commands after the docs commit. Update `REPORT.md`. | as in task 10 | Green. The report's Should-items-skipped list is accurate. Stop. Phase 0b is a separate session. |
