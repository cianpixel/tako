# Tako Hub for Android

Tako Hub for Android opens your self-hosted Hub in Android System WebView. It does not require Chrome, but the device must have an enabled and up-to-date Android System WebView provider and network access to the Hub. The Hub must have a valid HTTPS certificate.

Install the debug APK from `app/build/outputs/apk/debug/app-debug.apk`. Enter the HTTPS Hub address on first launch and sign in. At the root screen, press Android Back to change the Hub address or exit. Camera access is requested when scanning a pairing code.

Build with JDK 17, Android SDK 35, and Gradle 8.11.1:

```sh
pnpm build:android
```

The generated APK is signed with the local Android debug key. It is for testing, not a release-signed distribution build; updates must use the same signing key.

CI builds a debug APK as the `tako-hub-android-debug` workflow artifact. Each runner has its own debug key, so these APKs are not a reliable upgrade path. For non-pull-request builds, CI also signs the release APK with the repository's Android signing secrets and publishes it with GitHub releases.

On startup the app checks the latest stable GitHub release. It offers a link to the release only if the version is newer and includes an asset named `Tako-<version>-android.apk`. Installation remains manual and Android requires the new APK to have the same signing certificate as the installed one. A debug installation must be removed before installing the signed release.
