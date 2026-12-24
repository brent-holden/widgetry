# Phase 0b plan review

Reviewed: `docs/PARITY_PLAN.md` section 5 and the 0b-related rows of 5.1 and 7
(M2b), from the uncommitted working tree on `main` at `b629d1e`. Line numbers
like `L696` point into that file. Code references are to `b629d1e`.

Everything marked **verified** below was run on this machine (Fedora 45,
GNOME Shell 51.2, gjs 1.90.2, libadwaita 1.10.0, GTK 4.24.2), or in an
`ubuntu:24.04` podman container (gjs 1.80.2, libadwaita 1.5.0, GTK 4.14.5).
Every experiment used a temporary HOME, XDG directories and private buses.

## Verdict

**Not ready to hand to the coder as written. It will be ready after two
Blocker fixes and a smaller 0b-1.** The structure is right: split at the point
where Python stops being needed, gate on an owner sign-off, freeze oracles
before deleting anything. But:

- The concurrency design's guard against text editors does nothing with the
  flags the plan specifies.
- 0b-1 installs a broken Settings button through every non-zip install path.
- Several prefs-process "facts" are wrong or missing: the host exits 2 s after
  close, GNOME 46 does not await `fillPreferencesWindow`, and N4 is not
  actually a limitation.
- 0b-1 is still too big for one session. The biggest unplanned cost is that
  the preview's data plumbing lives in `shell/desktop.js`, which prefs cannot
  import.

---

## Blockers

### B1. The etag check is silently disabled by `REPLACE_DESTINATION` (5.3 step 7, L696-699; N6, L621)

**Verified** with gjs 1.90 on ext4:

```
replace_contents(text, etag, false, PRIVATE | REPLACE_DESTINATION)  → succeeds after an external write (no WRONG_ETAG)
replace_contents(text, etag, false, PRIVATE)                        → WRONG_ETAG
```

With the flags in the plan, a text editor's change made between the fresh read
and the write is overwritten without any error. That defeats the one thing the
etag is there for (N6: "the etag still catches text editors"). The planned
`store.test.js` row 2 (L725) only catches this if the "injected hook" really
writes the file. A mocked `replace` would hide it.

**Change:**

- Drop `REPLACE_DESTINATION` from step 7. Pass the etag with `PRIVATE` only.
  The first write, when there is no file, passes `etag = null`.
- Spell out in 5.3 that store tests use real files and real external writes
  (`GLib.file_set_contents` from the hook), never a mocked GIO call.
- Note that GIO's etag check is still stat-then-rename. That's fine, because
  the lock serialises Widgetry's own writers.

### B2. 0b-1 ships `prefs.js` without `prefs/` through packages and `install.sh` (5.7 is deferred to 0b-2; task 11 only updates the zip)

- `packaging/stage.sh:27-31` installs `gnome-extension/*.js`, which picks up
  `prefs.js`, plus `lib/*.js` and `shell/*.js`.
- `scripts/widgetry-extension.sh:66-71`, which `install.sh:114` uses, has the
  same file list.
- Neither copies `prefs/`.

Every RPM, DEB, Arch package or checkout install built from the 0b-1 branch
therefore has `hasPrefs: true`. The Extensions app shows a Settings button that
opens the host's "Unable to display the settings" error page. That includes
the owner's G-0b1 real-session check (5.9 item 6) unless they happen to use
the zip. The plan doesn't say how the owner installs the 0b-1 build.

**Change:**

- Task 11 updates `stage.sh` and `widgetry-extension.sh install` to copy
  `prefs/*.js`.
- `test_packaging.py` and `test_install.py` assert that the installed
  extension tree equals the zip's file list. Better: one manifest file, read by
  all three.
- 5.9 item 6 names the install method and says that re-login is needed before
  the Extensions app shows the Settings button.

---

## Major

### M1. 0b-1 is still too large for one session, and the hardest part is unplanned (5.0, 5.10)

0b-1 as written contains:

- the store
- Python changes
- zones
- geocoding plus the city chooser
- a re-architected UI: the sidebar-plus-editor in `window.py` becomes list
  rows plus pushed subpages, so it is a redesign, not a port
- the canvas
- forms for 23 types
- presets and appearance
- the banner
- teardown
- the smoke test
- the harness step
- the Ubuntu job
- docs

Tasks 7 and 8 alone are each a full session. Where the coder will get stuck:

1. **Preview data plumbing.** `canvas.py` is only the drawing and drag code.
   On the JS side, the logic that turns a config into positioned, populated
   cards lives in `shell/desktop.js:350-528`: `_position`, `_tick` with the
   per-tick budget, `_dataFor`, `_artSurface` and `_update`. `desktop.js`
   imports `St` and `Main`, so prefs can't import it. **Verified:** both
   `shell/*.js` files fail to import outside the Shell, and all ten `lib/*.js`
   import fine with Gtk 4 and Adw loaded. So N2 holds for `lib/`, but the plan's
   "port `canvas.py`" produces a *third* implementation of placement and data
   wiring, next to Python and `desktop.js`.

   There is also no `lib/` reader for the calendar copy in
   `$XDG_RUNTIME_DIR/widgetry/calendar.json` (5.4.5). Only the Shell writer
   (`shell/calendar.js:91`) and the Python reader (`providers.py:334-345`)
   exist.

   See M7.
2. **Forms for 23 types "one for one"** with `window.py:470-850`: about 380
   lines of hand-wired rows. A declarative option table (type → rows, choices,
   validation message) would be faster and less buggy. 0b-2's CLI
   `set option.NAME` could reuse it.
3. **City search and chooser.** Async Soup, a dialog, cancellation, offline
   mode and parity fixtures. This is self-contained and can be deferred (see
   the suggested scope).
4. **Cross-process tests** (M8) and **GNOME 46 behaviour** (M3) will each cost
   debugging time the plan doesn't budget.

**Is the canvas-width gate meaningful?** Only as a regression check.

- N1 has now been reproduced three times. My headless-Shell rerun gave
  `group=576 win=1100 sub=1100x734` at a 1600×1000 virtual monitor. Under
  Xvfb, a second nested `push_subpage` (canvas → editor) got 1090 px, and
  `pop_subpage` restored the first page.
- The "stop and report: M5 unresolved" branch in task 6 cannot realistically
  fire.
- The real layout risks are elsewhere:
  - The 1100×780 default doesn't fit a 1366×768 laptop.
  - The editor subpage mixes a reduced canvas with `PreferencesGroup`s, which
    need their own `Adw.Clamp` once they're outside a `PreferencesPage`.

  Gate those instead (see Minor 9).

### M2. The Python side can still lose an update silently (5.3 "Python side", L707-718; N8)

- `window.py:850-852` (`_save_store`) records `_last_disk_signature` by
  `stat()`ing **after** `store.save()` returns.
- The plan puts the lock inside `ConfigStore.save()` only.

Sequence:

1. Python saves and releases the lock.
2. Prefs takes the lock and writes.
3. Python's post-save `stat()` records **prefs'** file as its own.
4. Python's poll (`window.py:903-907`) sees no change and never reloads.
5. Python's next save passes the signature check and overwrites prefs' edit.

Nothing is reported. This is exactly the "concurrent edits with the Python app
open" scenario in the owner checklist (L995).

**Change:**

- `atomic_write` returns the signature from `os.fstat()` on the temporary file
  before `os.replace`. The inode, device, size and mtime survive the rename.
  `ConfigStore` and `window.py` use that value. Never use a later `stat()`.
- `cli.py` write commands take `config_lock` around **load, change, save**.
  Then a Widgetry-vs-Widgetry conflict can't happen, and "retry once" (L717)
  goes away. As written, 200 CLI calls against a tight GJS loop can exhaust a
  single retry, so the interop test flakes or the CLI reports false errors.
- Define what happens on lock timeout in both languages:
  - Python raises `ConfigError("busy")`.
  - GJS keeps the ops queued, retries with backoff, and shows a toast after
    2 s. It never drops them.

### M3. Prefs-process lifecycle facts are wrong or missing (R1 L628, 5.4.6 L828-839, 5.4.1)

**Verified** from the host sources: GNOME 51 from
`/usr/share/gnome-shell/org.gnome.Shell.Extensions.src.gresource`, and GNOME
46 extracted from Ubuntu 24.04's `gnome-shell-extension-prefs`.

1. **The host is not long-lived.** `dbusService.js:11` sets
   `IDLE_SHUTDOWN_TIME = 2`. `close-request` calls `release()`
   (`extensionsService.js:154-157`), and when nothing holds the host it quits
   its main loop 2 s later. Leaked GLib sources do *not* keep it alive. D-Bus
   callers do: the Extensions app's connection is tracked as a hold.
   - R1's rationale ("the teardown test prevents leaks that keep it alive") is
     wrong.
   - The real risks are different:
     - orphaned children, because gjs exit doesn't kill them
     - callbacks firing on finalized widgets while the host lingers or is
       reused
     - **async work cut off at exit**
2. **"Pending store ops are flushed first, with a 2 s limit" (L836) races
   that 2 s shutdown.**
   - If the host exits mid-flush, the op is lost and `config.json.lock` is left
     behind. Under the 10 s stale rule, every Python save in the next 8 s fails
     its 2 s acquire.
   - Returning `true` from `close-request` doesn't help. The service's handler
     is connected first, so it has already released the hold, and the host
     still exits 2 s later with the window open. A second close then logs
     "Unmatched call to release()".
   - **Change:** flush eagerly while editing (coalesced drags at most every
     120 ms, everything else immediately). Start any remaining flush
     synchronously in `close-request` and return `false`. Make the lock
     detectably dead (M4). Model the 2 s exit in the smoke test (M5).
3. **GNOME 46 does not await `fillPreferencesWindow`.**
   - 46's `extensionPrefsDialog.js` calls `prefsObj.fillPreferencesWindow(this)`
     without `await`, then immediately throws "Extension did not provide any
     UI" if `!this.visible_page`. 51 awaits it.
   - An implementation that awaits the store's async load before adding pages
     works on Fedora and fails on Ubuntu 24.04.
   - Neither planned test would notice. Both use a plain `Adw.PreferencesWindow`
     in plain gjs.
   - **Change:** 5.4.1 states that `fillPreferencesWindow` and
     `buildPreferences` add every page synchronously, fill in data
     asynchronously, and never return a promise the host must await.
4. **One prefs dialog per host, across all extensions.** A second
   `OpenExtensionPrefs` fails with `Already showing a prefs dialog`
   (**verified**). This matters for the 0b-2 launcher (M9) and for the owner
   checklist: close other extensions' settings first.
5. `Never call window.destroy()` is right. 51 overrides `destroy()` to show an
   error page; 46 doesn't override it.

### M4. The stale-lock rule is fragile (R3 L630, 5.3 steps 1-2)

- **The 10 s mtime rule is too slow for a dead holder.** It is 5× the 2 s
  acquire timeout, so a killed holder (M3.2) blocks other writers for 8 s.
- **It also breaks a live holder too eagerly.** After suspend and resume, a
  live holder's lock looks 10 s old.
- **"Delete it and retry once" has the classic double-breaker race.** A and B
  both see a stale lock. A deletes it and creates a new one. B, acting on its
  earlier observation, deletes A's fresh lock. Now two writers proceed.
- **The config directory may not exist on first run.** `Gio.File.create` then
  fails with `NOT_FOUND`, not `EXISTS` (**verified**).

**Change:**

- Write `{pid, boot_id, start_time}` into the lock: the start time is
  `/proc/<pid>/stat` field 22, and the boot id comes from
  `/proc/sys/kernel/random/boot_id`.
- Treat the lock as stale when the boot id differs or the pid is gone or was
  reused. Keep mtime only as a fallback for an unreadable lock.
- Break a lock by `rename()` to `config.json.lock.stale.<random>`. Then check
  that the renamed file's contents match the stale contents you examined. If
  they don't, move it back and wait.
- Create the directory with mode 0700 before taking the lock. Use the same code
  path in Python and GJS. The shared test vectors go in `store.test.js` and
  `test_model.py`.

### M5. The prefs smoke test is shallow (5.4.6, 5.4.7, tasks 6-10)

- **It never runs `prefs.js` or the host's dialog.** It builds a plain
  `Adw.PreferencesWindow` and calls `buildPreferences`, so the shim, the 46
  sync contract (M3.3), the `{...metadata, dir, path}` argument and the host's
  close handling are untested.

  **Verified feasible:** in plain gjs, after
  `Gio.Resource.load('/usr/share/gnome-shell/org.gnome.Shell.Extensions.src.gresource')._register()`
  with `GI_TYPELIB_PATH=/usr/lib64/gnome-shell/girepository-1.0` (for `Shew`),
  both `resource:///…/extensions/prefs.js` and `…/extensionPrefsDialog.js`
  import. So the smoke test can:
  - construct the real `ExtensionPrefsDialog` around a fake extension object,
    which runs the real `prefs.js`, or
  - run the real host (`gjs -m /usr/share/gnome-shell/org.gnome.Shell.Extensions`)
    on the private bus with a fake `org.gnome.Shell` that answers
    `GetExtensionInfo`.

  Paths differ on Ubuntu (`/usr/lib/x86_64-linux-gnu/gnome-shell/…`). Doing
  this in the Ubuntu job is what actually proves GNOME 46.
- **It drives internals, not widgets.** `gtk_smoke.py` calls `_set_option`,
  `_on_zones_apply` and similar directly, so porting it "one for one" keeps it
  shallow. Add a handful of real-widget interactions:
  - `SwitchRow.set_active`
  - `EntryRow.set_text` plus `emit('apply')`
  - `row.activate()` pushes the editor subpage, checked via `visible_page`
  - `GestureDrag` `emit('drag-begin' | 'drag-update' | 'drag-end')` on the
    canvas, then assert the store wrote the re-anchored position
- **The child-process assertion is vacuous.** `tests/headless.sh` exports
  `WIDGETRY_NO_HOST_ACCESS=1`, so providers spawn nothing and "no child
  processes remain" (L839, task 10) always passes. Inject a provider that runs
  a real `sleep` (the helpers already exist: `tests/js/helpers.js`
  `processesMatching`, `tests/js/cleanup.test.js:19-29`).
- **It doesn't model the host exit.** After `close()`, quit the loop 2 s later,
  as the real host does. Then assert that the pending drag op is on disk and no
  `config.json.lock` remains.

### M6. N4 is wrong: the harness prefs step can and should be a Must (N3/N4 L618-619, task 11, 5.9 item 3)

**Verified** in a headless Shell 51:

- Setup: temporary HOME, XDG dirs and `XDG_RUNTIME_DIR`, a private bus started
  *after* the exports, and a `<servicedir>` holding only a copy of the
  `org.gnome.Shell.Extensions.service` file.
- After `OpenExtensionPrefs`, a helper's
  `global.display.list_all_windows()` returned
  `probe@test|org.gnome.Shell.Extensions|1100x780`, and
  `global.get_window_actors().length === 1`.
- The host's environment was the private one: `WAYLAND_DISPLAY=wayland-0` (the
  headless Shell's socket in the temporary runtime dir), `DISPLAY` unset,
  temporary `HOME` and `XDG_RUNTIME_DIR`.
- When the Shell went away, the host exited on its own.

So the step can assert through both the Shell window list and the probe file.

**Safety note.** N3 says the planner's original probe started
`dbus-run-session` *before* exporting the temporary environment. In that setup
the activated host inherits the real `XDG_RUNTIME_DIR`, so its Wayland
connection can land on the **owner's real session**. That may be why the
headless Shell listed no windows.

**Change:**

- Make the harness prefs step a Must.
- Have it record the host's `WAYLAND_DISPLAY`, `XDG_RUNTIME_DIR` and `HOME` in
  the probe, and fail if any of them is outside `$WORK`.
- Strike N4.

### M7. Extract a Shell-free scene module instead of porting `canvas.py` (5.4.1, 5.4.5, task 7)

**Change:**

- Before task 7, move these out of `shell/desktop.js` into a `lib/scene.js`
  with no `St` or `Main`:
  - the placement math from `_position`
  - card measurement and sizing
  - data-for-widget (`_dataFor`, the `_update` extras)
  - history recording and the tick scheduler with its budget
  - a calendar-copy reader
- `desktop.js` keeps the actors and `Main.layoutManager`. `prefs/canvas.js`
  keeps the `DrawingArea`, frame transform, hit test and drag.
- The Phase 0a harness (per-widget invariants, reposition without rebuild)
  guards the refactor. `canvas.test.js` tests `scene.js` geometry against
  `test_render.py:178-191`.

This removes the largest source of preview/desktop divergence and shrinks
task 7.

### M8. The cross-process interop test doesn't prove what it claims (L730, task 5)

- **A final `A199`/`B199` only shows that the *last* write of each writer
  survived.** A lost intermediate update is invisible because each writer
  touches only its own widget. Matching logged op counts says nothing about
  what's in the file.
- **There is little real overlap.** **Measured:** a Python CLI `set` takes
  about 50 ms, so 200 calls take about 10 s. A GJS loop of 200 flushes takes
  well under a second, so most Python writes see no contention.
- **It doesn't test the risky writer.** It exercises the operation-shaped CLI,
  not the Python *editor's* snapshot save (`ConfigStore` load once, save many
  times), which is what N8 and M2 are about.

**Change:**

- Run a watcher process that polls the file, about every 5 ms, and asserts that
  each widget's counter never goes backwards.
- Pace the GJS writer, for example with a random 0-20 ms delay, so both
  writers overlap for the whole run.
- Add an editor-shaped Python writer: one `ConfigStore`, repeated save, and on
  `ConfigConflict` reload and re-apply. Assert that no GJS op was ever reverted.
- Record the contention counters (lock waits, conflicts, etag retries). Fail if
  they are all zero, because then the test proved nothing.

Keep it to about 50 ops per writer so it stays fast.

### M9. The 0b-2 launcher's enable/open logic is partly built on wrong assumptions (5.5 `gui`, L885-904)

**Verified** in a headless Shell 51:

- **Upgrade before re-login works.** An extension loaded *without* `prefs.js`
  reports `hasPrefs: false`. After `prefs.js` was added on disk:
  - `gnome-extensions prefs UUID` refuses ("doesn't have preferences", exit 2)
  - D-Bus `OpenExtensionPrefs(UUID, '', {})` **succeeds** and loads the new
    `prefs.js` from the extension's `path`

  So on a 0.3.x → 0.4 package upgrade, where the path is the same, the launcher
  can open prefs immediately. Step 2's "it has no prefs (0.3.1 still loaded) →
  re-login dialog" is unnecessarily pessimistic. Only the Extensions app's
  Settings button waits for re-login.
- **Fresh install before re-login:**
  - `GetExtensionInfo` returns `{}`.
  - `gnome-extensions enable` prints "does not exist", exits 2, and does **not**
    add the UUID to `enabled-extensions`.
  - D-Bus `EnableExtension` returns `false` and changes nothing.

  The plan's settings-based queue is therefore required, and correct. It must
  also do two more things:
  - **remove the UUID from `disabled-extensions`**, as
    `widgetry-extension.sh:40-50` does today
  - handle `disable-user-extensions = true`, or the queued extension still
    won't start
- **Handle `Already showing a prefs dialog`** (M3.4) with a clear message.
- **`.desktop` startup notification.** The window belongs to
  `org.gnome.Shell.Extensions`, not to Widgetry, so the launcher's startup
  notification never completes. Set `StartupNotify=false`.

**Change:** rewrite step 1 as "the Shell knows the UUID and `prefs.js` exists
under the reported `path`: enable if needed, then `OpenExtensionPrefs`". Add
the `disabled-extensions` and `disable-user-extensions` handling to step 2.
Add the three verified behaviours to the launcher tests in 0b-2 task 2.

### M10. Is 0b-1 released? Two editors need an explicit answer (5.8 0b-1, task 13)

- The plan never says whether 0b-1 is tagged.
- 5.8's "the Widgetry app remains the main editor **in this release**"
  implies it is.
- `release.yml` builds on any published release.

If 0b-1 reaches users, they get:

- an app-grid "Widgetry" (Python, sidebar layout)
- an Extensions-app "Settings" (GJS, list plus subpages)

Both edit the same file, with conflict toasts in one of them.

**Change:** decide in 5.0.

- **Preferred:** 0b-1 merges to `main` but is not tagged. The README paragraph
  says the in-extension preferences are a preview available only in checkout
  builds.
- **If it is released:** show an `Adw.Banner` in prefs ("Preview: the Widgetry
  app is still the main editor"). Add one line to the Python editor's menu or
  About. List the two-editor behaviour and the conflict toast under README
  Limitations.

---

## Minor

1. **The Adw 1.6+ regex (5.2, R4) is class-level only.**
   - It misses property and method additions in Adw 1.6-1.10, GTK API newer
     than 4.14, and JS features newer than SpiderMonkey 115 (gjs 1.80):
     `Set.prototype.union`, `Promise.withResolvers`, `Object.groupBy`, iterator
     helpers. Fedora's gjs 1.90 accepts all of these.
   - Add a regex for those JS features too. The Ubuntu job is the real check.
   - **Verified feasible:** in `ubuntu:24.04`, the plan's apt list installs
     cleanly, all 58 current JS tests pass, and `render_smoke.js` passes under
     `xvfb-run`.
   - Every Adw class the plan uses exists in 1.5: `Banner`, `AlertDialog`
     (with `choose`), `ToolbarView`, `NavigationPage`, `SwitchRow`, `SpinRow`,
     `EntryRow`, `PasswordEntryRow`, `ComboRow`, `AboutDialog`, `Toast`, and
     `PreferencesWindow.push_subpage`/`pop_subpage`/`add_toast`. All the
     forbidden 1.6+ classes are absent.
   - Make task 12 a Must: replace "or its absence is reported" (L977) with
     "green".
2. **`shell/` is never exercised on GNOME 46**, although `metadata.json` claims
   46. This predates the plan and isn't 0b scope. Note it in the report, and
   consider a later stretch goal: the headless harness in an `ubuntu:24.04`
   container.
3. **R5 is moot.** 46 and 51 both use `ExtensionState.ACTIVE = 1` and
   `INACTIVE = 2`, and both serialise `enabled` and `hasPrefs` (**verified**
   in both `misc/extensionUtils.js`). Keep the tolerant parsing, but drop the
   "verify in the Ubuntu job" work item.
4. **`tzdata.zi` differs by distro.**
   - Fedora: 345 `Z` lines and 253 `L` lines.
   - Ubuntu 24.04: 447 `Z` lines (it builds with backzone).
   - So `resolveZone` must treat zones and links alike.
   - It must also pick the first match in **code-point** order, as Python's
     `sorted(available_timezones())` does (`model.py:247-250`). For example,
     `America/Indiana/Indianapolis` sorts before `America/Indianapolis`. Never
     use `localeCompare`.
   - The parity fixtures must not depend on how a name is classified.
5. **Wrong line references** that will mislead the coder:
   - Task 7's "gtk_smoke.py lines 51-74" is really lines **78-105**.
   - Task 8's "79-177" is really **107-224**.
   - In "Changes after review" (L38-41):
     - M3 points to "section 5.3"; the CLI is in 5.5.
     - M5 points to 5.2; prefs is 5.4.
     - M6 points to "5.4 and 6.3"; the writer is 5.3.
   - `model.py:227-251` (5.4.3): `resolve_zone` is at **237-251**.
6. **`WIDGETRY_CONFIG` mismatch.** `store.js` will honour it (5.4.7), but the
   extension ignores it (`desktop.js:90-91`). A user who sets it in
   `environment.d` would edit one file and see another. Honour it only when a
   test flag is also set, or document the mismatch.
7. **N7's static scan is weak.** Also assert in the harness that
   `config.json`'s bytes, inode and mtime are unchanged after the whole run.
   That is cheap and actually proves "the extension never writes".
8. **First run.** For a missing `config.json`, spell out the behaviour: starter
   or default config in memory, the first write with `etag = null`, and the
   directory created with mode 0700.
9. **Better layout gates:**
   - canvas at least 1000 px in a 1100 px window (keep as a regression)
   - the window fits a 1366×768 monitor
   - the editor subpage's groups are clamped and its reduced canvas is at least
     some minimum height

   Record screenshots in `dist/phase0b1/`.
10. **0b-2 task 6, the pre-deletion gate, re-runs only three suites.** Also
    re-run:
    - `test_cli_parity.py`
    - `test_lib_parity.py`
    - `test_store_interop.py`
    - the package upgrade jobs

    Also require the owner's sign-off to be recorded in `REPORT.md` before the
    deletion commit, and make the deletion a single revertable commit.
11. **`%posttrans rm -rf %{_datadir}/widgetry/widgetry` (5.7).** RPM already
    removes files the old package owned. Check in the upgrade test whether
    0.3.1 really leaves unowned `__pycache__` before adding a recursive `rm`
    to a scriptlet. The same applies to the DEB `postinst` and Arch
    `post_upgrade`.
12. **`widgetry-extension.sh enable-auto` without Python (L903).** Editing a
    strv with the `gsettings` CLI means parsing GVariant text. Call
    `gjs -c` with `Gio.Settings` instead.
13. **The calendar preview is empty** until the extension has written
    `calendar.json` for an enabled calendar widget. Document it in the
    preview, or show "Calendar appears after the desktop shows it".
14. **M2b factual check:**
    - These match GitHub's documentation as I know it: REST 60 requests per
      hour unauthenticated and 5,000 authenticated; search 10 and 30 requests
      per minute; commit search sees the default branch only; GraphQL
      requires a token.
    - Alpha Vantage's free tier at about 25 requests per day matches as well.
    - The events API window (90 days, 300 events) may have changed. The plan
      already says to verify, which is right.
    - The dependencies are right, with one nuance: item 1 (`Refresh`) doesn't
      strictly need 0b-2, because `gdbus call` works without the CLI.
    - The `Secret-1` typelib is present (Fedora's `libsecret`) and imports in
      plain gjs. Importing it inside the Shell is still unverified, as the plan
      says.
    - Nothing in Phase 0b blocks M2b. When M2b lands, the 0b-2 dependency
      lists will need a libsecret typelib entry (`gir1.2-secret-1` on Debian).

---

## Suggested 0b-1 scope

**0b-1 (this session), all Must:**

1. Baseline. Import rules, plus the SpiderMonkey 115 feature regex.
2. `lib/store.js` with the corrected protocol:
   - no `REPLACE_DESTINATION`
   - PID/boot-id lock, broken by rename
   - defined timeout behaviour
   - directory creation
   - real-file tests
3. Python, kept minimal:
   - `config_lock`
   - the signature from `fstat` in `atomic_write`
   - `ConfigConflict` in `ConfigStore.save`
   - the CLI holding the lock across load, change and save
   - the editor's conflict toast

   Plus a small, paced interop test with a monotonic watcher and an
   editor-shaped writer.
4. `lib/scene.js` extracted from `shell/desktop.js` (M7). The harness stays
   green.
5. `lib/zones.js`. This is small and needed for world-clock parity.
6. `prefs.js` with a synchronous fill, plus:
   - the editor skeleton
   - the canvas: drag, clamp, re-anchor, hit test, 120 ms coalesced saves
   - the list with add, remove and move
   - the common-field editor
   - **data-driven** forms for all 23 types
   - presets and appearance
   - external-change reload and the read-only banner
7. The "widgets are off" banner. It is small and testable with the fake
   service.
8. Teardown, plus the smoke test run through the real host dialog or service
   (M5): real-widget interactions, an injected `sleep` child, and the 2 s exit
   modelled.
9. Packaging parity for `prefs/`: zip, `stage.sh`, `widgetry-extension.sh`,
   with tests (B2).
10. The Ubuntu 24.04 job, green (verified feasible).
11. The harness prefs step as a Must, with the environment-isolation assertion
    (M6).
12. Docs, including the release decision (M10).

**Deferred to a short 0b-1b before G-0b1 sign-off. It must land before 0b-2
deletes anything:**

- Geocoding in `lib/weather.js`, the city chooser, and their parity tests. In
  0b-1, the weather and sky forms show the current place read-only with "Change
  the city in the Widgetry app".
- Preview extras beyond the starter set, such as album art.

Update G-0b1 (5.9) so that it requires 0b-1b, and move "city search" in the
owner checklist after 0b-1b.

---

## What is good

- **The split.** Python stays as the live oracle until the replacements are
  proven. Deletion is gated on artefacts *and* a human check on a real session
  (N12). The agent stops before item 6.
- **Operation replay instead of snapshot writes** (5.3) is the right model.
  With B1 and M2/M4 fixed, it gives no lost updates among Widgetry writers and
  only bounded, reported loss against a text editor.
- **N1 and N2 are correct and verified.** The pushed `NavigationPage` is
  unclamped, and every `lib/` module imports in a Gtk process. The plan forbids
  `window.destroy()` and keeps `lib/` free of Gtk.
- **N5 (no GSettings, no schemas)** keeps the zip simple. **N13** sensibly
  keeps M2b out of 0b while leaving a place for secrets.
- **N3 is correct.** The prefs host needs a `<servicedir>` on the harness bus.
  It works exactly as described, and better than N4 feared.
- **The 0b-2 test-porting table (5.6)**, with byte-identical frozen fixtures
  and "every Python test function mapped", is the right bar for deleting an
  oracle.
- **Hermeticity rules are applied consistently**: temporary HOME and XDG,
  private buses, `NO_HOST_ACCESS`, offline weather, fake Soup sessions.
