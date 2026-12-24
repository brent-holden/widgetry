#!/usr/bin/env bash
# Build the Widgetry Arch Linux package (.pkg.tar.zst) into dist/.
#   packaging/build-arch.sh        needs: makepkg (Arch Linux), run as a normal user
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
version=$(sed -n 's/^__version__ = "\(.*\)"/\1/p' "$here/widgetry/__init__.py")
if [[ -z "$version" ]]; then
    echo "could not determine version from widgetry/__init__.py" >&2
    exit 1
fi
if ! command -v makepkg >/dev/null 2>&1; then
    echo "makepkg is required (run this on Arch Linux or in an archlinux container)" >&2
    exit 1
fi

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
sed "s/@VERSION@/$version/" "$here/packaging/arch/PKGBUILD" > "$work/PKGBUILD"
# Same name and top-level directory as the GitHub release tarball.
tar -C "$here" --exclude=.git --exclude=dist --exclude=__pycache__ \
    --exclude=.pytest_cache --exclude=.flatpak-builder \
    --transform "s,^\.,widgetry-$version," -czf "$work/widgetry-$version.tar.gz" .
(cd "$work" && PKGDEST="$work/out" makepkg --nodeps --noconfirm --cleanbuild >/dev/null)

mkdir -p "$here/dist"
cp "$work"/out/widgetry-"$version"-*.pkg.tar.zst "$here/dist/"
ls -1 "$here"/dist/widgetry-"$version"-*.pkg.tar.zst
