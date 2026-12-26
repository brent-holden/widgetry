# Built by packaging/build-rpm.sh, which passes the version and source tree:
#   rpmbuild -bb --define "widgetry_version X.Y.Z" --define "widgetry_src DIR" widgetry.spec
%global app_id io.github.brent_holden.Widgetry
%global uuid widgetry@brent-holden.github.io

Name:           widgetry
Version:        %{widgetry_version}
Release:        1%{?dist}
Summary:        Friendly, configurable desktop widgets for GNOME
License:        MIT
URL:            https://github.com/brent-holden/widgetry
BuildArch:      noarch

BuildRequires:  desktop-file-utils
BuildRequires:  libappstream-glib

# The GJS CLI is the `widgetry` command.
Requires:       gjs
Requires:       libsoup3
# Retained Python editor (coexistence until the deletion gate).
Requires:       python3
Requires:       python3-gobject
Requires:       python3-cairo
Requires:       gtk4
# Python loads libadwaita through GObject introspection, so no automatic
# library dependency is generated; rpmlint's explicit-lib-dependency
# warning is expected (see widgetry.rpmlintrc).
Requires:       libadwaita
Requires:       gdk-pixbuf2
Requires:       pango
Requires:       tzdata
Requires:       (gnome-shell >= 46 with gnome-shell < 52)
# Optional data sources; widgets that need them say so when they are missing.
Recommends:     iputils
Recommends:     upower
Recommends:     flatpak
Recommends:     dnf5

%description
Widgetry puts clocks, system statistics, weather, a calendar, the song now
playing, and more directly on the GNOME desktop as frosted-glass cards.
Arrange them by dragging on a live preview of your desktop; no
configuration files are needed.

A GNOME Shell extension draws the widgets below your windows on Wayland.
It is installed for all users but is not enabled automatically: open
Widgetry after logging in again and choose Enable, or run
"gnome-extensions enable %{uuid}".

Everything except weather and an optional internet ping is read locally.

%prep

%build

%install
%{widgetry_src}/packaging/stage.sh %{buildroot}
desktop-file-validate %{buildroot}%{_datadir}/applications/%{app_id}.desktop
appstream-util validate-relax --nonet %{buildroot}%{_metainfodir}/%{app_id}.metainfo.xml

%files
%license %{_datadir}/licenses/widgetry/LICENSE
%doc %{_docdir}/widgetry/README.md
%{_bindir}/widgetry
%{_bindir}/widgetry-editor
%{_datadir}/widgetry/
%{_datadir}/gnome-shell/extensions/%{uuid}/
%{_datadir}/applications/%{app_id}.desktop
%{_metainfodir}/%{app_id}.metainfo.xml
%{_datadir}/icons/hicolor/scalable/apps/%{app_id}.svg

%changelog
* %{widgetry_date} Brent Holden <brent.holden@gmail.com> - %{widgetry_version}-1
- Widgetry %{widgetry_version}; see https://github.com/brent-holden/widgetry/releases
