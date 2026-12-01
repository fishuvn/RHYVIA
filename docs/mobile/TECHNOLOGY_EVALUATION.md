# Phase 2 — Mobile Technology Evaluation & Android ABI Investigation

**Evaluation Date:** 2026-12-01  
**Compliance Anchor:** `RHYVIA_MOBILE_ENGINEERING_MASTER_BRIEF.md` (§5, §6, §7, §16)  
**Native-First Principle:** Build two genuinely native applications (`rhyvia-android/` in Kotlin + Jetpack Compose, `rhyvia-apple/` in Swift 6 + SwiftUI) sharing one Supabase/PostGIS backend and versioned OpenAPI/RPC contracts.

---

## 1. Cross-Platform vs. Native Decision

| Option | Advantages | Disadvantages | Compatibility / ABI Risk | License | Verdict |
| :--- | :--- | :--- | :--- | :---: | :--- |
| **Native Kotlin/Compose + Native Swift 6/SwiftUI (Recommended)** | Zero abstraction leakage; full Material 3 & Apple HIG/iPadOS `NavigationSplitView`; smallest binary size; exact control over Android 32/64-bit `.so` ABIs & 16 KB page alignment; official `supabase-kt` + `supabase-swift` + native MapLibre SDKs. | Two separate UI codebases to maintain. | Lowest — every native `.so` / XCFramework directly audited. | Apache-2.0 / BSD / MIT | **RECOMMENDED** |
| **Flutter** | Single Dart UI codebase. | Ships `libflutter.so` + Impeller/Skia engine; heavier memory footprint on low-end 32-bit `armeabi-v7a` phones; MapLibre Flutter wrappers lag upstream native SDKs; weaker native iPadOS SplitView / Dynamic Type feel. | Medium–High on 32-bit ARM & MapLibre plugin parity. | BSD-3 | Rejected |
| **React Native (Expo)** | Shares TypeScript with Next.js web. | Bundles Hermes/JSC `.so` + native bridge plugins; MapLibre RN maintenance churn; ABI & 16 KB alignment depends on third-party RN native module maintainers; does not match "two independent native repos" goal as cleanly. | Medium–High across RN native modules. | MIT | Rejected |
| **Kotlin Multiplatform (KMP) Shared Logic + Native UI** | Could share Kotlin domain/network layer with iOS. | Adds Kotlin/Native Objective-C interop & Swift 6 `Sendable` friction on Apple side; requires Xcode + Gradle coupling between repos, weakening strict repository independence (Brief §4). | Low on Android, extra tooling complexity on Apple. | Apache-2.0 | Deferred (re-evaluate only if client domain logic grows substantially) |

---

## 2. Recommended Android Technology Stack (`rhyvia-android/`)

| Layer | Recommended Choice | Alternatives Considered | Why Selected (Verified Status, Dec 2026) | License |
| :--- | :--- | :--- | :--- | :---: |
| **Language** | **Kotlin 2.2+** + Coroutines + Flow | Java 17 | Official Android primary language; null-safety, structured concurrency, `kotlinx.serialization`. | Apache-2.0 |
| **UI Framework** | **Jetpack Compose** + **Material 3** (`material3-adaptive`) | XML Views | Official Android UI toolkit; declarative responsive layouts (`WindowSizeClass`, `NavigationSuiteScaffold`, `ListDetailPaneScaffold`) for phones & tablets. | Apache-2.0 |
| **Architecture** | **UDF / MVVM + Clean Repository Layer** (`ViewModel` + `StateFlow`) | MVI frameworks (Orbit/Mavericks) | Official Android Architecture Guide; minimal boilerplate, easy unit testing without framework lock-in. | Apache-2.0 |
| **Navigation** | **Navigation Compose (Type-Safe Routes)** + Material 3 Adaptive Suites | Voyager, Decompose | Official Jetpack navigation with `@Serializable` routes, deep-link URI handling, and predictive back support. | Apache-2.0 |
| **DI** | **Hilt (Dagger)** | Koin, Manual DI | Official Android DI with compile-time graph verification, `ViewModel` & `WorkManager` integration, zero runtime reflection overhead. | Apache-2.0 |
| **Backend / Networking** | **`supabase-kt` 3.9.0 (BOM)** + **Ktor 3.1.1+ (`ktor-client-okhttp`)** + OkHttp 4.x | Retrofit + hand-rolled Supabase REST | Official Kotlin SDK for Supabase Auth, PostgREST, RPC, Storage; OkHttp engine gives HTTP/2, connection pooling, and clean interceptors for `/api/geocode` & `/api/v1/meta`. | MIT / Apache-2.0 |
| **Local Persistence** | **Room (Jetpack SQLite)** (framework SQLite, zero bundled `.so`) | SQLDelight, Realm | Official Android ORM, reactive `Flow` queries, compile-time SQL checks, zero native ABI bloat. | Apache-2.0 |
| **Secure Storage** | **Jetpack DataStore + Google Tink (`tink-android`)** backed by Android Keystore | `androidx.security:security-crypto` *(DEPRECATED)* | `EncryptedSharedPreferences` is officially deprecated by Google due to StrictMode & OEM keyset crashes. DataStore + Tink is async, corruption-safe, and pure JVM/Kotlin. | Apache-2.0 |
| **Maps** | **MapLibre Native Android OpenGL ES (`org.maplibre.gl:android-sdk-opengl:13.7.1`)** | `org.maplibre.gl:android-sdk` (Vulkan default), Google Maps SDK | Zero Google Maps API lock-in; loads exact OpenFreeMap `liberty` & `dark` styles; **OpenGL ES variant avoids Vulkan driver crashes on legacy 32-bit `armeabi-v7a` Android 8–10 phones** while shipping all 4 ABIs + 16 KB page alignment. | BSD-2 |
| **Location** | **Android `LocationManager` + Play Services `FusedLocationProviderClient` (optional adapter)** | Play Services only | Abstract behind `LocationProvider` interface: uses Fused Location when Play Services is available and gracefully falls back to Android framework `LocationManager` on non-GMS / AOSP devices. | Apache-2.0 |
| **Image Loading** | **Coil 3 (`coil-compose`, `coil-network-okhttp`)** | Glide, Fresco | Kotlin-first, Coroutines-native, disk/memory LRU cache, pure JVM/Android BitmapFactory (zero native `.so`). | Apache-2.0 |
| **Video Playback (Reports)** | **AndroidX Media3 (`media3-exoplayer` + `media3-ui`)** | VideoView | Official modern player for optional MP4/WebM/MOV problem-report video attachments; pure Kotlin/Java wrapping Android `MediaCodec`. | Apache-2.0 |
| **Background Tasks** | **WorkManager** | Custom Services | Official constraint-aware background scheduler (e.g., cache pruning, retryable push-token sync). | Apache-2.0 |
| **Push Notifications (M6)** | **Firebase Cloud Messaging (FCM)** behind `PushTransport` interface | UnifiedPush | Industry-standard reliable Android push; isolated behind interface so app works cleanly without Play Services (in-app inbox fallback). | Apache-2.0 |
| **Testing** | **JUnit 5 / JUnit 4 + Turbine + MockK + Compose UI Test + Robolectric** | Espresso only | Fast JVM tests + Compose semantics/a11y tree tests + instrumented device/ABI tests. | Apache-2.0 / MIT |
| **Build & SDK Targets** | **AGP 8.x/9.x, Gradle Kotlin DSL, Version Catalog (`libs.versions.toml`), `minSdk = 26`, `targetSdk = 36`** | `minSdk = 24` | `targetSdk = 36` (Android 16) satisfies Google Play 2026 mandatory target policy; `minSdk = 26` (Android 8.0) aligns natively with `supabase-kt` 3.9.0 and modern Keystore/notification channels while retaining broad 32-bit `armeabi-v7a` device coverage. | Apache-2.0 |

---

## 3. Mandatory Android CPU Architecture (ABI) Investigation

**Policy Anchor (Brief §6.1):** Explicitly evaluate `armeabi-v7a`, `arm64-v8a`, `x86`, and `x86_64`; verify every dependency's native `.so` binaries; satisfy Google Play's **64-bit requirement** AND **Android 15/16 16 KB memory page-size ELF alignment mandate**; never silently drop 32-bit ARM.

### 3.1 Dependency-by-Dependency Native Binary Audit

| Dependency | Ships Native `.so`? | `armeabi-v7a` | `arm64-v8a` | `x86` | `x86_64` | 16 KB ELF Aligned? | Verification Notes |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| `org.maplibre.gl:android-sdk-opengl:13.7.1` | **Yes** (`libmaplibre.so`) | **Yes** | **Yes** | **Yes** | **Yes** | **Yes** *(patched post-mid-2025, NDK r28+)* | `[EXTERNAL]` Maven Central 13.7.1 (Oct 2026) bundles all 4 ABIs; OpenGL ES avoids Vulkan gaps on 32-bit devices. **Must verify with `check_elf_alignment.sh` + physical device test in M1/M3.** |
| `io.github.jan-tennert.supabase:*:3.9.0` | No (pure Kotlin/JVM) | Yes | Yes | Yes | Yes | N/A | Pure bytecode. |
| `io.ktor:ktor-client-okhttp:3.1.1+` & OkHttp | No (pure Kotlin/JVM) | Yes | Yes | Yes | Yes | N/A | Pure bytecode (uses Android Conscrypt/TLS). |
| `androidx.room:*` (framework SQLite) | No (uses OS SQLite) | Yes | Yes | Yes | Yes | N/A | Do **not** add SQLCipher unless explicitly needed (secrets are in Tink+DataStore, not Room). |
| `com.google.crypto.tink:tink-android` + DataStore | No (pure Java/Kotlin + OS Keystore) | Yes | Yes | Yes | Yes | N/A | Pure bytecode. |
| `io.coil-kt.coil3:*` | No (uses Android BitmapFactory/ImageDecoder) | Yes | Yes | Yes | Yes | N/A | Do **not** add native libwebp/AVIF JNI wrappers; Android 8+ supports WebP natively, Android 12+ supports AVIF natively. |
| `androidx.media3:media3-exoplayer` | No (uses OS `MediaCodec`) | Yes | Yes | Yes | Yes | N/A | Avoid FFmpeg JNI extensions unless required. |
| `androidx.compose.*` / Hilt / WorkManager / Navigation | No (pure Kotlin/JVM) | Yes | Yes | Yes | Yes | N/A | Pure bytecode. |
| Firebase Messaging (M6) | No (pure Java/Kotlin + GMS IPC) | Yes | Yes | Yes | Yes | N/A | Optional GMS runtime; app degrades cleanly to in-app inbox if absent. |

### 3.2 Supported ABI Matrix & Packaging Strategy

| ABI | Build Included? | Release Distribution | Verification Requirement Before Claiming Support |
| :--- | :---: | :--- | :--- |
| **`arm64-v8a`** | **Yes (Mandatory)** | Included in AAB + dedicated split APK | Automated CI ELF 16 KB check + Android 15/16 16 KB emulator + physical 64-bit phone & tablet. |
| **`armeabi-v7a`** | **Yes (Explicitly Supported)** | Included in AAB + dedicated split APK | Automated CI APK Analyzer check confirming `lib/armeabi-v7a/libmaplibre.so` exists + 32-bit ARM emulator/physical device launch, map render, and memory check. |
| **`x86_64`** | **Debug/Test & Optional Release** | Included in debug builds & universal/emulator APKs (optional in Play AAB if ChromeOS/x86 tablets targeted) | CI `x86_64` Android 15/16 16 KB emulator instrumented UI & map smoke test. |
| **`x86`** | **Debug/Test Only** | Excluded from Play release AAB by default (negligible active Android 8+ `x86` hardware; kept buildable for 32-bit x86 emulator testing if needed) | Documented explicitly in `rhyvia-android/BUILD.md` so nothing is silently dropped. |

### 3.3 Why OpenGL ES (`android-sdk-opengl`) Over Default Vulkan (`android-sdk`)?
- MapLibre Android 13.x's default artifact uses Vulkan. Older 32-bit `armeabi-v7a` Android 8–10 phones either lack Vulkan 1.1 or have buggy vendor Vulkan drivers that cause blank/crashing maps.
- `org.maplibre.gl:android-sdk-opengl:13.7.1` runs on OpenGL ES 3.0 across virtually 100% of Android 8+ devices (both 32-bit and 64-bit) while retaining full OpenFreeMap vector style compatibility and 16 KB page alignment.
- **Re-evaluation path:** Switching back to Vulkan is a single 1-line dependency change in `libs.versions.toml` if future telemetry shows 100% Vulkan coverage.

---

## 4. Recommended Apple Technology Stack (`rhyvia-apple/`)

| Layer | Recommended Choice | Alternatives Considered | Why Selected (Verified Status, Dec 2026) | License |
| :--- | :--- | :--- | :--- | :---: |
| **Language** | **Swift 6** (strict concurrency enabled) | Swift 5.x, Objective-C | Compile-time data-race safety, structured async/await, actors for session/cache isolation. | Apache-2.0 |
| **UI Framework** | **SwiftUI** (with targeted `UIViewRepresentable` only for `MLNMapView`) | UIKit | Official Apple UI framework; native adaptive iPhone/iPad layouts, Dynamic Type, VoiceOver, Dark Mode. | Apple SDK |
| **Min OS Target** | **iOS 17.0 / iPadOS 17.0** | iOS 16.0, iOS 18.0 | Unlocks `@Observable`, `SwiftData`, modern `ContentUnavailableView`, `.scrollBounceBehavior`, and covers iPhone XR/XS (2018+) and iPads while exceeding MapLibre iOS 7.0.0's iOS 15.5 floor. | Apple SDK |
| **Architecture** | **MVVM / Feature Stores with `@Observable`** + Protocol-based Repositories | TCA (Composable Architecture) | Zero heavy third-party architecture dependency; idiomatic SwiftUI + Swift 6 `@MainActor` stores + pure Sendable domain models. | Apple SDK |
| **Navigation** | **Adaptive: iPhone `TabView` + per-tab `NavigationStack`; iPad `NavigationSplitView` (sidebar + list + detail)** | Single flat `NavigationStack` | First-class iPad experience (Brief §7.1): persistent sidebar, multi-column map+list & forum master-detail, hardware keyboard shortcuts (`⌘F`, `⌘R`), pointer hover effects. | Apple SDK |
| **DI** | **Explicit `AppContainer` + SwiftUI `@Environment`** | Swinject, Factory | Zero third-party dependency; compile-time safe, trivial mock injection in SwiftUI previews and unit tests. | Apple SDK |
| **Backend / Networking** | **Official `supabase-swift` 2.55.8 (SPM)** + `URLSession` (`async/await`) for `/api/geocode` & `/api/v1/meta` | `supabase-swift` 3.0.0-alpha.2, Alamofire | Production-stable Swift 6-compatible v2.55.8 (defer v3 alpha until GA); `URLSession` avoids unnecessary Alamofire dependency. | MIT / Apple SDK |
| **Local Persistence** | **SwiftData** (for read-only offline caches: games, recent songs, recent venues, recent threads) | GRDB.swift, Core Data | Native iOS 17+ persistence with zero third-party dependency. *(If full-text offline SQL search is later required, migrate cache layer cleanly behind repository protocol to GRDB.swift.)* | Apple SDK |
| **Secure Storage** | **Apple Keychain (`Security.framework` / `SecItem`)** via `supabase-swift` Keychain storage adapter | UserDefaults (insecure!) | Hardware-backed encryption (`kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`), never backed up to unencrypted backups. | Apple SDK |
| **Maps** | **MapLibre Native iOS `7.0.0` (`maplibre-gl-native-distribution` via SPM)** wrapping `MLNMapView` | Apple `MapKit` | Identical OpenFreeMap `liberty`/`dark` vector styles across Web, Android, and Apple; zero MapKit styling divergence; supports clustering, custom GeoJSON sources, and iOS 15.5+. | BSD-2 |
| **Location** | **CoreLocation (`CLLocationManager` + `CLLocationUpdate.liveUpdates()`)** | — | Native foreground `When In Use` only; supports reduced/approximate accuracy gracefully. | Apple SDK |
| **Image & Video** | **Kingfisher 8.x (SPM)** (or custom `URLCache` + `AsyncImage`) for images; **AVKit (`AVPlayer`)** for optional report videos | SDWebImage | Disk/memory image cache with smooth scrolling for venue photo galleries; native `AVPlayer` handles MP4/MOV problem report videos with zero extra dependency. | MIT / Apple SDK |
| **Push Notifications (M6)** | **Apple Push Notification service (APNs)** via `UserNotifications` framework | OneSignal | Native Apple push with zero third-party analytics/tracking SDKs. | Apple SDK |
| **Testing** | **Swift Testing (`import Testing`)** for unit/domain/contract tests + **XCTest / XCUITest** for UI & iPhone/iPad snapshot/layout tests | Quick/Nimble | Official modern Apple testing stack with parameterized tests and parallel execution. | Apple SDK |
| **Build & Release** | **XcodeGen (`project.yml`) or SwiftPM App + Xcode 16+/26+, GitHub Actions `macos-15` / Xcode Cloud, Fastlane (optional)** | Hand-edited `.xcodeproj` | Reproducible project generation without merge conflicts; automated simulator tests & TestFlight archival. | MIT / Apple |

---

## 5. Summary of Major Technology Comparisons

| Decision Area | Recommended | Primary Alternative | Key Reason for Recommendation |
| :--- | :--- | :--- | :--- |
| **App Framework** | Native Kotlin/Compose + Native Swift 6/SwiftUI | Flutter / React Native | Best 32/64-bit Android ABI control, true iPadOS `NavigationSplitView`, zero bridge churn, official native SDKs. |
| **Map Engine** | MapLibre Native (`android-sdk-opengl:13.7.1` & `maplibre-ios:7.0.0`) + OpenFreeMap | Google Maps SDK / Apple MapKit | Zero Google Maps API cost/lock-in (`PRODUCT.md` positioning), 100% OpenFreeMap Daylight/Night visual parity across all 3 clients. |
| **Backend Access** | Official `supabase-kt` & `supabase-swift` (RLS/RPCs) + `/api/geocode`, `/api/v1/meta`, Edge Functions | Rebuilding a full custom REST proxy for all 31 actions | Preserves Supabase PostgreSQL RLS & `SECURITY DEFINER` RPCs as single source of truth without duplicating backend code or adding latency/infra cost. |
| **Android Secure Storage** | Jetpack DataStore + Google Tink (`tink-android`) | `androidx.security:security-crypto` | `security-crypto` is deprecated; DataStore + Tink is async, Keystore-backed, and pure JVM (zero `.so`). |
| **Local Cache** | Room (Android) & SwiftData (Apple) | SQLCipher / Realm | Simple, official, zero extra native `.so` binaries; secrets never stored in cache DB. |
| **Android Map Renderer** | OpenGL ES (`android-sdk-opengl`) | Vulkan (`android-sdk`) | Guarantees stability on legacy 32-bit `armeabi-v7a` Android 8–10 hardware without dropping 32-bit support. |
