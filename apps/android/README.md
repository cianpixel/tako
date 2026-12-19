# Tako Hub for Android

Tako Hub for Android opens your self-hosted Hub in Android System WebView. It does not require Chrome, but the device must have an enabled and up-to-date Android System WebView provider and network access to the Hub. The Hub must have a valid HTTPS certificate.

Install the debug APK from `app/build/outputs/apk/debug/app-debug.apk`. Enter the HTTPS Hub address on first launch and sign in. At the root screen, press Android Back to change the Hub address or exit. Camera access is requested when scanning a pairing code.

Build with JDK 17, Android SDK 35, and Gradle 8.11.1:

QR scanning prefers Android's default compatible rear camera and requests 1× zoom when supported. The camera switch remains available. This uses the Hub scanner together with the APK's origin-checked `TakoCamera/1` bridge, so update the Hub as well as the APK. Browsers and older APKs fall back to camera labels and the browser's rear-camera preference.

```sh
pnpm build:android
```

The WebView file picker uses Android's document picker, supports both a single
content URI and multiple `ClipData` items, and delivers the selected files only
after the WebView resumes. Picker failures are shown by the APK rather than
silently dropping the selection.

Build the native picker regression tests with `gradle -p apps/android assembleDebugAndroidTest`.
Run them on an attached Android device or emulator with
`gradle -p apps/android connectedDebugAndroidTest`.

The generated APK is signed with the local Android debug key. It is for testing, not a release-signed distribution build; updates must use the same signing key.

For pull requests, CI builds a debug APK as the `tako-hub-android-debug` workflow artifact. Each runner has its own debug key, so these APKs are not a reliable upgrade path. Other builds produce a release APK signed with the repository's Android signing secrets. A release tag can reuse the verified main-branch APK for the same commit.

The app checks the latest stable GitHub release on startup and when returning to the foreground (at most once every six hours after a successful check). Settings → About offers a manual check and displays the installed version. When a newer release includes `Tako-<version>-android.apk` and its SHA-256 digest, the app downloads it with progress and verifies its size, digest, package and version. Android then asks the user to approve installation; the device may first require permission to install apps from Tako Hub. Android requires the new APK to have the same signing certificate as the installed one. A debug installation must be removed before installing the signed release.
