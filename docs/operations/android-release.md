# Android release builds

The customer and courier apps are distributed as separate Google Play App Bundles. Release builds use R8 code/resource shrinking, Flutter AOT, icon tree shaking, and Dart obfuscation. App Bundles contain the supported Android ABIs so Play can deliver only the matching native libraries to each device.

## Signing inputs

Configure each app with its own upload keystore and set these values in the local build environment. Do not commit keystores or passwords, and do not paste passwords into chat.

For this workspace, the customer and courier upload keystores are stored separately under `var/android-signing/`. The ignored local file `var/android-signing.ps1` holds their passwords encrypted with Windows DPAPI for the current Windows user; the build script decrypts them into process-only environment variables. The keys and encrypted credentials do not enter Git. Back up both keystores and retain the matching passwords securely before uploading to Play: later updates to each app must use the same upload key.

```powershell
$env:CUSTOMER_ANDROID_KEYSTORE_PATH = Join-Path $PSScriptRoot 'android-signing\customer-upload.jks'
$env:CUSTOMER_ANDROID_STORE_PASSWORD = '<local secret>'
$env:CUSTOMER_ANDROID_KEY_ALIAS = '<customer upload alias>'
$env:CUSTOMER_ANDROID_KEY_PASSWORD = '<local secret>'
$env:COURIER_ANDROID_KEYSTORE_PATH = Join-Path $PSScriptRoot 'android-signing\courier-upload.jks'
$env:COURIER_ANDROID_STORE_PASSWORD = '<local secret>'
$env:COURIER_ANDROID_KEY_ALIAS = '<courier upload alias>'
$env:COURIER_ANDROID_KEY_PASSWORD = '<local secret>'
```

| App | Keystore path | Store password | Alias | Key password |
| --- | --- | --- | --- | --- |
| Customer | `CUSTOMER_ANDROID_KEYSTORE_PATH` | `CUSTOMER_ANDROID_STORE_PASSWORD` | `CUSTOMER_ANDROID_KEY_ALIAS` | `CUSTOMER_ANDROID_KEY_PASSWORD` |
| Courier | `COURIER_ANDROID_KEYSTORE_PATH` | `COURIER_ANDROID_STORE_PASSWORD` | `COURIER_ANDROID_KEY_ALIAS` | `COURIER_ANDROID_KEY_PASSWORD` |

The Gradle release variants fail instead of falling back to the Android debug key. This keeps an accidentally debug-signed bundle out of Play releases.

## Build both bundles

Choose a build number greater than the latest version code already uploaded for each package. Then run from the repository root:

```powershell
./scripts/build-android-release.ps1 -BuildName 1.0.1 -BuildNumber 2
```

The script builds against the demo API, obfuscates Dart code, and writes the bundles and symbol files under `var/release/android/`. Keep the Dart symbol files and R8 mapping files with the release so production crash reports can be decoded. The `var/` directory is ignored by Git.

To build for an isolated preview, pass its API base URL explicitly. Do not use the production URL for smoke tests that create or modify records:

```powershell
./scripts/build-android-release.ps1 -BuildName 1.0.1 -BuildNumber 2 -ApiBaseUrl https://<preview-api-host>/api
```

## Build direct-install APKs

To create optimized arm64-only release APKs for modern Android phones, run:

```powershell
./scripts/build-android-apk.ps1 -BuildName 1.0.2 -BuildNumber 3
```

This creates `var/release/android/parchxa-customer.apk` and `var/release/android/parchxa-courier.apk` with R8 shrinking, icon tree shaking, Dart AOT, obfuscation, and stripped debug symbols. The default `--target-platform android-arm64 --split-per-abi` keeps each APK roughly half the size of a universal APK while retaining full arm64 performance. Pass `-TargetPlatform all` for a universal APK, and `-Overwrite` to replace existing output files.

APKs are signed with the upload keys for direct installation; if Play App Signing uses a different app-signing key, these APK installs will not update from the Play-distributed apps.

Debug APKs for preview testing do not need the upload keystores. Build each from its app directory with `flutter build apk --debug --dart-define=API_BASE_URL=https://<preview-api-host>/api`. The mobile clients configure Firebase with build-time `FIREBASE_API_KEY`, `FIREBASE_APP_ID`, `FIREBASE_MESSAGING_SENDER_ID`, and `FIREBASE_PROJECT_ID` values. Include them only when testing push; without them, push registration stays disabled. This code uses `FirebaseOptions` from Dart defines, so `google-services.json` and `GoogleService-Info.plist` are not required.

## Google Play publishing

The App Bundles still need to be uploaded in Play Console, where Play App Signing and the app signing keys are configured. Store listing, privacy/data-safety declarations, testing track, and rollout remain Play Console steps; this repository does not have Play Console publishing credentials configured.
