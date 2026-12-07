#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."
export NODE_ENV="${NODE_ENV:-production}"
artifacts="$PWD/dist/ios"
archive="$artifacts/Grocer.xcarchive"
mkdir -p "$artifacts"

{
  npm run bundle:bare
  npm run link:ios
  npx --no-install expo prebuild --platform ios --no-install
  (cd ios && pod install)

  workspaces=(ios/*.xcworkspace)
  if [[ ${#workspaces[@]} != 1 || ! -d "${workspaces[0]}" ]]; then
    echo 'Expected one iOS workspace after pod install.' >&2
    exit 1
  fi

  workspace="${workspaces[0]}"
  xcodebuild -workspace "$workspace" -scheme "$(basename "$workspace" .xcworkspace)" \
    -configuration Release -sdk iphoneos -destination 'generic/platform=iOS' \
    -archivePath "$archive" CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO CODE_SIGN_IDENTITY= \
    archive

  ditto -c -k --keepParent "$archive" "$artifacts/unsigned.zip"
} 2>&1 | tee "$artifacts/build.log"
