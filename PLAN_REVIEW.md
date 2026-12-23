# Plan review

## Scope check

The core request is "desktop widgets without Conky's configuration burden." The
plan addresses that with a visual editor and a real GNOME Shell renderer, not a
mockup. The CLI and tests keep the project independently runnable.

## Architecture review

- **Wayland constraint:** using a shell extension is necessary; a normal GTK
  window would be unreliable or impossible to place below other windows.
- **Process model:** no resident Python daemon. The editor writes JSON and the
  shell reads it, which keeps idle overhead small and failure modes simple.
- **Failure isolation:** malformed configuration is read-only and preserved.
  The extension falls back to its built-in starter layout rather than crashing
  GNOME Shell.
- **Security/privacy:** all data sources are local except weather, which
  sends only a chosen city's name (once) and coordinates to Open-Meteo. There
  are no arbitrary commands, accounts, IP geolocation, or telemetry.
- **Fedora fit:** GTK4/libadwaita, XDG paths, AppStream/desktop metadata, a
  user-local installer, and no root requirement.

## Risks and follow-up

1. **Background actor behavior is version-sensitive.** The extension is tested
   in GNOME Shell 51 headless mode, but multi-monitor and overview behavior
   still need manual coverage on a real session.
2. **Rendering and stats are implemented in both Python and JavaScript.** The
   formats are tested independently, but a future shared schema/conformance
   fixture would reduce drift.
3. **Two renderers must stay in step.** The Python preview and the Shell
   renderer are separate implementations of the same design. Both are covered
   by render tests, and `tests/render_smoke.js` checks that measured and drawn
   heights agree, but a visual diff between them would catch drift sooner.
4. **The extension is not Flatpak-packaged.** A system extension cannot be
   delivered cleanly inside an ordinary Flatpak sandbox; RPM/user-local install
   is the honest initial route.
5. **Network totals can include VPN/virtual interfaces.** This is documented;
   per-interface selection would be a useful later option.
6. **Weather depends on a third-party service.** Open-Meteo is free for
   non-commercial use. If it changes terms or availability, cached data keeps
   cards useful offline, but a provider abstraction would be needed.
7. **Frosted glass is a wallpaper blur, not a compositor blur.** It is exact
   for the desktop layer Widgetry draws into, but anything else drawn on the
   desktop (icon extensions) is not blurred.

## Verdict

The scope is appropriate for a first release: useful, local, visually
configurable widgets with a real Wayland implementation, while leaving network
widgets and arbitrary-command execution out until they can be designed safely.