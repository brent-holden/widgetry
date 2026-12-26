#!/usr/bin/env bash
# Build the Widgetry .rpm (noarch) into dist/.
#   packaging/build-rpm.sh        needs: rpm-build, desktop-file-utils, libappstream-glib
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
version=$(tr -d '[:space:]' < "$here/VERSION")
if [[ -z "$version" ]]; then
    echo "could not determine version from VERSION" >&2
    exit 1
fi

top=$(mktemp -d)
trap 'rm -rf "$top"' EXIT

rpmbuild -bb --quiet \
    --define "_topdir $top" \
    --define "widgetry_version $version" \
    --define "widgetry_src $here" \
    --define "widgetry_date $(LC_ALL=C date '+%a %b %d %Y')" \
    "$here/packaging/widgetry.spec"

mkdir -p "$here/dist"
find "$top/RPMS" -name '*.rpm' -exec cp {} "$here/dist/" \;
ls -1 "$here"/dist/widgetry-"$version"-*.rpm
