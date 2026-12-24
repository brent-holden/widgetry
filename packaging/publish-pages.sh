#!/usr/bin/env bash
# Publishes Widgetry's landing page and its own Flatpak repository on GitHub
# Pages (https://brent-holden.github.io/widgetry/), so installs update with
# `flatpak update` and GNOME Software.
#
#   packaging/publish-pages.sh     build, sign, add to the repository, push gh-pages
#   packaging/publish-pages.sh --site-only
#                                  only update the landing page and install.sh
#
# The landing page is edited in site/index.html. The repository is an OSTree
# repo on the orphan branch gh-pages, replaced (force-pushed) as a single
# commit each time so old builds don't pile up in git; the last three builds
# stay in the repo itself.
#
# Signing key: a dedicated, passphrase-less GPG key in
# ~/.local/share/widgetry-release/gnupg (override with WIDGETRY_GNUPGHOME).
# Installs only accept updates signed with it: back that directory up.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
SITE_ONLY=0
[ "${1:-}" = "--site-only" ] && SITE_ONLY=1

APP=io.github.brent_holden.Widgetry
URL=https://brent-holden.github.io/widgetry
MANIFEST="packaging/flatpak/$APP.json"
export GNUPGHOME="${WIDGETRY_GNUPGHOME:-$HOME/.local/share/widgetry-release/gnupg}"
if [ "$SITE_ONLY" = 0 ]; then
    KEY=$(gpg --list-secret-keys --with-colons 2>/dev/null | awk -F: '/^fpr/{print $10; exit}')
    [ -n "$KEY" ] || { echo "no signing key in $GNUPGHOME" >&2; exit 1; }
    command -v flatpak-builder >/dev/null 2>&1 || { echo "flatpak-builder is required" >&2; exit 1; }
fi

BUILD=dist/flatpak-build
REPO=dist/flatpak-repo
PAGES=dist/pages
VERSION=$(python3 -c 'import widgetry; print(widgetry.__version__)')

mkdir -p dist
if [ "$SITE_ONLY" = 0 ]; then
    echo "==> Building Widgetry $VERSION"
    flatpak-builder --user --force-clean --repo="$REPO" "$BUILD" "$MANIFEST"
fi

if [ ! -d "$PAGES/.git" ]; then
    rm -rf "$PAGES"
    if git ls-remote --exit-code origin gh-pages >/dev/null 2>&1; then
        git clone --quiet --branch gh-pages --single-branch --depth 1 "$(git remote get-url origin)" "$PAGES"
    else
        mkdir -p "$PAGES" && git -C "$PAGES" init --quiet -b gh-pages
        git -C "$PAGES" remote add origin "$(git remote get-url origin)"
    fi
fi
git -C "$PAGES" fetch --quiet --depth 1 origin gh-pages 2>/dev/null \
    && git -C "$PAGES" reset --quiet --hard FETCH_HEAD || true
git -C "$PAGES" config user.name "$(git config user.name)"
git -C "$PAGES" config user.email "$(git config user.email)"
if [ "$SITE_ONLY" = 0 ]; then  # the Flatpak repository, through "fi" below
[ -d "$PAGES/repo" ] || ostree init --mode=archive-z2 --repo="$PAGES/repo"
# git keeps no empty folders, so a fresh clone lacks these; ostree needs them.
mkdir -p "$PAGES/repo/refs/heads" "$PAGES/repo/refs/remotes" "$PAGES/repo/refs/mirrors" \
    "$PAGES/repo/tmp" "$PAGES/repo/extensions"

echo "==> Adding $APP $VERSION to the repository"
flatpak build-commit-from --gpg-sign="$KEY" --gpg-homedir="$GNUPGHOME" --src-repo="$REPO" \
    --subject="Widgetry $VERSION" "$PAGES/repo" "app/$APP/x86_64/master"
flatpak build-update-repo --gpg-sign="$KEY" --gpg-homedir="$GNUPGHOME" \
    --generate-static-deltas --prune --prune-depth=3 \
    --title="Widgetry" --homepage=https://github.com/brent-holden/widgetry \
    --default-branch=master "$PAGES/repo"

KEYDATA=$(gpg --export "$KEY" | base64 -w0)
cat > "$PAGES/widgetry.flatpakrepo" <<REPO
[Flatpak Repo]
Title=Widgetry
Url=$URL/repo/
Homepage=https://github.com/brent-holden/widgetry
Comment=Widgets for your GNOME desktop
DefaultBranch=master
GPGKey=$KEYDATA
REPO
cat > "$PAGES/widgetry.flatpakref" <<REF
[Flatpak Ref]
Name=$APP
Branch=master
Title=Widgetry
Url=$URL/repo/
SuggestRemoteName=widgetry
Homepage=https://github.com/brent-holden/widgetry
RuntimeRepo=https://dl.flathub.org/repo/flathub.flatpakrepo
IsRuntime=false
GPGKey=$KEYDATA
REF
fi  # end of the Flatpak repository
cp site/index.html "$PAGES/index.html"
cp site/install.sh "$PAGES/install.sh"
touch "$PAGES/.nojekyll"

echo "==> Pushing gh-pages"
git -C "$PAGES" checkout --quiet --orphan gh-pages-new
git -C "$PAGES" add -A
if [ "$SITE_ONLY" = 1 ]; then
    git -C "$PAGES" commit --quiet -m "Widgetry $VERSION: landing page"
else
    git -C "$PAGES" commit --quiet -m "Widgetry $VERSION: landing page and Flatpak repository"
fi
git -C "$PAGES" branch --quiet -M gh-pages
git -C "$PAGES" push --quiet --force origin gh-pages
echo "Published $VERSION to $URL/"
