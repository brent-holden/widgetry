#!/usr/bin/env bash
# Install Widgetry's files into a root tree, as a system package lays them out.
#
#   packaging/stage.sh DESTDIR
#
#   /usr/bin/widgetry                                      GJS CLI launcher
#   /usr/bin/widgetry-editor                               Python editor launcher
#   /usr/share/widgetry/cli/                               the GJS command line
#   /usr/share/widgetry/VERSION                            the CLI's version
#   /usr/share/widgetry/widgetry/                          the Python package
#                                                          (editor/tests, retained)
#   /usr/share/gnome-shell/extensions/<uuid>/              the desktop renderer
#                                                          (extension.js, lib/, shell/)
#   /usr/share/applications, metainfo, icons, license, docs
#
# The GJS CLI is the `widgetry` command. The Python editor is still installed
# for now and stays reachable as `widgetry-editor`; deleting it is gated on
# owner real-session sign-off (PARITY_PLAN.md N12/G-0b1).
#
# The extension is installed for all users but never enabled by the package;
# each user turns it on from the Widgetry app (or gnome-extensions enable).
set -euo pipefail

dest="${1:?usage: stage.sh DESTDIR}"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
id=io.github.brent_holden.Widgetry
uuid=widgetry@brent-holden.github.io

# GJS command line and its version source.
install -d "$dest/usr/share/widgetry/cli"
install -m 0644 "$here"/cli/*.js "$dest/usr/share/widgetry/cli/"
install -Dm 0644 "$here/VERSION" "$dest/usr/share/widgetry/VERSION"

# Retained Python editor/package (coexistence until the deletion gate).
install -d "$dest/usr/share/widgetry/widgetry"
install -m 0644 "$here"/widgetry/*.py "$dest/usr/share/widgetry/widgetry/"

install -Dm 0755 "$here/packaging/widgetry-launcher" "$dest/usr/bin/widgetry"
install -Dm 0755 "$here/packaging/widgetry-editor-launcher" "$dest/usr/bin/widgetry-editor"

extension="$dest/usr/share/gnome-shell/extensions/$uuid"
# Exactly the files in packaging/extension-files.txt (shared with install.sh
# and make-zip.sh), keeping their directories.
while read -r file; do
    [[ -z "$file" || "$file" == \#* ]] && continue
    install -Dm 0644 "$here/gnome-extension/$file" "$extension/$file"
done < "$here/packaging/extension-files.txt"

install -Dm 0644 "$here/data/$id.desktop" "$dest/usr/share/applications/$id.desktop"
install -Dm 0644 "$here/data/$id.metainfo.xml" "$dest/usr/share/metainfo/$id.metainfo.xml"
install -Dm 0644 "$here/data/$id.svg" "$dest/usr/share/icons/hicolor/scalable/apps/$id.svg"
install -Dm 0644 "$here/LICENSE" "$dest/usr/share/licenses/widgetry/LICENSE"
install -Dm 0644 "$here/README.md" "$dest/usr/share/doc/widgetry/README.md"
