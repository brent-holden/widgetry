#!/usr/bin/env bash
# Build the Widgetry .deb (all architectures) into dist/.
#   packaging/build-deb.sh        needs: dpkg-deb
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
version=$(sed -n 's/^__version__ = "\(.*\)"/\1/p' "$here/widgetry/__init__.py")
if [[ -z "$version" ]]; then
    echo "could not determine version from widgetry/__init__.py" >&2
    exit 1
fi
if ! command -v dpkg-deb >/dev/null 2>&1; then
    echo "dpkg-deb is required (install dpkg)" >&2
    exit 1
fi

root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT
"$here/packaging/stage.sh" "$root"

# Debian keeps the licence and changelog in /usr/share/doc/<package>/.
rm -rf "$root/usr/share/licenses"
doc="$root/usr/share/doc/widgetry"
install -d "$doc"
{
    cat <<'COPYRIGHT'
Format: https://www.debian.org/doc/packaging-manuals/copyright-format/1.0/
Upstream-Name: Widgetry
Source: https://github.com/brent-holden/widgetry

Files: *
Copyright: 2026 Widgetry contributors
License: MIT
COPYRIGHT
    sed 's/^/ /; s/^ *$/ ./' "$here/LICENSE"
} > "$doc/copyright"
printf 'widgetry (%s) unstable; urgency=medium\n\n  * Widgetry %s; see https://github.com/brent-holden/widgetry/releases\n\n -- Brent Holden <brent.holden@gmail.com>  %s\n' \
    "$version" "$version" "$(LC_ALL=C date -R)" | gzip -9n > "$doc/changelog.gz"
chmod 0644 "$doc"/*

install -d "$root/DEBIAN"
size=$(du -sk --exclude=DEBIAN "$root" | cut -f1)
cat > "$root/DEBIAN/control" <<CONTROL
Package: widgetry
Version: $version
Section: gnome
Priority: optional
Architecture: all
Maintainer: Brent Holden <brent.holden@gmail.com>
Installed-Size: $size
Depends: python3, python3-gi, python3-gi-cairo, python3-cairo, gir1.2-glib-2.0, gir1.2-gtk-4.0, gir1.2-adw-1, gir1.2-gdkpixbuf-2.0, gir1.2-pango-1.0, tzdata, gnome-shell (>= 46), gnome-shell (<< 52)
Recommends: iputils-ping, upower, flatpak
Homepage: https://github.com/brent-holden/widgetry
Description: Friendly, configurable desktop widgets for GNOME
 Widgetry puts clocks, system statistics, weather, a calendar, the song now
 playing, and more directly on the GNOME desktop as frosted-glass cards.
 Arrange them by dragging on a live preview of your desktop; no
 configuration files are needed.
 .
 A GNOME Shell extension draws the widgets below your windows on Wayland. It
 is installed for all users but not enabled automatically: open Widgetry
 after logging in again and choose Enable.
 .
 Everything except weather and an optional internet ping is read locally.
CONTROL

mkdir -p "$here/dist"
out="$here/dist/widgetry_${version}_all.deb"
dpkg-deb --build --root-owner-group -Zxz "$root" "$out" >/dev/null
echo "$out"
