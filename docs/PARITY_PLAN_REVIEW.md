# Review of `docs/PARITY_PLAN.md`

Reviewed against commit `4ca2210` (Widgetry 0.3.1) on Fedora 45 with GNOME
Shell 51.2, gjs, libadwaita 1.10 and systemd 262. Claims were checked against
the code, and where it was cheap, with small experiments in a scratch
directory under `/tmp` (private Xvfb, private D-Bus and a temporary HOME; the
real session, `~/.config`, `~/.local` and real GSettings were not touched).
The baseline `tests/headless.sh` passes: 290 pytest cases plus
`GTK_SMOKE_OK`.

## Verdict

**Rework the session plan. Keep the direction.** Going extension-first, with
the editor as prefs, JSON storage, approval-gated commands and systemd scopes,
is sound, and most of the facts in section 1 hold up. But the plan asks one
session to port a 1,670-line GTK editor, a 758-line validator, a 389-line CLI
and about 290 test cases, make the extension async, build a headless Shell
harness, rewrite three package formats, delete Python, and then build a new
sandboxed feature. Realistically that is four or five sessions. G1 is assessed
by the agent that has to pass it, so it will not stop corners being cut.
Several parts of the design are also wrong or unverified:

- The golden-model strategy freezes JS output with no oracle.
- After an upgrade, the app-grid entry stops working until the user logs in
  again.
- The systemd runner writes every command line to the journal.
- The CLI and zip layouts contradict each other.
- The extension's biggest steady main-loop stall (thermal zones, about 6 ms
  every second on this machine) is missed, and the prescribed `disable()` fix
  does not fix the real subprocess leak.

Re-scope this session to "Phase 0a" (below). Fix the blockers in the plan
before Phase 0b (prefs, CLI, packaging, Python retirement) and Phase 1
(commands) are coded.

---

## Blockers

### B1. One session cannot do Phase 0 plus Phase 1 (sections 3.2, 10, 9)

- **Evidence.** These files are ported in full: `widgetry/window.py` (1259
  lines), `canvas.py` (413), `model.py` (758), `cli.py` (389), and
  `tests/test_*.py` (about 121 functions, 290 parametrized cases). On top of
  that come an async rewrite of `stats.js`, `providers.js`, `weather.js` and
  `extension.js`, a new harness, a new test runner, `make-zip.sh`,
  `stage.sh`, the spec, `build-deb.sh`, `PKGBUILD`, `install.sh` and the
  Ubuntu CI job. Phase 1 alone (runner, approvals, card builder, prefs UI,
  CLI, publishing and around 13 acceptance tests) is a session by itself.
- **Where the coder will get stuck or cut corners:**
  - Prefs drag-canvas fidelity. See M5: the canvas is clamped to 576 px.
  - External-change reload and drag-save throttling (`window.py:864-971`).
  - Writing golden fixtures from whatever JS currently prints (B2).
  - The headless harness in CI, which the plan already marks "should".
  - Step 5, porting the Python stats tests "with injectable roots". The JS
    readers have no root parameter, so every reader has to be refactored
    first.
- **The gate is not real.** G1 is self-assessed and step 11 deletes the
  oracle *before* the gate.
- **Recommended change:** adopt the "Suggested scope" section below. Make G1
  produce artefacts the reviewer can check: test logs, the zip listing, the
  harness screenshot, and the fixture diff.

### B2. Golden models without an oracle, and they are nondeterministic (sections 4.8, 10 step 5)

- **The plan's order.** It ports the Python *assertions*, then freezes
  `fixtures/models.json` from JS output, with `UPDATE_GOLDEN=1` to
  regenerate. Card view models are exactly what the Python side tests and the
  JS side does not (the plan's own section 1 finding). Freezing JS output
  locks in whatever drift already exists, and a later `UPDATE_GOLDEN=1`
  silently blesses regressions.
- **Nondeterminism.** `cards.js:206` (`world_clock`) calls
  `GLib.DateTime.new_now_local()` and ignores the injected `now` that
  `render.js:168` passes in. The fixture would change every minute, and it
  depends on the time zone.
- **Recommended change.** While Python still exists, add a pytest that builds
  a fixture matrix (every type × representative states × themes where the
  model depends on them, with fixed `now`, TZ, locale and snapshot). Dump
  `widgetry.render.view_model` to JSON and assert that JS `viewModel` matches
  after normalising tuples to arrays and floats to a fixed precision. Fix
  `cards.js:206` to derive the time from `now`. Freeze the fixture from the
  reconciled output. After Python is deleted, a fixture diff must be listed
  and justified in the commit message. Never rely on a bare `UPDATE_GOLDEN=1`.

### B3. First run and upgrade break the app-grid entry and the enable flow (sections 4.3, 4.7, 6)

- **Plan.** The plan sets `.desktop` `Exec=gnome-extensions prefs <uuid>`,
  drops the `shell.py` enable banner, and says "Prefs can only be opened for
  an installed extension".
- **What actually happens:**
  - `gnome-extensions prefs` asks the running Shell (`GetExtensionInfo`) and
    checks `hasPrefs`. The binary contains the strings "doesn't exist" and
    "doesn't have preferences". The prefs host (`extensionsService.js`
    `OpenExtensionPrefsAsync`) also builds the extension object from the
    Shell's info.
  - On Wayland the Shell learns about package-installed extensions only at
    login. So a fresh package install gets "doesn't exist". An upgrade from
    0.3.1, whose loaded extension has no `prefs.js`, gets "doesn't have
    preferences".
  - With `Terminal=false`, the user sees nothing at all. Meanwhile the Python
    editor, the only UI they had, has just been removed by the package.
    `widgetry/shell.py:1-7` documents that this state is normal.
  - The package never enables the extension (`packaging/stage.sh:11-12`,
    spec `%description`), and nothing in the new design does either.
  - `scripts/widgetry-extension.sh:23-58` queues "enable at next login" with
    `python3`, which the plan removes as a dependency.
- **Recommended change.** Keep a tiny launcher as the `.desktop` `Exec`, as a
  shell script or GJS.
  - If the Shell knows the extension and it has prefs, enable it if it is
    disabled, then open prefs.
  - Otherwise, queue it in `org.gnome.shell enabled-extensions` with
    `gsettings`, not Python. Then show a notification or a small Adw dialog:
    "Log out and back in to finish installing Widgetry".
  - In prefs, make the "desktop widgets are off" banner a **Must**, with an
    Enable button (`org.gnome.Shell.Extensions.EnableExtension`).
  - Add both states to `docs/manual-tests.md`.

### B4. The systemd runner logs every command line to the journal, and the probe tests nothing (section 5.4)

- **Evidence.** The planner's own experiment left this in `journalctl --user`:
  `Started widgetry-test-3707692.scope - [systemd-run] /usr/bin/sh -c "echo hi; (sleep 30 &) ; sleep 10".`
  It was followed by two more lines on timeout. Every run of every command
  widget would log its full argv. At the 1 s minimum refresh that is about
  86,000 or more journal lines a day per widget. Any secret in an argv (`curl
  -H "Authorization: …"`, API keys in URLs) is persisted in the journal. That
  contradicts section 5.9 ("Command output stays on the computer").
- **The probe.** `systemd-run --user --scope --quiet --collect -- true` runs
  without the `-p` properties, so it cannot detect "unsupported properties",
  which the risks section relies on. When a controller is not delegated,
  systemd generally accepts the property and does not enforce it, rather than
  failing. Delegation is fine here (`cpu io memory pids`), but the README's
  "256 MB" claim would be unverified on other distributions.
- **Recommended change.** Before Phase 1 is coded, pick and verify one of
  these:
  - (a) Per-run scopes with `-p LogLevelMax=` set low enough to suppress the
    manager's start and stop messages. This is unverified for scope units:
    test it in a container or VM, not on the real session.
  - (b) One long-lived, contained runner per session: a small GJS helper
    started once with `systemd-run --user --scope -p MemoryMax=… -p
    TasksMax=…`. It spawns the commands itself in process groups and kills
    them on timeout. That means one journal line per login and the limits
    still hold for the whole set.

  Either way, the probe must run with the same properties and then read back
  `systemctl --user show -p MemoryMax,TasksMax <unit>`. The README limits
  must be stated as "when available". Also use a random unit suffix
  (`GLib.uuid_string_random()`) instead of `<counter>`. Counters restart with
  the Shell while an old scope can still be alive, which collides with "unit
  already exists".

---

## Major

### M1. The `disable()` and subprocess finding is misdiagnosed, and the real leak is worse (section 4.5 #5)

- **The plan's claim.** It says the `providers.js:226` timer is not removed
  on `disable()`. In fact `Providers.destroy()` cancels the cancellable, the
  `communicate_utf8_async` callback then fires with CANCELLED, and that
  callback removes the timer (`:231`).
- **The real bug (verified).** Cancelling does **not** kill the child, and
  `runCommand` spawns new children even when its cancellable is already
  cancelled. A gjs probe cancelled `runCommand(['sleep','7.77'])`, then
  called `runCommand(['sleep','8.88'])` on the cancelled cancellable. Both
  `sleep` processes were still running afterwards.
- **Consequence.** `systemUpdates()` (`providers.js:107-124`) treats `-1` as
  "tool missing" and moves on. So a `disable()` during an updates check
  orphans `dnf5` and then *spawns* `apt` and `pacman`. The flatpak loop
  (`:337-352`) keeps spawning too.
- **Fix.** Check `cancellable.is_cancelled()` before spawning. Keep a set of
  live `Gio.Subprocess` objects and `force_exit()` them in `destroy()`. Make
  `systemUpdates` and the flatpak loop stop on cancel. Add a unit test: after
  cancel, no new process is spawned and the existing ones are gone.

### M2. Main-loop audit misses the largest steady stall and can create a new one (section 4.4)

Measured with gjs, best of five runs on this ThinkPad:

- `snapshot()` costs about **8 ms**. Of that, **6.3 ms** is
  `temperatureInfo()` (`stats.js:124-147`) reading all 10 thermal zones.
  `acpitz` alone is about 3.5 ms, because the firmware evaluates `_TMP`.
- The snapshot runs every second whether or not any temperature widget
  exists (`extension.js:528-531`, `stats.js:468`). On its own it breaks the
  plan's 4 ms budget. The plan calls this row "small but constant" and spends
  a row on `/etc/os-release` (0.005 ms).

**Recommended changes:**

- Compute only the snapshot fields that enabled widgets need.
- Choose the thermal zone once, read only that zone, and read it
  asynchronously.

**Also missing from the table:**

- `providers.js:63` `defaultGateway()`, a sync `/proc/net/route` read on
  every netperf update.
- `providers.js:109` and `stats.js:252`, sync `GLib.file_test` calls.
- `stats.js:337` `file_read_link`.
- `readGpu()` on every GPU update (`extension.js:564`). On hybrid laptops,
  reading amdgpu sysfs files can wake a runtime-suspended dGPU.
- `stream.close(null)` at `backdrop.js:130` and `extension.js:650`.

**A risk the plan's own fixes introduce:** `query_filesystem_info_async` on
a hung NFS mount blocks a worker thread in GLib's *process-wide* GTask pool.
A new query every 30 s would pile up blocked threads and degrade all async
GIO in GNOME Shell.

- Require single-flight per path: no new query while one is pending.

**On the `/proc` batches:**

- An experiment with async `load_contents_async`, 2 reads per PID, 356
  processes and batches of 64 gave main-loop gaps of **3–5.4 ms**, which is
  over budget, and 55–73 ms of wall time.
- `/proc/<pid>/stat` already contains RSS (field 24), so drop the `statm`
  read.
- Use batches of about 16, single-flight.
- Measure with `WIDGETRY_DEBUG_TIMING`.

**Widen the G1 #4 grep** to cover:

- `file_test(`, `file_read_link(`, `replace_contents(`, `file_set_contents(`
- `load_contents(`, `query_info(`, `query_exists(`, `next_file(`
- `communicate_utf8(` and `spawn_sync`

### M3. CLI and zip layout contradict each other (sections 4.6, 4.7)

- **The contradiction:**
  - `cli.js` imports `./lib/...` and is left out of the zip.
  - `install.sh` installs by building the zip and running `gnome-extensions
    install`. I verified that this extracts only what is in the zip:
    `gnome-extensions pack` leaves out `cli.js` unless it is listed.
  - The launcher looks for `cli.js` "in the user extension directory first",
    where it never exists for checkout or EGO installs. It then falls back
    to the *system* `cli.js` and system `lib/`, which may be a different
    version from the running per-user extension, or absent.
  - An EGO update or `install --force` would also wipe any `cli.js` copied
    in afterwards.
- **Fix.** Install `cli.js` outside the extension, for example
  `/usr/share/widgetry/cli.js` or `~/.local/share/widgetry/cli.js`. Have it
  locate the active extension directory (user, then system) and use
  `await import(extDir + '/lib/config.js')`. The CLI then always uses the
  same `lib/` as the running extension.

### M4. Schema v2 and "lowest-version write" are unnecessary, and they make downgrades worse (sections 4.2, 5.2, 6)

- **The 0.3.x extension already skips unknown widget types.**
  `extension.js:157` makes `normalizeWidget` return `null`, and `:220`
  filters those out.
- **The 0.3.x editor already goes read-only on them.** `model.py:420-422`
  raises `SchemaError`, and `ConfigStore` turns that into `read_only`
  (`model.py:735-736`).
- **What v2 does instead.** With v1 plus a `command` widget, an old
  extension keeps every other widget. With the plan's v2, the old extension
  shows the *starter layout* (`extension.js:200`). The old editor is
  read-only in both cases.
- **Fix.** Keep `schema_version: 1` for additive widget types. Bump the
  version only for structural changes. This drops `requiredSchema`, the
  backup logic and three tests. Correct section 6.

### M5. The prefs window will not fit the canvas design as written (section 4.3)

- **Verified in GTK 4 / Adw 1.10 under Xvfb.**
  - `render.js` and `stats.js` do run in a GTK4 GJS process: a `cpu` card
    drew inside an `Adw.PreferencesWindow`, which confirms the shared-module
    claim.
  - But a `hexpand` `Gtk.DrawingArea` inside an `Adw.PreferencesPage` group
    got **576 px** in a 1090 px window, because `PreferencesPage` clamps its
    content.
  - The 0.3.1 editor uses `Adw.NavigationSplitView` with a full-width
    canvas.
- **Fix.** Put the desktop canvas on its own unclamped page or subpage (an
  `Adw.NavigationPage` via `push_subpage`), or accept a 576 px preview and
  say so. Prototype this first.
- **Lifecycle the plan omits:**
  - The prefs host keeps one process for all extensions' prefs and forbids
    `destroy()` (`extensionPrefsDialog.js`).
  - Every timer, `FileMonitor`, provider subprocess and Soup request that
    prefs creates must be torn down on `close-request`.
  - Add this to P0.4 and to the prefs smoke test, which should assert that
    there are no live sources or children after close.

### M6. Concurrent writers will lose updates (sections 4.2, 4.3, 5.3)

- **Config.** Prefs, the CLI and a text editor all write `config.json`.
  "Reload unless a local write is pending" still loses a CLI edit made
  inside prefs' 120 ms drag-save window.
  - Use `replace_contents_async` with the **etag** from the last load. It
    fails with `WRONG_ETAG` when the file has changed underneath. On
    failure, reload, re-apply the pending change and retry.
- **Approvals file.** "On save, prefs prunes hashes that no widget
  references" means a prefs window holding a stale config deletes approvals
  the CLI just added for new widgets.
  - Never prune implicitly. Prune only on explicit revoke or removal, after
    a fresh read under an etag.
- I agree with JSON over GSettings. GSettings would not solve any of this
  and would still store a JSON blob.

### M7. Command-approval UX can be spoofed, and the claim is overstated (section 5.3)

- **Spoofing.** The approval dialog is the only safeguard against the
  "imported config" threat. Yet `argv` allows up to 32 × 1024 characters and
  forbids only NUL.
  - A `/bin/sh -c` string with newlines, tabs, bidi overrides (U+202A–202E,
    U+2066–2069) or zero-width characters can show the user something
    different from what runs. So can a very long string that the dialog
    ellipsizes.
  - **Fix.** Reject control, bidi and zero-width characters in `argv`.
    Render the argv in a scrollable monospace view with escapes shown.
    Show the resolved absolute path of bare `argv[0]`, because GNOME
    Shell's PATH may differ from the terminal's.
- **Shared approvals.** Approvals are plain hashes, so a shared dotfiles
  bundle containing both files auto-approves.
  - The plan is right that this is not a privilege boundary.
  - Cheap hardening: HMAC the argv with a key derived from
    `/etc/machine-id` plus a random per-user key in the state directory, so
    copied approval files do not validate elsewhere.
  - Commands should not inherit `LC_ALL=C` from the shared launcher
    (`providers.js:220`), and the decimal comma needs handling in number
    parsing.

### M8. Lenient normalisation does not enforce the widget-id rule, and Phase 1 turns ids into paths and unit names (sections 5.4, 5.6)

- **The gap.** `extension.js:184` accepts any non-empty string as `id`.
- **What Phase 1 does with ids:**
  - It builds `$XDG_RUNTIME_DIR/widgetry/commands/<id>.json`.
  - It builds `--unit=widgetry-cmd-<id>-…`.
  - It sets `WIDGETRY_WIDGET_ID`.
- **The consequence.** An imported config with `id: "../../../home/u/x"`,
  which is exactly the threat model in section 5.3, makes the extension
  write files outside its directory.
- **Fix.** `normalizeConfig` must apply `model.py:253`
  `^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$`, drop or rename offenders, and
  deduplicate ids.

### M9. The parity claim and matrix are generous in places (sections 2.2, 3.1)

- **"Equivalent of Conky's exec, execi, execbar, execgauge and execgraph".**
  Conky's exec objects are *inline*: they are composed with other
  variables, colours and fonts in `conky.text`. One command per titled card
  is closer to Argos or Executor.
  - Rate the row **Partial** ("standalone cards; inline composition in
    M3").
  - Reword the claim to "can show the output of your own commands as
    separate cards (similar to Conky's exec family)".
- **Containment wording.** "Inside a time- and memory-limited systemd
  scope" must say "when a systemd user session is available".
- **Generous rows:**
  - Battery is rated **Matches**, but `stats.js:103-122` reports only the
    *first* battery, with no time remaining. That is Partial (ThinkPads
    with BAT0 and BAT1 exist).
  - Calendar and time, "Matches, no custom strftime": `${time FORMAT}` is
    core Conky, so Partial.
  - macOS "Desktop placement, drag, snapping: Matches": macOS drags on the
    desktop itself with snapping, while Widgetry drags on a preview in
    another window. Partial.
- **Missing rows:**
  - Accessibility: Cairo cards are invisible to screen readers, and the
    widgets are not in the keyboard focus chain. macOS widgets are
    accessible.
  - Localisation: no gettext anywhere.
  - Resource use: Conky's main selling point. Make it a measured row after
    the main-loop work.
  - Behaviour in the X11 session (GNOME 46–48).
  - Conky `tcp_portmon`.
- **Is commands the right first slice?** For Conky users it is defensible,
  because it unlocks any data source and M3 builds on it. For macOS users,
  interactivity (M2) matters more. State that trade-off openly.

### M10. EGO reality: candid view (section 4.5)

- **Likely to pass, with justification:**
  - User-configured commands. There are EGO precedents for periodic
    user-command extensions (for example, Executor).
  - Async ping, dnf, apt and flatpak with clean exit.
  - `_backgroundGroup`, which desktop-clock and desktop-widget extensions
    on EGO also use.
  - Cache files.
- **What will actually fail review today:**
  - Sync I/O (fixable).
  - Leftover or post-disable processes (M1).
  - A description that points to an external app.
- **The bigger risk is review cost and provenance.** The review guidelines
  were tightened in late 2025 to reject extensions that show signs of being
  mostly AI-generated: superfluous code, defensive `try/catch` everywhere,
  imaginary APIs, inconsistent style. Verify the current wording. A
  6,000–9,000-line extension written by an agent in one sitting is exactly
  the profile that draws scrutiny.
  - Plan for a human pass over the code to remove dead paths and blanket
    `try/catch` before submission.
  - Keep the extension as small as possible.
  - Drop the `systemd-run` dependency from the EGO build if reviewers balk.
- **The "no-commands zip".** It is coherent but premature.
  `gnome-extensions pack --extra-source=lib` copies the whole directory
  (verified), so it needs a staged copy. Do not build it until a reviewer
  asks, which the plan already half-says.
- **Calendar cache.** `extension.js:613-627` persists event summaries in
  `~/.cache`. Move it to `$XDG_RUNTIME_DIR` like the command results. That
  is a privacy point a reviewer may raise.

### M11. The tests will not catch regressions in the 23 widgets well enough (sections 4.8, 4.10)

- **The harness checks too little.** It asserts only "non-background pixels
  at card rectangles", which passes for error placeholders.
  - Make the helper assert per-widget model invariants: no `undefined`,
    `NaN` or `null` text, and expected layouts.
  - Assert that the journal or log has no `could not update` / `could not
    draw` lines.
  - Assert reposition-without-rebuild: actor identity is preserved on an
    `x`/`y` change.
- **The harness is the only test that runs `extension.js`.** Try it in the
  Fedora CI container: llvmpipe with `--headless --virtual-monitor` usually
  works without a GPU. Report a skip explicitly rather than quietly keeping
  it local.
- **The async refactor needs tests:**
  - Results that arrive after `destroy()` are dropped.
  - Single-flight disk queries.
  - The first frame shows placeholders, not errors.
  - No spawn after cancel (M1).
- **`unshare -rn` around gnome-shell** may break the D-Bus credential
  checks. Treat it as optional.

---

## Minor

1. **Version range.** `packaging/widgetry.spec:28` has `(gnome-shell >= 46
   with gnome-shell < 52)`. The plan says "Require gnome-shell >= 46" and
   should keep the upper bound in line with `metadata.json`.
2. **Flat copies break the module split.** `packaging/stage.sh:27-28` and
   `scripts/widgetry-extension.sh:66-71` copy `gnome-extension/*.js` flat.
   The split in step 3 breaks both immediately, so update them in the same
   step, not at step 10.
3. **Weather cache permissions.** `weather.js:183` creates the directory
   with mode 0755. `mkdir_with_parents(…, 0o700)` will not tighten an
   existing directory, so `chmod` it explicitly on start.
4. **Streaming decode.** `read_bytes_async(8192)` can split UTF-8
   sequences. Concatenate the bytes and decode once.
5. **Spawn cost.** Spawning from the Shell may use `fork()` of a large
   process. Measure the per-spawn main-thread cost under
   `WIDGETRY_DEBUG_TIMING` before settling on a 1 s minimum refresh.
   2 s would be a safer default floor.
6. **Debug timing on real hardware.** `WIDGETRY_DEBUG_TIMING` must be in
   GNOME Shell's environment. Document
   `~/.config/environment.d/widgetry.conf` plus re-login in the manual test.
7. **TTY detection.** GJS has no `isatty`. On Unix,
   `GLib.log_writer_supports_color(fd)` is `isatty(fd)` and works for the
   CLI's TTY check.
8. **Prefs-process preview runs host tools.** As in 0.3.1, the prefs
   preview runs ping, dnf, flatpak and nvidia-smi in the prefs process.
   That is fine, but say so, since section 4.3 says prefs never re-runs
   commands.
9. **Metainfo type.** AppStream `type="addon"` with
   `<extends>org.gnome.Shell</extends>` is the conventional metainfo for a
   Shell extension. Consider it instead of a `desktop-application` that only
   opens prefs.
10. **Leftover bytecode.** Root-run 0.3.x may have left `__pycache__` under
    `/usr/share/widgetry/`. RPM leaves unowned files behind, so add
    `%ghost` or a `%posttrans` cleanup, or document it.
11. **Version fields.** `"version-name": "0.4.0"` is right. Also update the
    hard-coded Soup UA `Widgetry/0.3.1` (`weather.js:217`).
12. **`.xml` slideshow wallpapers.** These include some distribution
    defaults and give no blur (README already says so). This is not in
    scope.

---

## Suggested scope for this session (Phase 0a)

The goal is an extension-first core that is faster, clean on `disable()`,
tested and zip-packable, without deleting Python and without new features.
The Python editor and CLI keep working against the same JSON file, so they
can stay as the oracle.

1. Baseline (`tests/headless.sh`, record the gjs skips). Add the tiny JS
   runner.
2. Module split into `lib/` and `shell/` (no `prefs/` yet), plus
   `imports.test.js`, lazy `TextDecoder`, and the updated `stage.sh` and
   `widgetry-extension.sh install` (Minor 2).
3. `lib/config.js` `normalizeConfig`, with the id regex and dedup (M8).
   Should: a strict `validateConfig`, cross-checked against `model.py`
   over a corpus by a pytest (Python as oracle).
4. Golden view models generated from Python, with JS asserted equal (B2).
   Fix `cards.js:206`.
5. Main-loop work:
   - Thermal zone and snapshot-on-demand (M2).
   - Async config load with a 10 s fallback poll.
   - Memory-only `weather.get()`.
   - Async calendar write into `$XDG_RUNTIME_DIR`.
   - Single-flight async disk queries.
   - Processes read from `stat` only, in small batches.
   - Cached program lookup.
   - The bounded streaming subprocess helper.
   - Reposition-only diff.
   - `WIDGETRY_DEBUG_TIMING`.
   - `WIDGETRY_NO_HOST_ACCESS` in JS.
6. `disable()` correctness: process tracking, kill on destroy, no spawn
   after cancel (M1), and the section 4.5 #6 and #7 items. Unit tests for
   each.
7. Headless Shell harness with model-level assertions (M11). Attempt it in
   CI.
8. `scripts/make-zip.sh` plus the allow-list test. Do not change the
   `metadata.json` description to "preferences" until prefs exists.
9. README: only factual changes (performance, tests). No parity claim and
   no EGO install section.

**Next sessions:**

- **Phase 0b:** prefs, with M5, M6 and B3 resolved and a prototype of the
  canvas page first. Then the CLI per M3, packaging and the launcher, and
  Python retirement.
- **Phase 1:** commands, after B4 is resolved and verified in a container or
  VM, with M7 and the reworded claim (M9).

**If the owner insists on a visible parity feature now:** build the Command
widget in JS on the current architecture. Add only a strict `command` entry
to `model.py`, and have the Python preview draw a static "Output appears on
the desktop" card. That is a small, temporary duplication of the validator
only. It is still bound by B4 and M7.

---

## What the plan gets right (keep these)

- **Facts.** The verified facts are accurate: the private API locations,
  the hermeticity gap in `WIDGETRY_NO_HOST_ACCESS`, unbounded
  `communicate_utf8_async`, the extension having no test execution, the
  headless-Shell gotchas (overview, hot corner), and the prefs host being
  `Adw.PreferencesWindow` on 51.
- **Shared modules really are Shell-free.** `render.js`, `cards.js`,
  `stats.js`, `providers.js`, `astro.js`, `weather.js` and `backdrop.js`
  import only GLib, Gio, Pango, PangoCairo, GdkPixbuf, Soup and cairo, and
  they run in a GTK4 prefs window (verified).
- **JSON over GSettings,** with strict validation for writers, lenient
  normalisation for the extension, and read-only behaviour for unreadable
  or newer files.
- **Honesty.** Explicit "won't do" rows (Lua in the compositor, `execp`
  markup), a scoped claim with a visible "Still missing" list, and the
  statement that approval is not a privilege boundary.
- **The command model:** argv by default with an explicit `/bin/sh -c`
  opt-in that is shown verbatim, re-approval on any argv change, plain-text
  rendering only, output and time caps, per-widget and global concurrency
  limits, backoff, and moving commands out of the Shell's cgroup.
- **Gates and ordering.** Reversible steps come first, and a failed phase
  means no README claim change.
- **`gnome-extensions pack` with `--extra-source` directories** works as
  described (verified). An allow-list test on the zip is the right check.
- **Interactivity notes for M2:** raw event signals rather than
  `ClickAction`/`ClickGesture`, and the DING click-capture risk.
