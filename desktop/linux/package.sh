#!/usr/bin/env bash
set -euo pipefail
# Build Debian/Ubuntu desktop packages using binaries produced by CI.
source_dir="$(cd "$(dirname "$0")" && pwd)"
daemon_binary="$1"
arch="$2"
version="$3"
out="$4"
case "$arch" in amd64|arm64) ;; *) echo 'Unsupported architecture' >&2; exit 2 ;; esac
mkdir -p "$out"
out="$(cd "$out" && pwd)"
staging="$(mktemp -d)"
trap 'rm -rf "$staging"' EXIT
root="$staging/root"
mkdir -p "$root/usr/lib/agentik" "$root/usr/bin" "$root/usr/share/applications" "$root/DEBIAN"
mkdir -p "$root/usr/share/doc/agentik"
cp -R "$source_dir/../../third_party/notices" "$root/usr/share/doc/agentik/licenses"
install -m 755 "$daemon_binary" "$root/usr/lib/agentik/agentik-daemon"
install -m 755 "$source_dir/agentik.py" "$root/usr/lib/agentik/agentik.py"
cat > "$root/usr/bin/agentik" <<'LAUNCHER'
#!/bin/sh
exec /usr/bin/python3 /usr/lib/agentik/agentik.py "$@"
LAUNCHER
chmod 755 "$root/usr/bin/agentik"
ln -s ../lib/agentik/agentik-daemon "$root/usr/bin/agentik-cli"
cat > "$root/usr/share/applications/com.agentik.desktop.desktop" <<'DESKTOP'
[Desktop Entry]
Type=Application
Name=Agentik
Comment=Connect your phone to locally installed AI agents
Exec=agentik
Icon=utilities-terminal
Terminal=false
Categories=Development;Utility;
StartupNotify=true
DESKTOP
cat > "$root/DEBIAN/control" <<CONTROL
Package: agentik
Version: 0.1.0+${version//-/.}
Section: devel
Priority: optional
Architecture: $arch
Maintainer: Agentik maintainers <noreply@github.com>
Depends: libsecret-tools, gnome-keyring | kwallet6 | kwalletmanager, python3, python3-gi, gir1.2-gtk-3.0, python3-qrcode, python3-pil
Description: Agentik desktop host
 Native GTK window with pairing, device management and local agent access.
CONTROL
desktop-file-validate "$root/usr/share/applications/com.agentik.desktop.desktop"
dpkg-deb --root-owner-group --build "$root" "$out/Agentik-linux-$arch.deb"
echo "Built $out/Agentik-linux-$arch.deb"
