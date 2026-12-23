#!/usr/bin/env bash
# Install Widgetry's files into a root tree, as a system package lays them out.
#
#   packaging/stage.sh DESTDIR
#
#   /usr/bin/widgetry                                      launcher
#   /usr/share/widgetry/widgetry/                          the Python package
#   /usr/share/gnome-shell/extensions/<uuid>/              the desktop renderer
#                                                          (extension.js, lib/, shell/)
#   /usr/share/applications, metainfo, icons, license, docs
#
# The extension is installed for all users but never enabled by the package;
# each user turns it on from the Widgetry app (or gnome-extensions enable).
set -euo pipefail

dest="${1:?usage: stage.sh DESTDIR}"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
id=io.github.brent_holden.Widgetry
uuid=widgetry@brent-holden.github.io

install -d "$dest/usr/share/widgetry/widgetry"
install -m 0644 "$here"/widgetry/*.py "$dest/usr/share/widgetry/widgetry/"

install -Dm 0755 "$here/packaging/widgetry-launcher" "$dest/usr/bin/widgetry"

extension="$dest/usr/share/gnome-shell/extensions/$uuid"
install -d "$extension/lib" "$extension/shell"
install -m 0644 "$here/gnome-extension/metadata.json" "$here/gnome-extension/stylesheet.css" \
    "$here"/gnome-extension/*.js "$extension/"
install -m 0644 "$here"/gnome-extension/lib/*.js "$extension/lib/"
install -m 0644 "$here"/gnome-extension/shell/*.js "$extension/shell/"

install -Dm 0644 "$here/data/$id.desktop" "$dest/usr/share/applications/$id.desktop"
install -Dm 0644 "$here/data/$id.metainfo.xml" "$dest/usr/share/metainfo/$id.metainfo.xml"
install -Dm 0644 "$here/data/$id.svg" "$dest/usr/share/icons/hicolor/scalable/apps/$id.svg"
install -Dm 0644 "$here/LICENSE" "$dest/usr/share/licenses/widgetry/LICENSE"
install -Dm 0644 "$here/README.md" "$dest/usr/share/doc/widgetry/README.md"
