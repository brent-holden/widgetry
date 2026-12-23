#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

"$ROOT/tests/headless.sh"
bash -n "$ROOT/install.sh" "$ROOT/scripts/widgetry-extension.sh" "$ROOT/scripts/make-zip.sh"
if command -v node >/dev/null 2>&1; then
    for script in "$ROOT"/gnome-extension/*.js "$ROOT"/gnome-extension/*/*.js; do
        node --check "$script"
    done
fi
if command -v gjs >/dev/null 2>&1; then
    gjs -m "$ROOT/tests/extension_smoke.js"
    gjs -m "$ROOT/tests/render_smoke.js" "${TMPDIR:-/tmp}/widgetry-render-smoke.png"
fi
if command -v desktop-file-validate >/dev/null 2>&1; then
    desktop-file-validate "$ROOT/data/"*.desktop
fi
if command -v appstreamcli >/dev/null 2>&1; then
    appstreamcli validate --no-net "$ROOT/data/"*.metainfo.xml
fi
printf '\nWIDGETRY_VERIFY_OK\n'