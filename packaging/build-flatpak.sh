#!/usr/bin/env bash
# Build a local Flatpak bundle. Requires flatpak-builder and the GNOME 51
# runtime/SDK (user or system). The bundle is written to dist/.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MANIFEST="$ROOT/packaging/flatpak/io.github.brent_holden.Widgetry.json"
BUILD="$ROOT/dist/flatpak-build"
REPO="$ROOT/dist/flatpak-repo"
OUT="$ROOT/dist/widgetry.flatpak"

command -v flatpak-builder >/dev/null 2>&1 || {
    echo "flatpak-builder is required" >&2
    exit 1
}
mkdir -p "$ROOT/dist"
flatpak-builder --user --force-clean --repo="$REPO" "$BUILD" "$MANIFEST"
flatpak build-bundle "$REPO" "$OUT" io.github.brent_holden.Widgetry
echo "$OUT"