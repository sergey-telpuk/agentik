#!/bin/bash
set -euo pipefail
# Usage: package.sh <daemon binary> <arm64|amd64> <version> <output directory>
source_dir="$(cd "$(dirname "$0")" && pwd)"
daemon_binary="$1"
arch="$2"
version="$3"
out="$4"
case "$arch" in arm64) target=arm64 ;; amd64) target=x86_64 ;; *) exit 2 ;; esac
mkdir -p "$out"
out="$(cd "$out" && pwd)"
staging="$(mktemp -d)"
trap 'rm -rf "$staging"' EXIT
app="$staging/Agentik.app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
cp -R "$source_dir/../../third_party/notices" "$app/Contents/Resources/licenses"
xcrun swiftc -O -target "$target-apple-macosx13.0" -module-cache-path "$staging/swift-cache" "$source_dir/Agentik.swift" -o "$app/Contents/MacOS/Agentik"
cp "$daemon_binary" "$app/Contents/MacOS/agentik-daemon"
chmod 755 "$app/Contents/MacOS/Agentik" "$app/Contents/MacOS/agentik-daemon"
cat > "$app/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>Agentik</string>
<key>CFBundleIdentifier</key><string>com.agentik.desktop</string>
<key>CFBundleName</key><string>Agentik</string>
<key>CFBundleDisplayName</key><string>Agentik</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleVersion</key><string>1</string>
<key>CFBundleShortVersionString</key><string>0.1.0</string>
<key>AgentikBuildVersion</key><string>$version</string>
<key>LSMinimumSystemVersion</key><string>13.0</string>
<key>NSHighResolutionCapable</key><true/>
</dict></plist>
PLIST
# Ad-hoc integrity signatures are not Developer ID signing or notarization.
codesign --force --sign - "$app/Contents/MacOS/agentik-daemon"
codesign --force --sign - "$app"
codesign --verify --deep --strict "$app"
ditto -c -k --sequesterRsrc --keepParent "$app" "$out/Agentik-macOS-$arch.zip"
echo "Built $out/Agentik-macOS-$arch.zip"
