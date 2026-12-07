# Grocer mobile

> **Prototype disclaimer:** Grocer is highly vibe coded.

Tap **+**, paste the app’s `pear://` drive link, and tap **Add app**. The library shows the app icon, name, current version and Hyperdrive length. Grocer reads `productName` or `name` from the drive’s `package.json` and uses the Pear link when neither is available. Keep a seeder online for new downloads.

Tap **Install** beside an app for its current signed build. Open the app and expand **Versions** to choose an earlier build. Grocer reads version metadata in the background and remembers it on this device. A Pear drive containing only a package manifest can also appear in the library. Install becomes available when the catalog contains a signed build for your platform.

**Android.** Grocer downloads the APK over Pear, checks its size and SHA-256 digest, and hands it to Android’s package installer. The first install may open Android’s per-app installation settings. Allow Grocer, return, and tap **Install** again. Android checks the signature and asks for confirmation.

**iOS.** **Save IPA** downloads the file over Pear and verifies its size and SHA-256. An Ad Hoc IPA must include the iPhone in its provisioning profile. **Install** uses the app’s HTTPS install gateway when configured.

### Installation over the local network

Grocer desktop uses `https://realpainpoints.com/grocer` as the default install manifest gateway for new iOS catalogs. Leave the override empty on the phone to follow the published catalog. The publisher registers each release once. When you tap **Install**, Grocer checks that registration, downloads the signed IPA over Pear, and verifies its size and SHA-256. iOS reads the small manifest from the gateway and retrieves the verified IPA from Grocer on the iPhone’s private LAN address. The gateway receives the catalog key, release digest, LAN address, port and a temporary session token. Stay on Wi-Fi or Ethernet and keep Grocer open during the installation.

If both the published catalog and the phone’s override omit a gateway, Grocer serves both the manifest and the IPA on the iPhone’s Wi-Fi or Ethernet address. To switch an existing catalog to the hosted manifest, publish its gateway in Grocer desktop, then tap **Refresh builds** on the phone.

On first use, Safari downloads the **Grocer Local Installation** profile over HTTP from the iPhone’s current LAN address. Install it and enable full trust in **Settings → General → About → Certificate Trust Settings**. If the phone used the previous loopback certificate, install and trust the replacement profile once. The signing key stays on this iPhone. Grocer issues a certificate for the active IP each time, so changing Wi-Fi networks does not require reinstalling the profile.

If your organization runs an HTTPS install gateway, enter its address in the catalog or open the app in Grocer and tap **Settings** to set an override.

Maintainers build signed releases with [Grocer CI](https://github.com/geordangesink/grocer-ci-build).

## Run locally

Install Node.js, the Expo SDK 55 native development tools, and Xcode or the Android SDK.

```sh
npm ci
npm run ios
# or
npm run android
```

These commands bundle the P2P worklet, link native addons, and run a native build. For a development build that is already installed, `npm start` starts Metro. After changing code under `workers/` or `lib/`, run `npm run bundle:bare` before rebuilding. `npm test` exercises drive discovery, replication, release validation, and streamed package verification using local peers.

## Release builds

Run these commands from `mobile/`.

| Command | Result |
| --- | --- |
| `npm run build:ios` | Unsigned device archive at `dist/ios/Grocer.xcarchive` and `dist/ios/unsigned.zip`. Requires macOS, Xcode and CocoaPods. |
| `npm run build:android` | Unsigned ARM64 `dist/android/Grocer.apk` and `dist/android/Grocer.aab`. Requires the Android SDK and a compatible JDK. |
| `npm run production:ios` / `npm run production:android` | Build and launch Grocer locally in Release mode. Append `-- --device` for Expo's device picker. |
| `npm run prebuild` | Generate or refresh Expo's native projects. |
| `npm run update` | Bundle the Bare worker and both React Native apps, then assemble a Pear deployment directory at `dist/ota/`. |
| `npm run bundle:react-native` / `npm run build` | Run the bundling and Pear packaging steps individually. Intermediate bundles are under `out/`. |

Both archive commands write `build.log` beside their outputs and use the version in `package.json`. Set `BUILD_NUMBER` to choose the iOS build number and Android version code, for example `BUILD_NUMBER=12 npm run build:ios`. It defaults to `1`. Sign the native artifacts before distributing them to devices.

Grocer currently launches its embedded JavaScript. The `update` command prepares a bundle for staging. The Pear links saved in Grocer remain the catalogs for the projects you follow.

`npm test` runs the core tests, JavaScript type checks and lint. Run them individually with `npm run test:core`, `npm run typecheck` or `npm run lint`. Use `npm run format` to format the source.
