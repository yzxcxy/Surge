#!/bin/bash
# Command Line Tools + npm ci, no Xcode project or development server needed.
set -euo pipefail
cd "$(dirname "$0")/.."
out="$PWD/dist/macos"
mkdir -p "$out"
temp=$(mktemp -d "$out/.surge-mac.XXXXXXXX")
trap 'rm -rf "$temp"' EXIT
name="Surge Notes"
app="$temp/$name.app"
resources="$app/Contents/Resources"
mkdir -p "$resources/Site" "$app/Contents/MacOS" "$temp/Surge.iconset"
cp macos/Info.plist "$app/Contents/Info.plist"
cp -R macos/*.lproj "$resources/"
cp web/{index.html,*.mjs,*.css,icon-192.png,icon-512.png,manifest.webmanifest} macos/Resources/* "$resources/Site/"
node scripts/generate-icons.mjs --mac "$temp/Surge.iconset"
iconutil -c icns "$temp/Surge.iconset" -o "$resources/Surge.icns"
version=$(node --input-type=module -e 'import {APP_VERSION} from "./web/updates.mjs"; process.stdout.write(APP_VERSION)')
plutil -replace CFBundleShortVersionString -string "$version" "$app/Contents/Info.plist"
sources=(macos/*.swift)
flags=(-swift-version 5 -warnings-as-errors)
arches=(arm64 x86_64)
if [[ "${1:-}" == --test ]]; then
  # Ad-hoc builds have distinct identities. Isolate the test WebKit keychain
  # item from both the installed app and previous test binaries.
  plutil -replace CFBundleIdentifier -string "org.surge.notes.mac.tests.$(uuidgen)" "$app/Contents/Info.plist"
  plutil -remove CFBundleURLTypes "$app/Contents/Info.plist"
  arches=("$(uname -m)")
  flags+=(-D MAC_TEST)
  sources+=(macos/Tests/*.swift)
  cp macos/Tests/*.js "$resources/"
else
  flags+=(-O)
fi
plutil -lint "$app/Contents/Info.plist" macos/Surge.entitlements
slices=()
for arch in "${arches[@]}"; do
  xcrun swiftc "${flags[@]}" -target "$arch-apple-macosx14.0" "${sources[@]}" -o "$temp/$arch"
  slices+=("$temp/$arch")
done
xcrun lipo -create "${slices[@]}" -output "$app/Contents/MacOS/SurgeNotes"
codesign --force --sign "${SURGE_MAC_SIGN_ID:--}" --options runtime --entitlements macos/Surge.entitlements "$app"
codesign --verify --strict --deep --verbose "$app"
if [[ "${1:-}" == --test ]]; then
  node macos/Tests/run.mjs "$app/Contents/MacOS/SurgeNotes" "$out/checks"
  exit 0
fi
ditto -c -k --sequesterRsrc --keepParent "$app" "$temp/$name.zip"
# Replace only a previous build with this exact app identifier.
if [[ -e "$out/$name.app" ]]; then
  test "$(plutil -extract CFBundleIdentifier raw "$out/$name.app/Contents/Info.plist")" = org.surge.notes.mac
  mv "$out/$name.app" "$temp/previous.app"
fi
mv "$app" "$out/"
mv "$temp/$name.zip" "$out/"
cd "$out"
shasum -a 256 "$name.zip" > SHA256SUMS
echo "$out/$name.app"
