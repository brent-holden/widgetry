# Widgetry: extension-first migration and parity plan

> **Historical (completed).** Widgetry 1.0 removed the CLI, the Python editor
> and packaging; section references in code comments still point here.

Status: revision 4 (Phase 0b revised after `docs/PHASE0B_PLAN_REVIEW.md`).

- Phase 0a is **merged** (`c80f85c`; see `dist/phase0a/REPORT.md`).
- Section 5 is the detailed Phase 0b plan, written against `c80f85c`.
- Sections 1–4 and 10 were written against `4ca2210` (0.3.1). Their line
  references point at that commit.

| Phase | What | When |
|---|---|---|
| 0a | Extension core: module split, JS config normalization, golden models from Python, main-loop work, correct `disable()`, headless Shell harness, EGO zip | **Done** (merged `c80f85c`) |
| **0b-1** | Corrected config writer, Shell-free scene, preferences window (forms for all 23 types, places read-only), "widgets are off" banner, real-host smoke test, Ubuntu 24.04 job. Python stays. Merged to `main` with **no release**. | **This session** (section 5.10) |
| 0b-1b | Geocoding, the city chooser, preview extras | This session if time allows after the Musts, otherwise the first item next session; always before G-0b1 (section 5.10b) |
| 0b-2 | GJS CLI and launcher, packaging, frozen oracles, Python retired | Next session, after gate G-0b1 and the owner's sign-off (section 5.11) |
| 1 | Command widget (Conky `exec` family) | After 0b, plus a containment spike |
| M2–M5 | Interactivity, online data (market watch, HTTP/JSON, GitHub), templates and `.conkyrc` import, stacks and sizes, data sources | Later |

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
| **M3** CLI and zip layout contradict each other | **Accepted, Phase 0b** | The CLI lives outside the extension directory and dynamically imports `lib/` from the active extension. Section 5.5. |
| **M4** schema v2 unnecessary | **Accepted** | Verified: `extension.js:157` returns `null` for unknown types and `:220` filters them out. `model.py:420-422` raises `SchemaError` and `:735-736` makes the store read-only. Additive widget types stay at `schema_version: 1`. The backup and lowest-version-write logic is dropped. |
| **M5** prefs canvas clamped to 576 px; prefs lifecycle | **Accepted, Phase 0b** | Phase 0b prototypes the canvas on an unclamped `Adw.NavigationPage` first, and tears down all sources on `close-request`, with a test. Section 5.4. |
| **M6** concurrent writers lose updates | **Accepted, Phase 0b** | etag-guarded writes (`replace_contents_async` with the last etag, retry on `WRONG_ETAG`). No implicit pruning of approvals. Sections 5.3 and 6.3. |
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
| Web data (`curl`, `rss`) | yes | News | Weather | Partial (Command) | M2b HTTP/JSON value widget. M5 RSS. |
| Stock quotes (`stock`) | yes (its Yahoo feed broke years ago) | Stocks | none | Partial (Command) | **M2b Market Watch**: crypto keyless; stocks and indices with a user-supplied provider key. Quotes are delayed per provider. |
| GitHub (`github_notifications`) | notifications count | no | none | Partial (Command, e.g. `gh api`) | **M2b GitHub activity** widget (commits, contribution heatmap; token in the keyring) |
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
| Stocks | yes (price, change, intraday chart) | none | Partial (Command) | **M2b Market Watch**: list or ticker with sparkline. Stocks need the user's own API key; quotes are delayed. Partial until then. |
| News | yes | none | Partial (Command) | M5 RSS. Apple News **won't do**. |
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

## 3. Phase 0a scope (delivered)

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

### 3.3 Not in Phase 0a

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

## 5. Phase 0b: Widgetry becomes a single GNOME Shell extension

Phase 0b replaces the Python editor with the extension's preferences window,
replaces the Python CLI with a GJS CLI, makes the packages extension-plus-CLI
with no Python, and finally deletes the Python runtime. This section is
revision 4. It was written against `main` at `c80f85c` and revised after
`docs/PHASE0B_PLAN_REVIEW.md` (which reviewed `b629d1e`, the same code).

### 5.0 Phase 0b changes after review

Every Blocker and Major has a decision. The key claims were re-checked as the
coordinator asked (results in 5.1, notes N14–N17).

| Finding | Decision | Evidence or change |
|---|---|---|
| **B1** `REPLACE_DESTINATION` disables the etag check | **Change accepted. Root cause rejected, and a second, real gap added.** | **Re-run (N14).** With a private HOME and `XDG_RUNTIME_DIR` on **btrfs** (`/var/tmp`) and **tmpfs** (`/tmp`), `PRIVATE` and `PRIVATE\|REPLACE_DESTINATION` behaved **identically**: `WRONG_ETAG` when the external write landed in a later mtime tick, and a **silent overwrite with either flag** when it landed in the same tick. The GIO local etag is the mtime only (`sec:usec:nsec`). The review's ext4 contrast is most likely that timing effect. **Still:** drop `REPLACE_DESTINATION` (unneeded, and the safe default for symlinked configs, N15). Add our own pre-write stamp check (etag **plus inode, device, size**) that catches same-tick rename writes. Store tests use real files and real external writes on both a disk path and tmpfs. Section 5.3. |
| **B2** `prefs.js` ships without `prefs/` outside the zip | **Accepted** | One manifest (`packaging/extension-files.txt`) read by `stage.sh`, `widgetry-extension.sh install` and `make-zip.sh`. Tests assert that every installed tree and the zip equal the manifest. This lands in task 3, before any prefs file exists. The owner checklist names the install method and the re-login (5.9). |
| **M1** 0b-1 too large; preview plumbing unplanned | **Accepted** | The 0b-1 scope is the coordinator's list (5.0.1). Geocoding, the city chooser and preview extras move to **0b-1b**, which must land before G-0b1. The canvas-width check is a regression check only, and real layout gates are added (Minor 9). |
| **M2** the Python side can still lose an update | **Accepted** | `atomic_write` returns the signature from `os.fstat` before `os.replace`. `load` takes the signature by `fstat` on the read fd. The CLI holds the lock across load, change and save, so "retry once" is gone. Lock-timeout behaviour is defined in both languages. Section 5.3. |
| **M3** prefs-host lifecycle wrong or missing | **Accepted** | **Verified in the host sources.** 46 (Ubuntu `gnome-shell-common`, `extensionPrefsDialog.js`) calls `prefsObj.fillPreferencesWindow(this)` **without `await`** and then checks `visible_page`. 51 awaits it. Both have `IDLE_SHUTDOWN_TIME = 2` (`dbusService.js`). 51 releases its hold on `close-request` (`extensionsService.js:154-157`) and throws `Already showing a prefs dialog` (`:133`). **So:** pages are added synchronously; every change is saved as it happens; close only starts the remaining work and returns `false`; R1 is rewritten. Section 5.4.6. |
| **M4** fragile stale lock | **Accepted** | The lock holds `{pid, boot_id, start_time}`. It is stale on a boot-id mismatch, or when the pid is gone or reused. mtime applies only to an unreadable lock. It is broken by `rename` plus a content check. The directory is created (0700) first. Shared test vectors for both languages. Section 5.3. |
| **M5** shallow smoke test | **Accepted** | The smoke test loads the host gresource and the private typelibs in plain gjs. It constructs the **real `ExtensionPrefsDialog`**, which runs the real `prefs.js`, then drives real widgets, injects a real `sleep` child, and models the 2 s exit. It runs in the Fedora and Ubuntu 24.04 jobs. Section 5.4.7. |
| **M6** N4 wrong; harness prefs step should be a Must | **Accepted, with a correction to my own work** | N4 is struck. My revision-3 probe started `dbus-run-session` **before** exporting the temporary environment. The activated prefs host could therefore inherit the real `XDG_RUNTIME_DIR`, and its window probably went to the owner's session. That breach is why N17 (the isolation rule) now exists. The harness prefs step is a Must and asserts that the host's environment is inside `$WORK`. |
| **M7** extract a Shell-free scene | **Accepted** | `lib/scene.js` is extracted from `shell/desktop.js` and used by both the extension and prefs. A `lib/calendar-copy.js` reader is added. Task 6. |
| **M8** interop test proves little | **Accepted** | Paced writers (GJS store, an editor-shaped Python writer, the real Python CLI), a 5 ms watcher that asserts values never go backwards, contention counters that must not all be zero, and about 50 ops per writer. |
| **M9** 0b-2 launcher assumptions wrong | **Accepted** | The launcher logic is rewritten with the reviewer's verified behaviour. `OpenExtensionPrefs` works after an upgrade before re-login. On a fresh install, queue through settings, remove the UUID from `disabled-extensions`, and handle `disable-user-extensions`. Handle "Already showing". `StartupNotify=false`. Section 5.5. |
| **M10** release of 0b-1 | **Accepted (coordinator's decision)** | 0b-1 merges to `main` with **no GitHub Release and no version bump**. Each release has exactly one editor. Checkout users see both during the overlap, and the README explains which one to use (5.8). |
| Minor 1–14 | Accepted, except where noted | Mapped in 5.0.2 |

#### 5.0.1 Split

| Part | Contents | When |
|---|---|---|
| **0b-1 (all Musts)** | Store (corrected), minimal Python changes, paced interop test, `lib/scene.js`, `zones.js`, declarative option spec, `prefs.js` with synchronous pages: canvas, list, common editor, data-driven forms for all 23 types (weather and sky places read-only), presets, appearance, external reload, read-only banner, "widgets are off" banner, teardown under the 2 s exit, real-host smoke test, install-manifest parity, Ubuntu 24.04 job, harness prefs step, docs | **This session** |
| **0b-1b** | Geocoding in `lib/weather.js`, the city chooser in the weather and sky forms, their parity tests, and preview extras (album art through the scene art loader) | This session **only if** every 0b-1 Must has passed; otherwise the **first item next session**. It is always before G-0b1 and before any deletion. |
| 0b-2 | GJS CLI and `widgetry gui` launcher, packaging, frozen oracles, ported tests, **Python deletion**, version 0.4.0 | After G-0b1 and the owner's sign-off |

Phase 0b makes **no parity claim**.

#### 5.0.2 Minor findings

| # | Decision |
|---|---|
| 1 | Add a SpiderMonkey 115 feature regex to `imports.test.js`: `\.union\(`, `\.intersection\(`, `\.difference\(`, `\.symmetricDifference\(`, `\.isSubsetOf\(`, `Promise\.withResolvers`, `Object\.groupBy`, `Map\.groupBy`, `Iterator\.from`, `\.values\(\)\.(map\|filter\|take\|drop)\(`. The Ubuntu job is a **Must** and must be green. |
| 2 | Recorded in the report. A GNOME 46 Shell harness is a later stretch goal, not 0b. |
| 3 | R5 is dropped as a work item. Tolerant parsing stays. |
| 4 | `resolveZone` treats `Z` and `L` alike and picks the first match in **code-point** order (`<` on strings, never `localeCompare`). Parity fixtures use only names that resolve the same with or without backzone. |
| 5 | Line references fixed: `gtk_smoke.py` **78-105** (canvas) and **107-224** (list and forms); `model.py:237-251` (`resolve_zone`); revision-2 table pointers corrected (M3 → 5.5, M5 → 5.4, M6 → 5.3). |
| 6 | `store.js` honours `WIDGETRY_CONFIG` **only when `WIDGETRY_TEST=1`**. The 0b-2 CLI honours it as 0.3.1 did, but prints "the desktop reads <default path>" when it differs from the default. |
| 7 | The harness records `config.json`'s bytes, inode and mtime after its last own write, and asserts they are unchanged at the end. |
| 8 | First run is specified in 5.3 step 0. |
| 9 | Layout gates: the canvas is at least 1000 px wide in a 1100 px window (regression); the default window fits a 1366×768 monitor with the top bar (default `1100×720`, minimum ≤ `1024×640`); editor-subpage groups sit in an `Adw.Clamp`; the reduced canvas is at least 180 px tall. Screenshots go to `dist/phase0b1/`. |
| 10 | The 0b-2 pre-deletion gate re-runs every parity, interop and upgrade suite, and needs the owner's sign-off in `REPORT.md`. Deletion is one revertable commit. |
| 11 | No scriptlet cleanup unless the 0.3.1 → new upgrade test shows unowned `__pycache__`. Add `%posttrans` (and the DEB and Arch equivalents) only then. |
| 12 | `widgetry-extension.sh enable-auto` uses `gjs -c` with `Gio.Settings`. |
| 13 | The calendar preview shows "Events appear after the desktop shows this calendar" until `calendar.json` exists. |
| 14 | M2b note: `Refresh` doesn't strictly need 0b-2 (`gdbus` works). Add `gir1.2-secret-1` (Debian) and `libsecret` (Fedora, Arch) to M2b's dependency list. |

### 5.1 Phase 0b planning notes (decisions and risks)

| # | Decision or risk | Evidence or reason |
|---|---|---|
| N1 | Canvas on a pushed `Adw.NavigationPage`, not in an `Adw.PreferencesPage` | Reproduced three times. A `PreferencesGroup` gives 576 px; a pushed `NavigationPage` gives the full width (1100×734). `push_subpage` is Adw 1.4+. |
| N2 | The prefs host can import `lib/` | Verified. `shell/*.js` cannot (St, Main), hence `lib/scene.js` (M7). |
| N3 | The activated prefs host inherits the **bus daemon's** environment | So test buses must be started *after* exporting the private environment (N17). The harness bus needs a `<servicedir>` holding only a copy of `org.gnome.Shell.Extensions.service`. |
| ~~N4~~ | *Struck.* Window enumeration works when the host is properly isolated (review M6) | See M6 above |
| N5 | JSON config, no GSettings, no `settings-schema`, no `schemas/` in the zip | Revision 2, section 4.2 |
| N6 | Concurrency = lock + fresh read + operation replay + stamp-checked write | Section 5.3 |
| N7 | The extension never writes `config.json` | Static scan plus the harness byte/inode/mtime check (Minor 7) |
| N8 | Both editors coexist during 0b-1 (checkout builds only; M10) | Python is made conflict-safe (5.3). The Python editor reloads with a toast on conflict. |
| N9 | The CLI is outside the extension and loads `lib/` from the active extension, with `LIB_API` | 0b-2 |
| N10 | Launcher = `widgetry gui` | 0b-2, rewritten (M9) |
| N11 | Time zones come from `tzdata.zi` (zones and links), first match in code-point order | Minor 4 |
| N12 | Python retirement needs the owner's real-session sign-off | Agents never touch the real session (N17) |
| N13 | The M2b ideas don't change Phase 0b | `validateConfig` rejects unknown option keys, so no secret can enter `config.json` |
| **N14** | **GIO's local etag is the mtime only.** A rename-style write in the same timestamp tick is undetected, whatever the flags. | My re-run: a same-tick write gave a silent overwrite on btrfs and on tmpfs with both flag sets. A later-tick write gave `WRONG_ETAG` with both. The store therefore compares `{etag, unix::inode, unix::device, standard::size}` immediately before writing (5.3 step 7). **Residual:** an in-place, same-size, same-tick write by a non-Widgetry program between that check and the rename is undetectable. This is documented. |
| **N15** | **No `REPLACE_DESTINATION`** | It isn't needed with an etag. Without it, GIO writes through a symlinked `config.json` (dotfile managers) instead of replacing the link; tested in `store.test.js`. Python's `os.replace` still replaces the link; that is 0.3.1 behaviour and goes away in 0b-2. |
| **N16** | **Prefs pages are added synchronously.** `fillPreferencesWindow` returns `undefined`. | GNOME 46 doesn't await it and errors if `visible_page` is unset (verified in 46's source) |
| **N17** | **Test isolation rule (all tests and experiments, every phase).** | Every run uses: (1) a `mktemp -d` work directory; (2) private `HOME` and every `XDG_*_HOME`, **and a private `XDG_RUNTIME_DIR`** (mode 0700); (3) `unset WAYLAND_DISPLAY DISPLAY DBUS_SESSION_BUS_ADDRESS DBUS_SYSTEM_BUS_ADDRESS AT_SPI_BUS_ADDRESS`; (4) private session and system buses **started after** those exports, with no service activation except an explicit `<servicedir>` allow-list; (5) `WIDGETRY_NO_HOST_ACCESS=1` and `WIDGETRY_WEATHER_OFFLINE=1`. The harness and smoke scripts assert (1)–(4) at start and fail otherwise. The prefs probe also asserts its own environment (M6). |
| R1 | **The prefs host exits 2 s after its last window closes and leaves child processes orphaned.** Async work still running at exit is cut off. If another D-Bus client holds the host, it may linger and be reused. | Save on every change (debounced drags flush within 120 ms). Close kills children synchronously (`force_exit`) and starts any remaining flush. A host exit mid-flush leaves an atomic file and a lock with a dead pid, which the next writer breaks immediately (M4). Guard callbacks against disposed widgets. |
| R2 | The prefs preview runs host probes, as the Python editor did | `NO_HOST_ACCESS` is honoured. Children are killed on close. |
| R3 | One prefs dialog per host process | The owner checklist says to close other extensions' settings first. The launcher (0b-2) explains the error. |
| R4 | libadwaita 1.5, GTK 4.14 and gjs 1.80 floor | The Ubuntu 24.04 job runs unit tests and the **real-host** smoke test. Adw class, SpiderMonkey 115 and GTK version regexes are checks; the job is the proof. |
| R6 | Host gresource and typelib paths differ by distribution | `tests/prefs/host-env.sh` finds `org.gnome.Shell.Extensions.src.gresource` and the `girepository-1.0` directory containing `Shew` (Fedora `/usr/lib64/gnome-shell/…`, Ubuntu `/usr/lib/x86_64-linux-gnu/gnome-shell/…`). It exits 77 if either is missing, and CI treats 77 as a failure for the two jobs that install `gnome-shell`. |

### 5.2 Target layout after 0b-1

```
gnome-extension/
  extension.js  metadata.json  stylesheet.css
  prefs.js            ExtensionPreferences shim: fillPreferencesWindow(w) { buildPreferences(w, {...}); }  (returns undefined)
  lib/   + store.js (writer)  scene.js (placement, data wiring, tick budget)  calendar-copy.js (reader)
         + zones.js  optionspec.js (declarative per-type option table)
  shell/   desktop.js keeps actors, Main.layoutManager, signals and paint; uses lib/scene.js
           calendar.js unchanged (writer of the copy)
  prefs/   editor.js  canvas.js  forms.js  dialogs.js  registry.js  testhooks.js
packaging/extension-files.txt   the single list of shipped extension files (B2)
```

Import rules (in `tests/js/imports.test.js`):

- `prefs.js` and `prefs/` import nothing from `gi://St|Clutter|Meta|Shell`
  or `resource:///org/gnome/shell/`. The one allowed `resource:///` import is
  the host's `prefs.js`, and only in `prefs.js`.
- `prefs/editor.js` imports no `resource:///` at all.
- `lib/` imports no Gtk, Gdk or Adw.
- Adw 1.6+ class regex.
- SpiderMonkey 115 regex (Minor 1).
- N7 scan.

### 5.3 Concurrent writers: `lib/store.js` and the Python side

**Writers.**

- 0b-1: prefs, the Python editor and the Python CLI.
- 0b-2: prefs and the GJS CLI.
- Always: text editors.
- Never: the extension.

**Operations.** Writers apply operations, not snapshots. Each op is a
function `(config) → void` that edits by widget id: `setField`, `setOption`,
`addWidget`, `removeWidget`, `move`, `setAppearance`, `applyPreset`. Drag
moves coalesce per widget and flush at most every 120 ms. Every other op
flushes immediately (R1).

**Flush protocol (GJS).**

0. **Directory and first run.**
   - `ensurePrivateDir(dirname)` with mode 0700.
   - If `config.json` is missing, the in-memory config is `defaultConfig()`
     (the starter layout). The first write passes `etag = null` and expects
     the file still to be missing: a stamp check of "absent" in step 7.
1. **Lock.** `Gio.File.create_async('config.json.lock', PRIVATE)`, then
   write `{"pid":P,"boot_id":B,"start_time":T,"tool":"prefs|cli|python-editor|python-cli"}`:
   - pid from `new Gio.Credentials().get_unix_pid()`
   - `B` from `/proc/sys/kernel/random/boot_id`
   - `T` from field 22 of `/proc/<pid>/stat`
2. **On `EXISTS`,** read the lock. It is **stale** if `boot_id` differs, or
   `/proc/<pid>` is gone, or its field 22 differs from `start_time`. An
   empty or unparsable lock is stale only if its mtime is more than 30 s
   old (a crash between create and write).
   - **Break it by rename** to `config.json.lock.stale.<GLib.uuid_string_random()>`.
     Re-read the renamed file. If its contents equal what was examined,
     delete it and retry the create. Otherwise move it back with
     `move(…, NONE)`, which fails if a lock already exists, and wait.
   - A live lock means wait 25 ms, doubling to 200 ms.
   - **After 2 s,** GJS keeps the ops queued, shows the toast "Waiting for
     another Widgetry window to save…", and keeps retrying every 1 s. It
     never drops ops.
3. **Fresh read.**
   - `query_info` (`etag::value,unix::inode,unix::device,standard::size`),
     then `load_contents_async`, then `query_info` again.
   - If the two stamps differ, repeat (at most 3 times).
4. **Validate** (`validateConfig`, `MAX_CONFIG_BYTES`). If the file is
   invalid, or `schema_version` is greater than 1, the store becomes
   **read-only**: release the lock and write nothing. The UI shows the
   read-only banner.
5. **Replay** the queued ops on the fresh config. Ops on vanished widgets
   are dropped and reported.
6. **Validate** the result.
7. **Pre-write stamp check.** `query_info` again. If it isn't equal to the
   step 3 stamp, the file was changed by something that ignores the lock:
   go back to step 3, so our ops are replayed on top of the other change and
   it is kept (at most 3 times). After that, keep the ops queued and report
   "The configuration keeps changing; will retry".
8. **Write.** `replace_contents_bytes_async(bytes, etag_from_step_3, false,
   PRIVATE)`, **without `REPLACE_DESTINATION`** (N15). `WRONG_ETAG` → step 3.
9. **Unlock.** In a `finally` block, delete the lock only if its contents
   are still ours.

**Python side (0b-1; removed in 0b-2).**

- `model.py` gets `config_lock(path, *, timeout=2.0)`, a context manager
  using the same lock-file protocol (`os.open(O_CREAT|O_EXCL|O_WRONLY,
  0o600)`, the same JSON, the same staleness check, rename-break and backoff).
  It creates the directory (0700) first. On timeout it raises
  `ConfigError("configuration is busy")`.
- `atomic_write` returns `(st_dev, st_ino, st_size, st_mtime_ns)` from
  `os.fstat(fd)` **before** `os.replace`. Those values survive the rename.
- `ConfigStore.load` opens the file and takes the signature by `fstat` on
  that fd, then reads from it.
- `ConfigStore.save(*, locked=False)`:
  - takes `config_lock` unless `locked`
  - `os.stat` the path (or "absent")
  - if that differs from the loaded signature, raises `ConfigConflict` (a
    new `ConfigError` subclass) and writes nothing
  - otherwise it writes and stores the returned signature
- `window.py._save_store` uses the store's signature and never a later
  `stat()` (`window.py:850-852`). `_commit` handles two errors:
  - `ConfigConflict`: reload with `_reload_external_config(force=True)` and
    toast "Changed elsewhere. Your last change was not saved."
  - `ConfigError("busy")`: toast "Another Widgetry window is saving; try
    again". The in-memory change remains and is saved by the next commit.
- `cli.py` write commands wrap **load → change → save(locked=True)** in one
  `config_lock`. On busy they exit 75 with the message.

**Shared lock test vectors.** `tests/fixtures/lock_vectors.json` lists lock
contents, a fake `/proc` and boot id, and the expected stale or live
verdict. Both `store.test.js` and `test_model.py` read it, with an injected
`/proc` root.

**Tests** (real files only; the hook writes with `GLib.file_set_contents`
or opens the file in place; nothing mocks GIO writes). Each JS test runs
twice, in a `mktemp` directory under `/var/tmp` (disk) and under `/tmp`
(usually tmpfs):

| Test | File |
|---|---|
| Interleaved ops from two stores in one process all land | `store.test.js` |
| An external rename-write in a **later** tick, between read and write, causes a retry; both changes survive | store.test.js |
| An external rename-write in the **same** tick (no sleep) is caught by the inode check; both changes survive | store.test.js |
| An external in-place write of a different size is caught by the size check | store.test.js |
| A live lock (our own pid in a child `sleep`) waits. A dead-pid lock, a wrong-boot-id lock and a reused-pid (start-time mismatch) lock are broken. An unreadable fresh lock waits, an old one is broken. The double-breaker race (two breakers, injected interleaving) leaves exactly one owner. | store.test.js, plus vectors |
| A missing directory and file trigger the first-run write with `etag = null`; the directory is 0700 and the file 0600 | store.test.js |
| A symlinked `config.json` is written through: the link is kept and the target is updated (N15) | store.test.js |
| An invalid file or schema 2 makes the store read-only, and the file is byte-identical afterwards | store.test.js |
| Drag coalescing: 50 moves in 1 s cause at most 10 writes, with the final position correct (fake clock) | store.test.js |
| A lock timeout keeps ops queued and they land after release | store.test.js |
| `ConfigConflict` on an external change; the signature comes from `fstat` before the rename; the CLI holds the lock across load/save (a held lock makes `widgetry set` wait, then exit 75 after 2 s) | `test_model.py`, `test_cli.py` |
| **Paced interop:** see below | `tests/test_store_interop.py` |

**Paced interop** (`tests/test_store_interop.py`, about 3 s). Four
processes run concurrently on one temporary config containing widgets A, B
and C:

1. **GJS store writer** (`tests/interop/gjs_writer.js`): 50 ops setting A's
   title to `A<n>`, with a random 0–20 ms delay between ops.
2. **Editor-shaped Python writer** (`tests/interop/py_editor.py`): one
   `ConfigStore` loaded once, 50 times set B's title to `B<n>` and `save()`.
   On `ConfigConflict` it reloads and re-applies `B<n>`. Random 0–20 ms
   delay.
3. **Python CLI writer:** 50 sequential `python3 -m widgetry --config F set
   C title C<n>` calls.
4. **Watcher** (`tests/interop/watch.py`): reads the file every 5 ms and
   parses it (every read must be valid JSON). It asserts that each widget's
   counter **never decreases** between observations.

At the end:

- The file has `A49`, `B49` and `C49`.
- No observation ever went backwards.
- Each writer prints `{lock_waits, conflicts, stamp_retries}`. The test
  **fails if the sum is 0**: no contention means the test proved nothing.

### 5.4 Preferences window (0b-1)

**5.4.1 Structure (N1, N16).** `buildPreferences(window, ctx)` runs
synchronously:

- **Window size.** It sets the default size to `1100×720` (Minor 9).
- **Pages are added before returning.** It adds **"Widgets"** and
  **"Appearance"** `Adw.PreferencesPage`s, with placeholder rows, before
  returning. The store's async load then fills them in.
- **"Widgets" page:**
  - banners: "Desktop widgets are off" (5.4.4) and read-only configuration
  - a "Desktop preview" row that pushes the canvas `NavigationPage`
  - the widget list: rows with icon, title, the `window.py:252` subtitle,
    an enable switch, and Move up/down suffix buttons
  - **Add widget** (an `Adw.Dialog` catalog of the 23 types with
    descriptions)
  - **Remove**, confirmed with an `Adw.AlertDialog`
  - activating a row pushes the **editor subpage**
- **Editor subpage:** a `NavigationPage` with a reduced canvas at least
  180 px tall. Below it, an `Adw.Clamp` holds:
  - the common group: title, display, corner, margins, width, refresh,
    enabled (`window.py:386-470`)
  - the type's options group from `prefs/forms.js`
- **"Appearance" page:** theme, accent, scale, opacity, frosted glass
  (`window.py:1104-1160`).
- **Header menu:** presets (with a replace confirmation), open the
  configuration folder, About.

**5.4.2 Declarative option spec (`lib/optionspec.js`).** One table drives
the prefs forms (0b-1) and the 0b-2 CLI `set option.NAME` help:

- **Row shape.** For each of the 23 types it lists rows of the form
  `{key, kind: 'switch'|'choice'|'int'|'text'|'path'|'host'|'zones'|'place', label, choices?:[[value,label]], min?, max?, invalid?: message}`.
- **Labels and choices** are copied from `window.py:470-850`.
- **Coverage test.** `optionspec.test.js` asserts that the option keys in
  the spec equal the keys in `WIDGET_DEFAULTS` for every type, and that
  every choice value is accepted by `validateConfig`.
- **Weather and sky (`kind: 'place'`)** show the current place read-only in
  0b-1 ("Change the city in the Widgetry app"). 0b-1b makes them searchable.
- **Zones** use `resolveZone`, and invalid entries show a toast and are not
  applied.
- **The netperf host** uses `config.js`'s host rule.

**5.4.3 Shared scene (`lib/scene.js`, M7).** Extracted from
`shell/desktop.js:350-528`:

- `cardOrigin`, `marginsFor`, `nearestAnchor` and `placeCard(widget, height,
  workArea, scale)`. These are the `_position` math and `canvas.py:57-82`.
- `class Scene({stats, providers, weather, calendar, art, clockFormat,
  budgetMs})` with:
  - `setConfig(config)`
  - `tick(now)`: per-tick budget and history recording
  - `entries()` returning `{widget, model, height}`
  - `onChange`
  - `destroy()`
- The calendar source is injected. The extension passes the
  `shell/calendar.js` adapter. Prefs passes `lib/calendar-copy.js`, which
  reads `$XDG_RUNTIME_DIR/widgetry/calendar.json` asynchronously and
  monitors it.
- The art loader moves to `lib/` (GdkPixbuf plus `pixbufToSurface`). It is
  wired in 0b-1b.
- `desktop.js` keeps the actors, `Main.layoutManager` work areas, monitors,
  signals and paint. `prefs/canvas.js` keeps the `DrawingArea`, the frame
  transform, the hit test and the `Gtk.GestureDrag` handling.

**5.4.4 "Desktop widgets are off" banner.**

- **Triggers.** It runs on open, and on `Gio.Settings` changes to
  `org.gnome.shell` `enabled-extensions` and `disable-user-extensions`.
- **Detection.** It calls `org.gnome.Shell.Extensions.GetExtensionInfo(UUID)`
  over D-Bus.
- **Not enabled:** the banner says "Desktop widgets are off", with
  **Enable**, which calls `EnableExtension(UUID)`.
- **`disable-user-extensions` is true:** the banner says "All extensions
  are turned off", and Enable sets it to false after an `Adw.AlertDialog`
  confirmation.
- **D-Bus call fails:** the banner is hidden.

**5.4.5 Preview data.** Through `Scene`:

- stats `sample(needs)`
- providers (with `NO_HOST_ACCESS`)
- the weather cache
- the calendar copy (with the Minor 13 hint)
- `BackdropManager` with the wallpaper (light and dark URIs, picture
  options)
- `Gdk.Display.get_monitors()`
- the standard top-bar assumption, which stays documented

**5.4.6 Teardown under the 2 s idle exit (R1).**

- **Registry.** `prefs/registry.js` records every source id, signal
  connection on long-lived objects, monitor, cancellable, provider, scene,
  backdrop manager, Settings object and D-Bus proxy.
- **No save on close.** Saving happens as edits happen: every op flushes
  immediately, drags within 120 ms.
- **`close-request`** is connected in `buildPreferences` and returns `false`.
  It:
  1. synchronously starts the flush of any coalesced drag
  2. `force_exit()`s every child process in the providers' registry
  3. removes sources, cancels monitors and cancellables, and disconnects
     signals
  4. leaves only the in-flight store write, which takes milliseconds, to
     finish
- **Late callbacks** check `registry.disposed`.
- **Never `window.destroy()`.**

**5.4.7 Smoke test through the real host (M5).**

**`tests/prefs/host-env.sh`** finds the host gresource and the typelib
directory (R6), exports `GI_TYPELIB_PATH`, and applies the N17 environment.
Then it runs `gjs -m tests/prefs/host_smoke.js` under Xvfb and a private
D-Bus.

**`host_smoke.js` setup:**

1. `Gio.Resource.load(GRESOURCE)._register()`.
2. Import `resource:///org/gnome/Shell/Extensions/js/extensionPrefsDialog.js`.
3. Construct the **real `ExtensionPrefsDialog`** around a fake extension
   object `{uuid, dir, path, metadata, hasPrefs: true, …}`. Check the
   constructor's parameters against both the 46 and 51 sources when writing
   it.
4. `present()` the dialog and wait for its `loaded` signal. That runs the
   real `prefs.js` → `buildPreferences`.
5. Assert that `visible_page` is set **immediately after
   `fillPreferencesWindow` returns** (N16). Assert that the return value is
   `undefined`.

**It then drives real widgets:**

- `row.activate()`, then assert that the editor subpage is visible.
- `Adw.EntryRow.set_text('Studio')` plus `emit('apply')` sets the title.
- `Adw.SwitchRow.set_active(true)` sets `show_seconds`.
- `Adw.ComboRow.set_selected(i)` sets the theme.
- `Adw.SpinRow.set_value(310)` sets the width.
- Canvas `Gtk.GestureDrag` `emit('drag-begin', x, y)`,
  `emit('drag-update', dx, dy)` and `emit('drag-end', dx, dy)`: re-anchoring
  to `bottom-left` at `(0, 0)` reaches disk.
- The Add dialog adds `disk`.
- The Remove `AlertDialog` responds `remove`.
- Move up.
- Zones entry `tokyo, New York, Europe/Berlin` resolves, and `Atlantis` is
  rejected.
- Every one of the 23 types adds and builds its form with a non-empty
  layout.
- An external write (a title change) is reloaded with a toast.
- An invalid external file shows the read-only banner and nothing is
  written.
- Each op is on disk **within 200 ms** without closing (CI sets
  `WIDGETRY_TIMING_SCALE=5` because shared runners are slower; the measured
  maximum is still reported).

**Teardown model:**

- `WIDGETRY_PREFS_TEST_PROVIDER=sleep` makes the preview's provider spawn
  `sleep 1000.<random>` through the real `runCommand` registry.
- After `dialog.close()`, quit the main loop **2 s later**, as the real host
  does.
- Then assert:
  - the sleep process is gone (`processesMatching`)
  - no `config.json.lock` remains
  - the last drag is on disk
  - `registry.size === 0`

**Layout:**

- The canvas is at least 1000 px wide at a 1100 px window.
- The window's minimum size is at most `1024×640`.
- The editor groups are clamped and the reduced canvas is at least 180 px
  tall.
- PNG snapshots (a `Gtk.WidgetPaintable` rendered to a texture) of the list
  page, the canvas and one editor go to `dist/phase0b1/`.

`gtk_smoke.py` keeps running unchanged, plus a conflict-toast step
(Python, 5.3).

### 5.5 CLI and launcher (0b-2)

**CLI location and loading.**

- **Packages:** `/usr/share/widgetry/cli.js`, plus `/usr/bin/widgetry`
  (`exec gjs -m /usr/share/widgetry/cli.js "$@"`).
- **Checkout:** `~/.local/share/widgetry/cli.js` and `~/.local/bin/widgetry`.
- **EGO zip:** no CLI (documented). `./install.sh --cli-only` installs just
  the CLI.
- **Loading `lib/`.** `cli.js` searches for the extension directory in
  GNOME Shell's order (`$XDG_DATA_HOME`, then `$XDG_DATA_DIRS`, then
  `/usr/share`) and dynamically imports `lib/` from there. It checks
  `LIB_API`; a mismatch or a missing directory exits 2 with a clear message.

**Commands.**

- **The same set as `cli.py:29-111`:** `gui` (default), `list`, `add`,
  `remove`, `set`, `move`, `preset`, `snapshot`, `weather search|show`,
  `validate`, `path`, `--config`, `--json`, `--version`.
- Output is identical to 0.3.1.
- Writes go through `store.js`.
- `--config` and `WIDGETRY_CONFIG` follow Minor 6.

**`gui` launcher (M9, rewritten with the review's verified behaviour).**

1. **The Shell knows the extension.** `GetExtensionInfo(UUID)` returns a
   non-empty dict whose `path` contains `prefs.js` on disk. This is true
   after an upgrade before re-login, even with `hasPrefs: false`.
   1. If `disable-user-extensions` is true, show an `Adw` dialog: "All
      extensions are turned off. Turn them on?" On confirmation, set it to
      false.
   2. If the extension isn't enabled, call `EnableExtension(UUID)`.
   3. Call `OpenExtensionPrefs(UUID, '', {})`. This works for 0.3.x →
      0.4 upgrades before re-login (verified by the reviewer), whereas
      `gnome-extensions prefs` refuses.
   4. Handle errors. `Already showing a prefs dialog` → "Close the other
      extension's settings window, then try again." Exit 0.
2. **Fresh install before re-login.** `GetExtensionInfo` returns `{}`, and
   `EnableExtension` would return `false`. Through `Gio.Settings`
   (`org.gnome.shell`):
   1. add the UUID to `enabled-extensions`
   2. **remove it from `disabled-extensions`**
   3. if `disable-user-extensions` is true, set it to false (stated in the
      dialog)
   4. show "Log out and back in to finish installing Widgetry. Your widgets
      will start automatically." If there's no display, print it instead.
      Exit 0.
3. **No session bus or Shell:** print "Widgetry runs inside GNOME Shell;
   open it from a GNOME session" and exit 1.

The `.desktop` file has `Exec=widgetry gui` and `StartupNotify=false`.
`widgetry-extension.sh enable-auto` uses `gjs -c` with the same settings
logic (Minor 12).

**Launcher tests (0b-2 task 2).** A fake `org.gnome.Shell` on a private bus
exports `org.gnome.Shell.Extensions`, and a keyfile settings backend is
used. Cases:

- Known and disabled: `EnableExtension` is called, then `OpenExtensionPrefs`.
- Known with `hasPrefs: false` but `prefs.js` present: `OpenExtensionPrefs`
  is called.
- `{}`: `enabled-extensions` gains the UUID, `disabled-extensions` loses it,
  and `disable-user-extensions` becomes false.
- "Already showing": the message is shown.
- No bus: exit 1.

**Oracle.** `tests/test_cli_parity.py` runs every `test_cli.py` scenario
against both CLIs and asserts identical output and files.

### 5.6 Freezing the oracles and porting Python tests (0b-2)

Unchanged from revision 3:

- **Frozen:** `test_golden.py` becomes `golden.test.js` against the
  committed `models.json`. The `test_config_oracle.py` verdicts become
  `config_corpus.json`.
- **Ported to GJS tests:** `test_model`, `test_stats`, `test_extended`,
  `test_render` (geometry now in `scene.test.js`), `test_weather`,
  `test_backdrop` and `test_cli`.
- **Replaced:** `gtk_smoke.py`, by the host smoke test.
- **Kept in pytest:** the install, packaging, metadata, harness and JS
  wrapper tests.
- Every Python test function is mapped in `docs/phase0b2-test-mapping.md`.

### 5.7 Packaging (0b-2; install-path parity for `prefs/` already in 0b-1)

As in revision 3, with these changes:

- `stage.sh`, `widgetry-extension.sh` and `make-zip.sh` already read
  `packaging/extension-files.txt` (0b-1 task 3).
- The `%posttrans`, DEB `postinst` and Arch `post_upgrade` cleanup is added
  **only if** the 0.3.1-upgrade test finds unowned `__pycache__` (Minor 11).
- The `.desktop` file gets `StartupNotify=false`.
- `metadata.json` gets `version-name` 0.4.0 and the new description.
- No `settings-schema`.
- Python dependencies are dropped. `gnome-shell` stays at `>= 46 with < 52`.

### 5.8 README and docs, and the 0b-1 release decision (M10)

- **0b-1 merges to `main`. No tag, no GitHub Release, no version bump.**
  `release.yml` therefore produces nothing for it. Each published release
  has exactly one editor: 0.3.1 has the Widgetry app; 0.4.0 (0b-2) will have
  the extension's settings.
- **The README gets a short "Running from `main`" note in plain words:**
  - "If you install Widgetry from a checkout of `main`, you'll find two
    editors: the **Widgetry** app in your app grid, and **Settings** for
    Widgetry in the Extensions app (after logging out and back in once).
  - Use the **Widgetry app** for now; the new Settings window is a preview.
  - Both edit the same file safely: if you change something in one while
    the other is open, the Widgetry app reloads and tells you that its last
    change was not saved.
  - The Widgetry app will be removed when the new Settings window is
    finished.
  - Released packages contain only the Widgetry app."
- **`docs/manual-tests.md`** gets the owner checklist (5.9 item 6) and the
  N17 isolation rule for anyone running experiments.
- **`PLAN.md`** says "In progress: 0b-1 (on `main`, unreleased)".
- 0b-2 docs are as in revision 3: one extension; EGO only as future; the CLI
  isn't in EGO installs; parity disclaimer kept.

### 5.9 Gates

**G-0b1a (end of the 0b-1 Musts).** The agent writes
`dist/phase0b1/REPORT.md` and stops, or continues to 0b-1b if time allows.
All of these must hold:

1. `tests/headless.sh` is green. It includes `gtk_smoke.py` with the
   conflict step, and `tests/prefs/host-env.sh` running the host smoke test.
2. `gjs -m tests/js/runner.js` is green, with the `store`, `scene`, `zones`,
   `optionspec` and `imports` suites. `python3 -m pytest
   tests/test_store_interop.py tests/test_model.py tests/test_cli.py` is
   green with non-zero contention counters.
3. `tests/shell/run.sh` is green: the Phase 0a assertions, the prefs step
   (Must) with the environment assertion, and the config-unchanged check.
4. The Ubuntu 24.04 job is green: JS unit tests, `render_smoke.js` and the
   host smoke test on gjs 1.80 / Adw 1.5. It's run locally in podman and
   added to CI.
5. The report contains:
   - test counts
   - a map from `gtk_smoke.py` lines 78-224 to the smoke-test interactions
   - interop counters
   - layout measurements and screenshots
   - harness output
   - manifest and zip listings
   - the N17 self-check output

**G-0b1 (before 0b-2 starts; nothing deleted before it):**

- G-0b1a passes.
- **0b-1b** is done: geocoding parity, city-chooser smoke steps, album art
  in the preview.
- **The owner signs off** the checklist on a real GNOME session. Install
  with `./install.sh` from the merged branch (it uses the manifest, so
  `prefs/` is included). Log out and back in once, so the Extensions app
  shows Settings. Close any other extension's settings window first. Then
  check:
  - Settings opens from the Extensions app
  - the canvas drag follows on the desktop
  - the forms for all types
  - city search
  - presets and appearance
  - concurrent edits with the Widgetry app open (expect its toast)
  - close and reopen within 2 s and after 10 s
  - a 1366×768 or smaller display if available

### 5.10 Phase 0b-1 task list (this session)

**Conventions.**

- Branch `feat/prefs` from `main`. Run every command from the repo root.
- Commit after each task with its check green. Don't push or tag.
- Artefacts go to `dist/phase0b1/`.
- **Every** test and experiment follows N17. Use `tests/headless.sh`,
  `tests/prefs/host-env.sh` or `tests/shell/run.sh`, never a bare
  `dbus-run-session` in the real environment.

| # | Task | Commands | Acceptance check |
|---|---|---|---|
| 1 | **Baseline** | `git pull --ff-only`; `git switch -c feat/prefs`; `mkdir -p dist/phase0b1`; `tests/headless.sh 2>&1 \| tee dist/phase0b1/baseline.log`; `gjs -m tests/js/runner.js \| tee dist/phase0b1/js-baseline.log`; `tests/shell/run.sh; echo exit=$?` | All green (306 pytest, 58+ JS, `HARNESS_OK`). Counts in `REPORT.md`. |
| 2 | **Lint rules:** prefs import rules, Adw 1.6+ classes, SpiderMonkey 115 features, the N7 scan. N17 self-check helper `tests/isolation_check.sh` (fails unless `XDG_RUNTIME_DIR`, `HOME` and the bus addresses are under the given work directory and `WAYLAND_DISPLAY`/`DISPLAY` are unset), called by `headless.sh` and the harness. | `gjs -m tests/js/runner.js`; `tests/headless.sh` | Rules pass. A temporary violation (`gi://St` in `prefs/`, `Promise.withResolvers` in `lib/`) fails, then is reverted. The isolation check runs and passes in both scripts. |
| 3 | **Install manifest (B2):** `packaging/extension-files.txt`. `stage.sh`, `widgetry-extension.sh install` and `make-zip.sh` (the `--extra-source` list derived from it) read it. Tests compare the staged tree, a `widgetry-extension.sh install` into a temporary `XDG_DATA_HOME`, and the zip against it. | `python3 -m pytest tests/test_packaging.py tests/test_install.py -v`; `scripts/make-zip.sh` | All three trees equal the manifest exactly. Adding a file without listing it fails a test. |
| 4 | **`lib/store.js`** (5.3 protocol). Export `LIB_API = 1`. `tests/fixtures/lock_vectors.json`. | `gjs -m tests/js/runner.js` | Every store row in 5.3 passes on both the `/var/tmp` and `/tmp` runs, including the same-tick inode case and the double-breaker case. |
| 5 | **Python minimal changes** (5.3): `config_lock`, `fstat` signatures, `ConfigConflict`, the CLI holding the lock, editor toasts. **Paced interop test.** | `python3 -m pytest tests/test_model.py tests/test_cli.py tests/test_store_interop.py -v`; `tests/headless.sh` | The interop test ends with `A49`/`B49`/`C49`, no backwards observation, and a contention sum > 0. `gtk_smoke.py`'s new conflict step passes. All existing Python tests are green. |
| 6 | **`lib/scene.js` and `lib/calendar-copy.js`** extracted from `shell/desktop.js` (5.4.3). `desktop.js` uses `Scene`. | `gjs -m tests/js/runner.js` (new `scene.test.js`: placement round-trip for every corner, nearest anchor and margins, ported from `test_render.py:178-191`; `Scene` with fake sources; calendar-copy reader); `python3 -m pytest tests/test_golden.py`; `tests/shell/run.sh` | Green. The harness per-widget invariants and reposition-without-rebuild still pass, and the timing ceiling holds. Golden unchanged. |
| 7 | **`lib/zones.js`** and parity with Python | `gjs -m tests/js/runner.js`; `python3 -m pytest tests/test_lib_parity.py -k zone -v` | 40 inputs (IANA names, cities, links, junk) resolve identically to `model.resolve_zone`. Code-point ordering case: `indianapolis` → `America/Indiana/Indianapolis`. |
| 8 | **`lib/optionspec.js`** (5.4.2) | `gjs -m tests/js/runner.js` | The coverage test passes: spec keys equal `WIDGET_DEFAULTS` keys for all 23 types, and every choice validates. |
| 9 | **Prefs skeleton:** `prefs.js` shim, `prefs/editor.js` with synchronous pages and placeholders, `registry.js`, `testhooks.js`. `tests/prefs/host-env.sh` and `host_smoke.js` (dialog construction, the N16 assertions, layout gates, screenshots). Add the prefs files to the manifest. Wire into `headless.sh`. | `tests/headless.sh` (prints `PREFS_HOST_SMOKE_OK`) | `visible_page` is set synchronously and the fill returns `undefined`. Canvas ≥ 1000 px. Minimum size ≤ 1024×640. Screenshots exist. The manifest tests still pass with the prefs files. |
| 10 | **Canvas** on `Scene`: wallpaper and frosted backdrop, monitors, hit test, `GestureDrag` drag with clamp, re-anchoring, selection, 120 ms coalesced ops. Reduced canvas on the editor subpage. | `tests/headless.sh` | The smoke test's real `GestureDrag` sequence re-anchors to `bottom-left` (0,0) on disk within 200 ms of `drag-end`. The hit test selects the dragged card (`gtk_smoke.py:78-105` equivalent). |
| 11 | **List, common editor, forms, presets, appearance, external reload, read-only banner** | `tests/headless.sh` | Every smoke interaction in 5.4.7 except the banner and teardown passes, covering `gtk_smoke.py:107-224` (weather and sky place read-only in 0b-1). |
| 12 | **"Widgets are off" banner** (5.4.4) | `tests/headless.sh` | The smoke test exports a fake `org.gnome.Shell.Extensions` on the private bus. Disabled → banner → Enable → the fake receives `EnableExtension(UUID)` and the banner hides. `disable-user-extensions` true → the confirmation dialog, then the key is false in the keyfile backend. No service → the banner is hidden. |
| 13 | **Teardown under the 2 s exit** (5.4.6) | `tests/headless.sh` | With `WIDGETRY_PREFS_TEST_PROVIDER=sleep`: close, quit 2 s later. The sleep child is gone, no lock remains, the last drag is on disk, `registry.size === 0`. Run twice in one process; the second open works. |
| 14 | **Harness prefs step (Must):** `<servicedir>` with a copied `org.gnome.Shell.Extensions.service`; buses started after the exports (already true); the helper calls `openPreferences()`; the probe file and the Shell window list are both checked; the environment assertion; the config-unchanged check (Minor 7). | `tests/shell/run.sh 2>&1 \| tee dist/phase0b1/harness.log; echo exit=$?` | Exit 0. The window list contains `org.gnome.Shell.Extensions` at a width of at least 1000. The probe's `HOME`, `XDG_RUNTIME_DIR` and Wayland socket path are all inside `$WORK`; otherwise the run fails. `config.json` bytes, inode and mtime are unchanged after the helper's last write. |
| 15 | **Ubuntu 24.04 job (Must):** workflow job plus `tests/ci-ubuntu.sh` (apt: `gjs gir1.2-gtk-4.0 gir1.2-adw-1 gir1.2-soup-3.0 gnome-shell-common gnome-shell xvfb dbus tzdata`; JS unit tests, `render_smoke.js`, host smoke) | `podman run --rm -v "$PWD":/src:Z -w /src docker.io/library/ubuntu:24.04 tests/ci-ubuntu.sh` | Green locally in podman: gjs 1.80, Adw 1.5, and the real 46 `ExtensionPrefsDialog` without `await` (N16 proven on 46). |
| 16 | **Docs** (5.8, 0b-1 part) | `git diff --stat README.md docs/manual-tests.md PLAN.md` | README "Running from `main`" note as specified. Manual checklist and N17 rule. No release, tag or version change (`git diff main -- pyproject.toml gnome-extension/metadata.json` shows no version change). |
| 17 | **(gate) G-0b1a.** Write the report (5.9). | `tests/headless.sh 2>&1 \| tee dist/phase0b1/final.log`; `gjs -m tests/js/runner.js \| tee dist/phase0b1/js.log`; `tests/shell/run.sh`; the task 15 podman command; `scripts/verify.sh` | All green. The report is complete. **Continue to 0b-1b only if time remains; otherwise stop.** |

### 5.10b Phase 0b-1b task list (after G-0b1a; this session only if it fits)

| # | Task | Commands | Acceptance check |
|---|---|---|---|
| b1 | **Geocoding** in `lib/weather.js` (`geocodingUrl`, `parseGeocoding`, `searchPlaces` with Soup, a 512 KiB cap, cancellation, offline refusal) and parity | `gjs -m tests/js/runner.js`; `python3 -m pytest tests/test_lib_parity.py -k geocod -v` | Three payload fixtures parse identically to `weather.parse_geocoding`. Offline mode makes no request (the fake session counts 0). |
| b2 | **City chooser** for the weather and sky `place` rows: search entry, results `Adw.AlertDialog`, cancellation on close | `tests/headless.sh` | Smoke (with a fake session): "Portland" → choose result 2 → options saved; the weather model becomes "5° / Partly cloudy" with a seeded cache (port of `gtk_smoke.py` weather steps). Closing mid-search cancels with no late callback. |
| b3 | **Preview extras:** the art loader in `lib/`, wired into `Scene` for `now_playing` | `gjs -m tests/js/runner.js`; `tests/headless.sh` | A fixture PNG art path yields an art surface. The model is unchanged (golden green). |
| b4 | **(gate) G-0b1 prerequisites ready**: update the report and the owner checklist | as in task 17 | Green. Then **stop**: the owner signs off before 0b-2. |

### 5.11 Phase 0b-2 task list (next session; only after G-0b1 and the owner's sign-off)

| # | Task | Commands | Acceptance check |
|---|---|---|---|
| 1 | **Baseline** on `feat/single-extension` | `tests/headless.sh`; `gjs -m tests/js/runner.js`; `tests/shell/run.sh` | Green. The owner sign-off is quoted in `dist/phase0b2/REPORT.md`. If 0b-1b isn't done, do it first. |
| 2 | **GJS CLI and launcher** (5.5) | `gjs -m tests/js/runner.js` (`cli.test.js`, launcher cases); `python3 -m pytest tests/test_cli_parity.py -v` | Identical to `python3 -m widgetry` on every scenario. All five launcher cases pass against the fake service and keyfile backend. |
| 3 | **Freeze the oracles** | `python3 -m pytest tests/test_golden.py tests/test_config_oracle.py`; `gjs -m tests/js/runner.js` | JS passes against the frozen JSON, which is byte-identical to the Python-generated files. |
| 4 | **Port the Python test assertions** (5.6) | `gjs -m tests/js/runner.js` | `test-mapping.md` covers every Python test function. |
| 5 | **Packaging** (5.7), including the 0.3.1-upgrade tests (decide on scriptlet cleanup from their output) | Revision-3 commands, plus `rpm -q --requires widgetry \| grep -c python` (expect 0) | All pass in containers. Leftovers are reported. |
| 6 | **(gate) Pre-deletion** (Minor 10) | `tests/headless.sh`; `gjs -m tests/js/runner.js`; `tests/shell/run.sh`; `python3 -m pytest tests/test_cli_parity.py tests/test_lib_parity.py tests/test_store_interop.py -v`; the package upgrade jobs; the Ubuntu podman job | All green, and the owner sign-off is recorded. Otherwise stop. |
| 7 | **Delete Python** in **one revertable commit** | `git grep -n "python3 -m widgetry\|from widgetry\|import widgetry"`; the full suite; `git diff --stat HEAD~1 -- tests/fixtures/` (empty) | Green. `git grep` is clean. Fixtures unchanged. |
| 8 | **Docs**, version 0.4.0, metadata description | `git diff --stat README.md PLAN.md docs/` | Accurate. EGO only as future. Disclaimer kept. |
| 9 | **(gate) Final report** | Full suite, `scripts/make-zip.sh && unzip -l dist/*.zip` | Green and complete |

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

## 7. Later milestones

Order after Phase 1: **M2b** (online data and refresh on demand) and **M2**
(interactivity) are independent, and either can go first. Then M3, M4 and
M5. M2's click actions later add click-to-refresh, reusing M2b's
`Refresh` method.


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
- **M2b Online data and refresh on demand** (owner request, revision 3).
  - Depends on:
    - 0b-2 (the GJS CLI, for `widgetry refresh`)
    - 0b-1 (prefs, for keyring entry)
    - Phase 1 for option (a) below

    It does **not** depend on M2 (interactivity), so it can run before M2.
    Item 1 is small and may ship together with Phase 1. Its D-Bus method
    also works through `gdbus` before the CLI exists. The packages gain a
    libsecret typelib dependency (`gir1.2-secret-1` on Debian, `libsecret`
    on Fedora and Arch).

  1. **Refresh on demand, before interactivity exists.**
     - **D-Bus method.** The extension exports
       `/io/github/brent_holden/Widgetry` with interface
       `io.github.brent_holden.Widgetry` and method `Refresh(s id) → (b
       accepted, s reason)` on the Shell's existing session connection
       (`Gio.DBusExportedObject.wrapJSObject`). It does not own a new bus
       name, so callers use destination `org.gnome.Shell`. It is exported in
       `enable()` and unexported in `disable()`. The harness asserts that
       both happen.
     - **CLI.** `widgetry refresh ID` (prefix ids are accepted, as in other
       commands) and `widgetry refresh --all` call it. They print `queued`
       or the reason, for example `unknown widget`, `rate limited, next in
       42 s`, or `not running`.
     - **Semantics.** The widget's provider is asked to fetch now, bypassing
       its interval but **not** its rate-limit budget, backoff or minimum
       forced-refresh gap (5 s per widget, 60 s for GitHub and market
       providers). Any session client can call it, which is harmless
       because it is rate-limited and returns no data.
     - **Later.** M2 adds a click-to-refresh action on the card, which calls
       the same internal method.
     - **Rejected alternative:** a "touch a file" trigger in
       `$XDG_RUNTIME_DIR`. It is simpler, but gives no acknowledgement or
       error back to the CLI.
  2. **Secrets: never in `config.json`.**
     - Tokens and API keys are stored with libsecret (`gi://Secret`) under
       the schema `io.github.brent_holden.Widgetry.Secret`, with attributes
       `{kind: 'github'|'market'|'http', ref: <random id>}`. The config holds
       only `token_ref` (the random id).
     - Prefs writes the secret (an `Adw.PasswordEntryRow`, "Save to
       keyring").
     - The extension and CLI look it up with the async
       `Secret.password_lookup`.
     - States: "Keyring locked: unlock to update" (stale data stays
       visible); "Token missing: add it in Widgetry preferences".
     - Verify that the `Secret-1` typelib is available inside GNOME Shell on
       46–51 (GNOME Shell uses libsecret through gcr; confirm it is
       importable from an extension). Fallback: not supported, with the
       widget explaining why.
     - EGO notes: libsecret use is normal for extensions. Disclose it in the
       description.
  3. **Shared online-provider layer** (`lib/online.js`), modelled on
     `WeatherService`:
     - Soup 3 with a generic `Widgetry/<version>` UA and a 15 s timeout.
     - **Response cap** of 256 KiB, enforced while reading.
     - Per-provider **rate-limit budget** (token bucket) and backoff
       (doubling up to 30 min).
     - `Retry-After` and `X-RateLimit-Reset` honoured.
     - Per-key cache in `~/.cache/widgetry/online/` (0700 directory, 0600
       files), shared with the prefs preview.
     - Stale states: "updated 2 h ago" and "offline: showing last value".
     - `WIDGETRY_WEATHER_OFFLINE` is generalised to `WIDGETRY_OFFLINE`, and
       tests use fake sessions.
     - Privacy: only the request URL, query and the user's own token go to
       the configured host. No analytics. Nothing else leaves the machine.
  4. **Polled value: three options for "how many commits I've made".**

     | Option | Pros | Cons |
     |---|---|---|
     | (a) Phase 1 Command widget with `gh api graphql -f query='…' --jq …` | Works the day Phase 1 ships. Auth stays in `gh`'s own credential store, so Widgetry never sees the token. Value, bar or graph modes. | Needs `gh` installed and logged in. Approval UX. A spawn per refresh. |
     | (b) Generic **HTTP/JSON value** widget: URL (https only), optional header with the token from the keyring, a JSON path (`$.a.b[0].c` subset, no filters or eval), value/text/graph modes, interval at least 60 s | Covers many services (CI status, Home Assistant REST, counters) without spawning | The user must know the API and JSON path. Arbitrary hosts. Headers with secrets need the keyring. |
     | (c) Dedicated **GitHub activity** widget: username, period (today, 7 days, 30 days, year), commits or all contributions, optional contribution heatmap | Best looks and zero setup beyond a token | GitHub-specific maintenance |

     **Recommendation: (a) immediately after Phase 1, then (c), with (b)
     built as the provider layer underneath (c) and exposed as its own
     widget.**

     **GitHub API facts to design around:**
     - REST without a token allows 60 requests per hour per IP. With a
       token it allows 5,000 per hour.
     - The search API (`/search/commits?q=author:USER+author-date:>=DATE`)
       has its own limits: 10 per minute unauthenticated, 30 per minute
       with a token. It sees only default-branch commits in public repos,
       or private repos the token can read.
     - The events API covers only the last 90 days and 300 events.
     - Contribution counts and the heatmap need **GraphQL**
       (`user(login){contributionsCollection(from,to){totalCommitContributions
       contributionCalendar{totalContributions weeks{contributionDays{date
       contributionCount}}}}}`), and GraphQL **always requires a token**.
       A fine-grained token with no extra permissions reads public
       contributions. Private contributions appear only if the user enables
       that in their GitHub profile settings.
     - **Verify all of the above against GitHub's current docs at
       implementation time.**
     - So (c) without a token offers only a public commit count via search,
       at refresh ≥ 10 min. With a token it gets GraphQL, refresh ≥ 5 min,
       and one query per refresh.
  5. **Market Watch widget** (covers Conky `stock` and macOS Stocks).
     - **Display.** 1–8 symbols. Price, change, percent change (coloured),
       and an optional sparkline (intraday when the provider offers it,
       else the last 30 daily closes). Layouts: list (default) or
       single-symbol big card. "Ticker" means rotation through the symbols
       every N s, because a continuously scrolling marquee would repaint
       every frame inside the compositor, which the plan avoids.
     - **Providers.**
       - **Crypto, built in and keyless:** an exchange's documented public
         market-data API. Candidates: Coinbase Exchange `/products/{id}/ticker`
         and `/candles`, or Kraken `/0/public/Ticker` and `/OHLC`. Pick one
         after reading its current terms. CoinGecko's keyless access has
         been narrowed toward demo keys; treat it as key-based.
       - **Stocks and indices: user-supplied key** (keyring) for a provider
         with a free tier and terms that allow personal display. Candidates
         to evaluate: Finnhub, Twelve Data, Alpha Vantage. The free-tier
         limits are small, so check them, for example Alpha Vantage at about
         25 requests per day.
       - **No Yahoo Finance or other unofficial scraping endpoints**
         (terms-of-service problems and breakage, which is what happened to
         Conky's `stock`).
       - **Index caveat.** Real-time index values (the S&P 500 `^GSPC`) are
         licensed. Many free tiers offer only ETF proxies (`SPY`) or delayed
         or end-of-day data. The widget shows the provider's symbol as is
         and never silently substitutes one.
     - **Disclosure on the card.**
       - "Delayed N min" or "End of day" according to the provider's
         metadata.
       - "Market closed · as of 16:00 ET" outside trading hours.
       - The prefs form names the provider and links to its terms.
     - **Budget.** The rate-limit budget is computed from symbols × refresh
       and checked in prefs before saving ("6 symbols every 1 min exceeds
       Finnhub's free limit"). Batch requests where the provider supports
       them. Minimum refresh is 60 s for stocks and 30 s for crypto. The
       cache works like weather.
     - **States:** no key, invalid key (401), rate limited (429, with the
       next retry time), unknown symbol, market closed, stale with age,
       offline.
     - **Privacy.** Only the symbols and the user's key go to the chosen
       provider. README "Where the data comes from" gets one row per
       provider.
  - **Tests (all hermetic):**
    - Fake Soup sessions with recorded JSON fixtures per provider.
    - Budget arithmetic.
    - JSON-path subset parser (no eval).
    - Keyring calls behind an injectable interface, with a fake store.
    - Harness: `widgetry refresh` through `gdbus` triggers exactly one
      provider call, and a second call within 5 s is refused with a reason.
  - **Matrix effect when shipped:**
    - Stock quotes and macOS Stocks: Partial → **Matches** for crypto and
      for users with a key. It stays Partial for keyless stock users.
    - GitHub: **Better** than Conky's notifications count.
    - Web data: Partial → Matches for JSON APIs.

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

## 10. Phase 0a task list (delivered; kept for the record)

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
