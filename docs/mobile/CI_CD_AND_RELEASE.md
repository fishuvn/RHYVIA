# CI/CD and Release Strategy

**Scope:** Independent CI/CD pipelines, signing, secret management, distribution, and rollback procedures for `rhyvia-android/` and `rhyvia-apple/`, coordinated with `/srv/antigravity/maimap` backend compatibility windows.  
**Related Diagrams:** [08-cicd-release.md](./architecture/diagrams/08-cicd-release.md)  
**Verified Baseline:** `/srv/antigravity/maimap` currently has no `.github/workflows/` directory `[VERIFIED]`. Both mobile repositories must establish CI from Milestone `M1` before feature code merges.

---

## 1. Guiding Principles

1. **Full Release Independence:** `rhyvia-android` and `rhyvia-apple` live in independent repositories with independent version numbers, release trains, signing identities, and CI runners. A failing iOS archive never blocks an Android hotfix, and vice versa.
2. **Backend Compatibility Window:** Shared Supabase schema, RPCs, Edge Functions, and `/api/v1/*` endpoints follow **expand-and-contract** migrations. Breaking changes are prohibited while any active mobile version above `min_*_version` (in `app_config` / `GET /api/v1/meta`) depends on the prior shape.
3. **Zero Secrets in Git:** No signing keystores, `.p12`/`.mobileprovision` files, API service-account JSONs, or `service_role` keys may ever be committed. All CI signing materials live in encrypted GitHub Actions environment secrets (or Xcode Cloud managed signing) and are written to ephemeral runner temp files with `chmod 600` and wiped in an `always()` cleanup step.
4. **Honest Host Execution:** The current Linux workspace can run Android Gradle builds (once Android SDK/NDK is installed) and web/SQL checks, but **cannot compile or test `rhyvia-apple/`**. Apple CI runs exclusively on GitHub Actions `macos-15` runners (or Apple Xcode Cloud) and local macOS developer machines.

---

## 2. Backend & Shared Contract CI (`maimap` Repository)

Before mobile clients ship against production, `/srv/antigravity/maimap` should add a lightweight PR workflow (`.github/workflows/ci.yml`) on `ubuntu-latest`:

| Stage | Command / Check | Gate |
| :--- | :--- | :--- |
| Web lint & types | `npm ci && npm run lint && npm run typecheck` | Required on PR |
| Unit & SQL security tests | `npm test` (includes `tests/supabase/migrations.test.ts` RLS & `search_path` checks) | Required on PR |
| OpenAPI validation | `npx @redocly/cli lint docs/api/openapi.yaml` (once `SHARED-008` lands) | Required on PR |
| Breaking-change check | `oasdiff breaking main..HEAD docs/api/openapi.yaml` | Blocks breaking contract changes without major version bump |
| Secret scan | `gitleaks detect --no-git` | Required on PR |

---

## 3. Android CI/CD Pipeline (`rhyvia-android/`)

**Primary Runner:** GitHub Actions `ubuntu-latest` (Linux x86_64, JDK 17/21, Gradle cache).  
**Emulator Runner (Nightly / Release):** Linux runner with KVM enabled (or Firebase Test Lab / Managed Virtual Devices) for Android 15/16 16 KB page-size emulator and API 26 instrumented tests.

### 3.1 Pull Request Validation (`android-pr.yml`)

Triggered on `pull_request` to `main`:

1. **Formatting & Linting:**
   - `./gradlew ktlintCheck` (or Spotless) — enforces Kotlin formatting.
   - `./gradlew detekt` — static complexity, coroutine hygiene, Compose rules.
   - `./gradlew lintDebug` — Android Lint (`warningsAsErrors` on security/a11y/SDK rules; checks deprecated APIs, missing `contentDescription`, `minSdk 26` NewApi calls).
2. **Unit & Architecture Tests:**
   - `./gradlew testDebugUnitTest` — domain use cases, ViewModel UDF state machines, Room DAOs (Robolectric/in-memory SQLite), Ktor/PostgREST deserialization fixtures, Markdown sanitizer, YouTube URL builder.
3. **Security & Dependency Checks:**
   - `gitleaks` secret scan on diff.
   - Dependency verification (`gradle/verification-metadata.xml` checksums or OWASP Dependency-Check / Dependabot).
   - Static check verifying zero `service_role` strings, zero cleartext HTTP exceptions in release `network_security_config.xml`, and zero `androidx.security:security-crypto` usage.
4. **Debug Build & ABI Verification:**
   - `./gradlew assembleDebug` (universal debug APK).
   - **Native `.so` & 16 KB ELF Page-Alignment Gate:** Inspect `apk`/`aab` `lib/<abi>/*.so` using `zipinfo` + `readelf -l` (`check_elf_alignment.sh`):
     - Confirm only expected native libraries exist (`libmaplibre.so`, plus any verified AndroidX graphics/startup `.so`).
     - Confirm all 4 target ABIs (`armeabi-v7a`, `arm64-v8a`, `x86`, `x86_64`) are present in debug/QA artifacts, or `arm64-v8a` + `armeabi-v7a` in release AAB.
     - Confirm `LOAD` segment alignment is `2**14` (16384 bytes) on all 64-bit (`arm64-v8a`, `x86_64`) `.so` binaries (mandatory for Google Play Android 15/16 compliance).
5. **Compose Screenshot / UI Checks (Fast):**
   - Roborazzi / Paparazzi JVM screenshot diffs (Daylight + Night, Compact + Expanded tablet widths, 200% font scale) if configured in `M2+`.

### 3.2 Nightly & Pre-Release Verification (`android-nightly.yml`)

- Instrumented tests on Android 16 (API 36) **16 KB page-size** `x86_64` AVD and API 26/28 `x86` AVD (`./gradlew connectedDebugAndroidTest`).
- R8 release shrinker dry-run (`./gradlew bundleRelease` unsigned) verifying ProGuard/R8 keep rules for `kotlinx.serialization`, Ktor, Supabase, Room, Tink, and MapLibre JNI symbols.
- APK/AAB size budget check (alert if download size regresses > 15% over baseline).

### 3.3 Release Pipeline (`android-release.yml`)

Triggered manually via `workflow_dispatch` or signed git tag `android-vX.Y.Z`:

1. **Version & Tag Check:** Enforce monotonic `versionCode` (e.g., `MAJOR*100000 + MINOR*1000 + PATCH*10 + BUILD`) and semantic `versionName`.
2. **Ephemeral Signing Setup:**
   - Decode `ANDROID_UPLOAD_KEYSTORE_BASE64` from GitHub Environment `production` (protected by required reviewer approval) into `$RUNNER_TEMP/upload.jks` (`chmod 600`).
   - Pass `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD` strictly via env vars (never printed in logs).
3. **Build Artifacts:**
   - `./gradlew bundleRelease` -> signed **Android App Bundle (`.aab`)** containing `arm64-v8a` + `armeabi-v7a` (Google Play delivers per-ABI APKs automatically).
   - `./gradlew assembleRelease` with `splits.abi` enabled -> signed **per-ABI APKs** (`rhyvia-arm64-v8a.apk`, `rhyvia-armeabi-v7a.apk`) for direct sideload verification on physical 32-bit/64-bit QA devices.
   - Generate R8 `mapping.txt` and native debug symbols zip (`native-debug-symbols.zip`) for Play Console crash deobfuscation.
4. **Release Gates (Before Upload):**
   - Re-run `check_elf_alignment.sh` on the signed release AAB (`arm64-v8a` 16 KB alignment MUST pass).
   - Verify `apksigner verify --verbose` on split APKs.
   - Verify `targetSdk == 36` and `minSdk == 26` in merged `AndroidManifest.xml` via `aapt2 dump badging`.
   - Verify release build points to production `SUPABASE_URL` and `RHYVIA_WEB_ORIGIN` (never `localhost` or staging).
5. **Distribution Tracks (Google Play Publishing API via `r0adkll/upload-google-play` or Fastlane Supply):**
   - **Internal Testing track:** Automatic on `android-vX.Y.Z-rc.N` tags (QA & physical 32-bit/64-bit hardware sign-off).
   - **Closed Beta track:** Promoted after internal checklist passes.
   - **Production Staged Rollout:** Starts at **10%** -> 24h soak monitoring crash-free rate (>= 99.5%) and ANR rate (< 0.47% Play bad-behavior threshold) -> **25%** -> **50%** -> **100%**.
6. **Cleanup (`if: always()`):** `shred -u` / `rm -f` keystore and Google Play service account JSON from `$RUNNER_TEMP`.

### 3.4 Android Signing & Secret Management

| Secret Name | Storage | Usage |
| :--- | :--- | :--- |
| `ANDROID_UPLOAD_KEYSTORE_BASE64` | GitHub Env Secret (`production`) | Google Play App Signing upload key (Google holds the app signing key so upload key rotation is recoverable). |
| `ANDROID_KEYSTORE_PASSWORD` / `ANDROID_KEY_ALIAS` / `ANDROID_KEY_PASSWORD` | GitHub Env Secret (`production`) | Gradle `signingConfigs.release` via env vars. |
| `PLAY_SERVICE_ACCOUNT_JSON` | GitHub Env Secret (`production`) | Least-privilege Play Console API user scoped to release upload only. |
| `SUPABASE_URL` / `SUPABASE_ANON_KEY` | BuildConfig per flavor (`staging`/`prod`) | Public client config (anon key is public by Supabase design; RLS protects data). Never store `service_role`. |

### 3.5 Android Rollback / Rollout-Stop Procedure

Google Play does **not** allow serving a lower `versionCode` to users who already upgraded. Recovery procedure:
1. **Immediate Halt:** Pause staged rollout in Play Console (`status: halted`) to stop further exposure.
2. **Server-Side Mitigation (Minutes):** Toggle offending feature off via `app_config.feature_flags` (served by `GET /api/v1/meta`) if feature-flagged.
3. **Emergency Forward Fix (Hours):** Cut hotfix branch from the prior stable tag, bump `versionCode` + patch `versionName`, run full PR + ELF + signing gates, and ship to 100% replacing the halted release.
4. **Forced Upgrade (Critical Security/Data Bug Only):** Raise `min_android_version` in `app_config` only *after* the patched build has propagated to 100% on Google Play.

---

## 4. Apple CI/CD Pipeline (`rhyvia-apple/` — GitHub Actions Hosted macOS)

**Authoritative CI Environment:** **GitHub Actions hosted macOS runners (`macos-15`, Apple Silicon arm64)** — confirmed product decision (see [FINAL_PRODUCT_DECISIONS.md](./FINAL_PRODUCT_DECISIONS.md)).  
**Explicit Xcode & Swift Pinning:** Every workflow explicitly pins the Xcode version at job start (`sudo xcode-select -s /Applications/Xcode_16.4.app/Contents/Developer`, verified via `xcodebuild -version` and `swift --version`) and enforces **Swift 6 strict concurrency** (`SWIFT_STRICT_CONCURRENCY=complete`, `-warnings-as-errors` on concurrency diagnostics in local packages). Never rely on mutable `latest` Xcode defaults.

### 4.1 Pull Request Validation (`apple-pr.yml`)

Triggered on `pull_request` to `main` (runs on `macos-15`):

1. **Toolchain Pin & SPM Lock Verification:**
   - Pin explicit Xcode path via `xcode-select` and record `xcodebuild -version` + `swift --version` in job summary.
   - Enforce committed `Package.resolved` (`-onlyUsePackageVersionsFromResolvedFile`) so transitive SPM versions cannot drift silently.
2. **Formatting, Linting & Swift 6 Strict Concurrency:**
   - `swift-format lint` and `swiftlint --strict`.
   - Build all local Swift packages (`RhyviaCore`, `RhyviaDesignSystem`, `RhyviaNetworking`, `RhyviaAuth`, `RhyviaPersistence`, `RhyviaFeatures`) with `SWIFT_STRICT_CONCURRENCY = complete` and zero data-race warnings.
3. **Static Analysis & Security / Privacy Checks:**
   - `gitleaks` secret scan (blocks any committed `.p12`, `.p8`, `.mobileprovision`, or `service_role` string).
   - Verify `Info.plist` contains required usage descriptions (`NSLocationWhenInUseUsageDescription`, `NSCameraUsageDescription`, `NSPhotoLibraryUsageDescription`) and **never** requests `NSLocationAlwaysAndWhenInUseUsageDescription` or `NSUserTrackingUsageDescription`.
   - Verify `PrivacyInfo.xcprivacy` (Privacy Manifest) is present and valid (Required Reason APIs declared).
   - Verify zero `ATS` arbitrary-loads exceptions (`NSAllowsArbitraryLoads` absent or `false`).
   - Verify Associated Domains entitlement uses `applinks:rhyvia.app` (prod) / `applinks:staging.rhyvia.app` (staging).
4. **Build & Simulator Test Matrix:**
   - Run Swift Testing + XCTest across a 2-device matrix in parallel or sequential simulator jobs:
     - **iPhone Simulator** (`platform=iOS Simulator,name=iPhone 16,OS=18.x`): unit tests, DTO fixture contract tests, SwiftData `@ModelActor` tests, Markdown sanitizer tests, deep-link/APNs payload tests, UI smoke tests.
     - **iPad Simulator** (`platform=iOS Simulator,name=iPad Pro 13-inch (M4),OS=18.x`): adaptive `NavigationSplitView` tests, master-detail transitions, rotation/Split View smoke tests.
   - Upload `.xcresult` test bundles as GitHub Actions artifacts (retention: **14 days**).

### 4.2 Nightly Verification (`apple-nightly.yml`)

- Full XCUITest suite (Auth mock, Map bounds + manual search fallback, Song search, Venue detail + photo picker, Forum, Notifications inbox + deep links, iPad split-view navigation).
- Minimum OS API compatibility build check targeting `IPHONEOS_DEPLOYMENT_TARGET=17.0` (and iOS 17 simulator runtime when installed on runner) to catch unguarded iOS 18 APIs.
- Unsigned Release archive dry-run (`xcodebuild archive CODE_SIGNING_ALLOWED=NO`) to verify Release `-O` optimization, MapLibre SPM linkage, and zero linker regressions.

### 4.3 TestFlight & App Store Release Pipeline (`apple-release.yml`)

Triggered via `workflow_dispatch` (selecting `staging-testflight` or `production-appstore`) or signed git tag `apple-vX.Y.Z`, protected by **GitHub Environment Protection Rules** (`staging` / `production` requiring manual owner approval and branch restriction to `main` / release tags):

1. **Version & Build Check:** Enforce `MARKETING_VERSION` = `X.Y.Z` and monotonic `CURRENT_PROJECT_VERSION` (`CFBundleVersion`).
2. **Ephemeral Code Signing & Provisioning Setup:**
   - Create isolated temporary keychain in `$RUNNER_TEMP/rhyvia-signing.keychain-db` with random password (`security create-keychain`, `security set-keychain-settings -lut 21600`, `security unlock-keychain`).
   - Decode `APPLE_DISTRIBUTION_CERT_P12_BASE64` -> import into temp keychain with `-T /usr/bin/codesign` and `set-key-partition-list`.
   - Decode `APPLE_PROVISIONING_PROFILE_BASE64` -> install into `~/Library/MobileDevice/Provisioning Profiles/<UUID>.mobileprovision`.
   - Decode `ASC_PRIVATE_KEY_P8_BASE64` into `$RUNNER_TEMP/AuthKey.p8` (`chmod 600`).
3. **Signed Archive & IPA Export:**
   - `xcodebuild archive -scheme Rhyvia -configuration Release -destination "generic/platform=iOS" -archivePath build/Rhyvia.xcarchive`
   - `xcodebuild -exportArchive -archivePath build/Rhyvia.xcarchive -exportOptionsPlist ci/ExportOptions.plist -exportPath build/export` (`method = app-store-connect`, `uploadSymbols = true`).
4. **Pre-Upload Validation & Provenance:**
   - Validate `.ipa` against App Store Connect (`xcrun altool --validate-app --apiKey ... --apiIssuer ...` or `asc`), verifying `MinimumOSVersion == 17.0`, `PrivacyInfo.xcprivacy`, `aps-environment`, and production `https://rhyvia.app` / `SUPABASE_URL`.
   - Compute SHA-256 digest of `.ipa` and dSYM bundle, generate **GitHub Artifact Attestation (`actions/attest-build-provenance`)**, and retain dSYMs + release manifest as protected workflow artifacts (**90-day retention**).
5. **Distribution Tracks:**
   - **TestFlight Internal (`apple-vX.Y.Z-rc.N`):** Uploaded via App Store Connect API `.p8` key for immediate physical iPhone/iPad QA (including live APNs verification).
   - **TestFlight External:** Submitted for Beta App Review for broader community testing.
   - **App Store Production (`apple-vX.Y.Z`):** Manual promotion in App Store Connect using **7-day Phased Release** (1% -> 2% -> 5% -> 10% -> 20% -> 50% -> 100%) monitored via Organizer & MetricKit.
6. **Mandatory Cleanup (`if: always()`):** Delete `$RUNNER_TEMP/rhyvia-signing.keychain-db`, `.p12`, `.p8`, and installed `.mobileprovision` file regardless of job outcome.

### 4.4 Apple External Prerequisites & Secret Management

> **Do Not Assume Credentials Exist:** Selecting GitHub Actions hosted macOS runners does **not** imply Apple Developer credentials or signing assets are provisioned yet. Unsigned PR builds (`apple-pr.yml`) can run as soon as the GitHub repo exists; signed TestFlight/App Store builds require all external prerequisites below.

| External Prerequisite | Readiness Status | Secret / Config Destination |
| :--- | :--- | :--- |
| **Apple Developer Program membership** (Team ID) | `Requires external account access` | Used in AASA (`<TEAM_ID>.app.rhyvia.apple`) & Xcode signing |
| **App Store Connect access & App record** | `Requires external account access` | Required before TestFlight / App Store upload |
| **App Identifier verification (`app.rhyvia.apple` — provisional)** | `Requires external account access` | Verify ownership & enable Associated Domains + Push Notifications capabilities |
| **Apple Distribution Certificate (`.p12` + password)** | `Requires external account access` | GitHub Env Secrets: `APPLE_DISTRIBUTION_CERT_P12_BASE64`, `APPLE_CERT_PASSWORD` |
| **App Store Provisioning Profile (`.mobileprovision`)** | `Requires external account access` | GitHub Env Secret: `APPLE_PROVISIONING_PROFILE_BASE64` |
| **App Store Connect API Key (`.p8`, Key ID, Issuer ID)** | `Requires external account access` | GitHub Env Secrets: `ASC_KEY_ID`, `ASC_ISSUER_ID`, `ASC_PRIVATE_KEY_P8_BASE64` |
| **APNs Auth Key (`.p8`) for Push (`CAP-6`)** | `Requires external account access` | **Supabase Edge Function secrets ONLY** (never in `rhyvia-apple` repo or GitHub mobile secrets) |
| **Public client `.xcconfig` (`Dev`/`Staging`/`Prod`)** | `Requires owner configuration` | Committed templates pointing to `localhost` / `staging.rhyvia.app` / `https://rhyvia.app` (zero secrets) |

### 4.5 Apple Rollback / Rollout-Stop Procedure

App Store Connect does not support downgrading already-installed versions. Recovery procedure:
1. **Pause Phased Release:** Pause 7-day rollout immediately in App Store Connect (can pause up to 30 days) or remove from sale for critical severity.
2. **Server-Side Mitigation:** Disable affected capability via `app_config.feature_flags`.
3. **Expedited Review Hotfix:** Cut patch release from last clean commit, submit with Apple's **Expedited App Review** request (for severe crash/security issues), and resume rollout at 100%.
4. **Forced Upgrade (Critical Only):** Raise `min_ios_version` in `app_config` only *after* the patched build is live on the App Store.

---

## 5. Cross-Client Backend Compatibility Policy

| Rule | Implementation |
| :--- | :--- |
| **Additive-Only DB Changes** | New columns must be nullable or have defaults; never rename/drop columns or RPC parameters used by supported versions. |
| **Version Gate (`GET /api/v1/meta`)** | Apps send `X-Rhyvia-Platform` (`android`/`ios`) and `X-Rhyvia-App-Version`. Soft-upgrade banner triggers below `recommended_*_version`; hard-block screen triggers only below `min_*_version`. |
| **Minimum Support Window** | Maintain backward API/RPC compatibility for at least **2 minor releases or 90 days** after a newer version reaches 100% rollout on each store. |
| **Release Coordination** | Backend migrations (`M0`, `M6`) always deploy **before** mobile builds that depend on them; mobile builds degrade gracefully if optional flags (e.g., `notifications_enabled`) are `false`. |
