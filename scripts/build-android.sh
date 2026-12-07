#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."
export NODE_ENV="${NODE_ENV:-production}"

if [[ -z "${ANDROID_HOME:-}" ]]; then
  for sdk in "${ANDROID_SDK_ROOT:-}" "$HOME/Library/Android/sdk" "$HOME/Android/Sdk"; do
    if [[ -d "$sdk/platforms" ]]; then
      export ANDROID_HOME="$sdk"
      break
    fi
  done
fi

if [[ -z "${JAVA_HOME:-}" && -d "/Applications/Android Studio.app/Contents/jbr/Contents/Home" ]]; then
  export JAVA_HOME="/Applications/Android Studio.app/Contents/jbr/Contents/Home"
fi

mkdir -p dist/android
(
  npm run bundle:bare
  npm run link:android
  npx --no-install expo prebuild --platform android --no-install
  cd android
  ./gradlew --init-script ../scripts/unsigned-android.gradle \
    :app:assembleRelease :app:bundleRelease -PreactNativeArchitectures=arm64-v8a \
    --no-daemon --max-workers=2
) 2>&1 | tee dist/android/build.log

cp android/app/build/outputs/apk/release/app-release-unsigned.apk dist/android/Grocer.apk
cp android/app/build/outputs/bundle/release/app-release.aab dist/android/Grocer.aab
