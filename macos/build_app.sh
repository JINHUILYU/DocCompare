#!/bin/zsh
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
VERSION="${1:-1.0.0}"
DIST="$ROOT/dist"
APP="$DIST/DocCompare.app"

rm -rf "$DIST"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources/web"

# Build Universal Binary (Apple Silicon arm64 + Intel x86_64)
BIN_ARM="$DIST/DocCompare_arm64"
BIN_X86="$DIST/DocCompare_x86_64"

echo "Compiling arm64 slice..."
swiftc -swift-version 5 -O -target arm64-apple-macos13.0 \
  "$ROOT/macos/DocCompareApp.swift" \
  -framework AppKit -framework WebKit -framework UniformTypeIdentifiers \
  -o "$BIN_ARM"

if swiftc -swift-version 5 -O -target x86_64-apple-macos13.0 \
  "$ROOT/macos/DocCompareApp.swift" \
  -framework AppKit -framework WebKit -framework UniformTypeIdentifiers \
  -o "$BIN_X86" 2>/dev/null; then
  echo "Merging arm64 + x86_64 universal binary..."
  lipo -create -output "$APP/Contents/MacOS/DocCompare" "$BIN_ARM" "$BIN_X86"
  rm -f "$BIN_ARM" "$BIN_X86"
  ARCH_TAG="universal"
else
  echo "Using arm64 binary..."
  mv "$BIN_ARM" "$APP/Contents/MacOS/DocCompare"
  ARCH_TAG="arm64"
fi

# Generate AppIcon.icns if missing
if [[ ! -f "$ROOT/macos/AppIcon.icns" ]]; then
  ICONSET="$DIST/AppIcon.iconset"
  PNG1024="$DIST/icon_1024.png"
  mkdir -p "$ICONSET"
  swift "$ROOT/macos/make_icon.swift" "$PNG1024"
  for sz in 16 32 128 256 512; do
    sips -z $sz $sz "$PNG1024" --out "$ICONSET/icon_${sz}x${sz}.png" >/dev/null
    sz2=$((sz * 2))
    sips -z $sz2 $sz2 "$PNG1024" --out "$ICONSET/icon_${sz}x${sz}@2x.png" >/dev/null
  done
  iconutil -c icns "$ICONSET" -o "$ROOT/macos/AppIcon.icns"
  rm -rf "$ICONSET" "$PNG1024"
fi

cp "$ROOT/macos/Info.plist" "$APP/Contents/Info.plist"
cp "$ROOT/macos/AppIcon.icns" "$APP/Contents/Resources/AppIcon.icns"
cp "$ROOT/index.html" "$APP/Contents/Resources/web/index.html"
cp -R "$ROOT/css" "$APP/Contents/Resources/web/css"
cp -R "$ROOT/js" "$APP/Contents/Resources/web/js"

codesign --force --deep --sign - "$APP"

# 1. Package macOS .app.zip (preserving resource forks & code signature)
APP_ZIP="$DIST/DocCompare-${VERSION}-macOS-${ARCH_TAG}.app.zip"
ditto -c -k --sequesterRsrc --keepParent "$APP" "$APP_ZIP"

# 2. Package macOS .dmg installer with Applications symlink
DMG_STAGE="$DIST/dmg_stage"
DMG_OUT="$DIST/DocCompare-${VERSION}-macOS-${ARCH_TAG}.dmg"
mkdir -p "$DMG_STAGE"
cp -R "$APP" "$DMG_STAGE/DocCompare.app"
ln -s /Applications "$DMG_STAGE/Applications"
hdiutil create -volname "DocCompare" -srcfolder "$DMG_STAGE" -ov -format UDZO "$DMG_OUT" >/dev/null
rm -rf "$DMG_STAGE"

# 3. Package cross-platform Standalone Offline Web zip (Windows / Linux / macOS)
WEB_STAGE="$DIST/DocCompare-Web-${VERSION}"
WEB_ZIP="$DIST/DocCompare-${VERSION}-Web-Standalone.zip"
mkdir -p "$WEB_STAGE"
cp "$ROOT/index.html" "$ROOT/README.md" "$ROOT/LICENSE" "$WEB_STAGE/"
cp -R "$ROOT/css" "$WEB_STAGE/css"
cp -R "$ROOT/js" "$WEB_STAGE/js"
cp -R "$ROOT/examples" "$WEB_STAGE/examples"
(cd "$DIST" && ditto -c -k --keepParent "DocCompare-Web-${VERSION}" "$WEB_ZIP")
rm -rf "$WEB_STAGE"

# 4. Generate SHA256SUMS.txt
(cd "$DIST" && shasum -a 256 *.dmg *.zip > SHA256SUMS.txt)

echo "=== Release packages ready in $DIST ==="
ls -lh "$DIST"
