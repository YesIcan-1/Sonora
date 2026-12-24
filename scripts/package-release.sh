#!/bin/bash
# Reproducible release packaging for Sonora (macOS arm64).
#
# Why not just `pnpm tauri build`?
# On the current toolchain (Rust 1.96 / Xcode 27 / macOS 27), letting the Tauri CLI force
# MACOSX_DEPLOYMENT_TARGET=14.2 for the whole build makes rustc emit malformed release
# proc-macro dylibs ("mis-aligned LINKEDIT string pool"), so derive macros fail to load.
# Cargo's own default deployment target on this toolchain is already 14.2, and compiling
# with `cargo build --release --bins --features tauri/custom-protocol` directly works.
#
# Each build produces Release/Sonora-<version>-macOS-arm64.dmg.
# The .app bundle is assembled in a temporary directory, signed, verified, packed into the
# DMG and then removed.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
VERSION="$(node -p 'require("./src-tauri/tauri.conf.json").version')"
DMG_NAME="Sonora-${VERSION}-macOS-arm64.dmg"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

APP="$WORK/Sonora.app"
DMG_ROOT="$WORK/dmg"
mkdir -p "$DMG_ROOT"

echo "▸ Building frontend…"
pnpm --config.verify-deps-before-run=false build

echo "▸ Building release binary…"
(cd src-tauri && env -u MACOSX_DEPLOYMENT_TARGET -u RUSTFLAGS cargo build --release --bins --features tauri/custom-protocol)

echo "▸ Assembling Sonora.app…"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp src-tauri/target/release/sonora "$APP/Contents/MacOS/sonora"
chmod +x "$APP/Contents/MacOS/sonora"
cp src-tauri/icons/icon.icns "$APP/Contents/Resources/icon.icns"

cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key><string>zh_CN</string>
  <key>CFBundleDisplayName</key><string>声笺 Sonora</string>
  <key>CFBundleName</key><string>Sonora</string>
  <key>CFBundleExecutable</key><string>sonora</string>
  <key>CFBundleIconFile</key><string>icon.icns</string>
  <key>CFBundleIdentifier</key><string>com.sonora.desktop</string>
  <key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>${VERSION}</string>
  <key>CFBundleVersion</key><string>${VERSION}</string>
  <key>LSApplicationCategoryType</key><string>public.app-category.productivity</string>
  <key>LSMinimumSystemVersion</key><string>14.2</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSHumanReadableCopyright</key><string>© 2026 Sonora</string>
  <key>NSMicrophoneUsageDescription</key>
  <string>声笺需要使用麦克风来录制现场谈话、课程或你的声音，并混入腾讯会议录音中。</string>
  <key>NSAudioCaptureUsageDescription</key>
  <string>声笺需要采集系统或腾讯会议正在播放的声音，才能生成会议录音与纪要。音频只保存在这台 Mac 上。</string>
  <key>NSScreenCaptureUsageDescription</key>
  <string>声笺通过 macOS 的音频采集能力录制腾讯会议或系统声音；不会保存或上传屏幕画面。</string>
</dict>
</plist>
PLIST

echo "▸ Signing (ad-hoc)…"
codesign --force --deep --sign - --entitlements src-tauri/entitlements.plist "$APP"
codesign --verify --deep --strict "$APP"

echo "▸ Packaging DMG…"
cp -R "$APP" "$DMG_ROOT/Sonora.app"
ln -s /Applications "$DMG_ROOT/Applications"
hdiutil create -volname "Sonora" -srcfolder "$DMG_ROOT" -ov -format UDZO "$WORK/$DMG_NAME" >/dev/null

# Publish the current installer after signing and packaging succeed.
mkdir -p Release
mv "$WORK/$DMG_NAME" "Release/$DMG_NAME"

echo "▸ Done:"
ls -lh "Release/$DMG_NAME"
shasum -a 256 "Release/$DMG_NAME"
