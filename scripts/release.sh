#!/bin/sh
# Builds, signs, notarizes and publishes a release to GitHub.
#
#   APPLE_KEYCHAIN_PROFILE=hub-notary scripts/release.sh            # build + publish
#   APPLE_KEYCHAIN_PROFILE=hub-notary scripts/release.sh --no-build # publish what's in dist/
#
# Needs: Developer ID Application + Installer certificates in the keychain, a notarytool
# keychain profile, and `gh` signed in. Bump "version" in package.json first.
set -eu
cd "$(dirname "$0")/.."

: "${APPLE_KEYCHAIN_PROFILE:?Set APPLE_KEYCHAIN_PROFILE (see README)}"
VERSION=$(node -p "require('./package.json').version")
TAG="v$VERSION"
NAME="Hub for ClickUp"
REPO=$(node -p "const p=require('./electron-builder.config.js').publish; p.owner+'/'+p.repo")

if gh release view "$TAG" --repo "$REPO" >/dev/null 2>&1; then
  echo "Release $TAG already exists on $REPO. Bump the version in package.json first." >&2
  exit 1
fi

if [ "${1:-}" != "--no-build" ]; then
  rm -rf dist
  npx electron-builder --config electron-builder.config.js --mac --win --publish never
fi

APP="dist/mac-universal/$NAME.app"
PKG="dist/$NAME-$VERSION-universal.pkg"
DMG="dist/$NAME-$VERSION-universal.dmg"
ZIP="dist/$NAME-$VERSION-universal-mac.zip"
EXE="dist/$NAME Setup $VERSION.exe"

# electron-builder notarizes the app and the pkg; make sure the DMG is signed, notarized and stapled too.
if ! xcrun stapler validate "$DMG" >/dev/null 2>&1; then
  IDENTITY=$(security find-identity -v -p codesigning | sed -n 's/.*"\(Developer ID Application: [^"]*\)".*/\1/p' | head -1)
  codesign --force --sign "$IDENTITY" --timestamp "$DMG"
  xcrun notarytool submit "$DMG" --keychain-profile "$APPLE_KEYCHAIN_PROFILE" --wait
  xcrun stapler staple "$DMG"
  # Stapling changed the DMG, so refresh its checksum in the update manifest.
  node - "$DMG" <<'EOF'
const fs = require('fs'); const crypto = require('crypto');
const file = process.argv[2];
const buf = fs.readFileSync(file);
const sha = crypto.createHash('sha512').update(buf).digest('base64');
const base = require('path').basename(file).replace(/ /g, '-');
const yml = fs.readFileSync('dist/latest-mac.yml', 'utf8').replace(
  new RegExp(`(url: ${base.replace(/\./g, '\\.')}\\n    sha512: )\\S+(\\n    size: )\\d+`),
  (_, a, b) => `${a}${sha}${b}${buf.length}`);
fs.writeFileSync('dist/latest-mac.yml', yml);
EOF
fi

echo "Gatekeeper checks:"
spctl -a -vv "$APP" 2>&1 | head -2
spctl -a -vv -t install "$PKG" 2>&1 | head -2
spctl -a -vv -t open --context context:primary-signature "$DMG" 2>&1 | head -2

# GitHub turns spaces in asset names into dots; the update manifest expects hyphens.
STAGE=$(mktemp -d)
for f in "$PKG" "$DMG" "$ZIP" "$ZIP.blockmap" "$EXE" "$EXE.blockmap"; do cp "$f" "$STAGE/$(basename "$f" | tr ' ' '-')"; done
cp dist/latest-mac.yml dist/latest.yml "$STAGE/"
# Version-free copies, so https://github.com/<repo>/releases/latest/download/Hub-for-ClickUp-mac.pkg
# (and the download site) always point at the newest build.
cp "$PKG" "$STAGE/Hub-for-ClickUp-mac.pkg"
cp "$DMG" "$STAGE/Hub-for-ClickUp-mac.dmg"
cp "$EXE" "$STAGE/Hub-for-ClickUp-win.exe"

gh release create "$TAG" --repo "$REPO" --title "$NAME $VERSION" --notes-file - "$STAGE"/* <<EOF
## Install

**Mac (Apple Silicon and Intel):** download **$(basename "$PKG" | tr ' ' '-')** and double-click it to run the installer.
Prefer drag-and-drop? Use the \`.dmg\` instead.

**Windows 10/11 (x64 and ARM):** download **Hub-for-ClickUp-win.exe** and run it. It isn't code-signed yet, so SmartScreen may warn: click *More info* → *Run anyway*.

After that the app updates itself.

The Mac version is signed with Developer ID and notarized by Apple.
EOF
rm -rf "$STAGE"
echo "Published https://github.com/$REPO/releases/tag/$TAG"
