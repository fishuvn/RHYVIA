# Android Application Architecture (`rhyvia-android/`)

**Target Devices:** Android phones & tablets (portrait & landscape, foldables/large screens)  
**SDK Targets:** `minSdk = 26` (Android 8.0), `targetSdk = 36` (Android 16), `compileSdk = 36`  
**Supported ABIs:** `arm64-v8a`, `armeabi-v7a` (release AAB + split APKs); `x86_64` (+ optional `x86`) for emulator CI/testing.  
See [04-android-architecture.md](./architecture/diagrams/04-android-architecture.md) and [06-mobile-navigation.md](./architecture/diagrams/06-mobile-navigation.md).

---

## 1. Architecture Pattern & Layer Rules

Follows the official Android Unidirectional Data Flow (UDF) architecture with strict one-way dependencies (`feature → core:domain / core:designsystem`, `core:data → core:network + core:database + core:auth`, **never** `core → feature` or `featureA → featureB`):

1. **UI Layer (Jetpack Compose + Material 3 Adaptive):**
   - Stateless composables receive immutable `UiState` data classes and emit `UiEvent` lambdas.
   - `ViewModel` (`@HiltViewModel`) exposes `StateFlow<UiState>` and one-shot `Channel<UiEffect>` (snackbar, navigation, external URL launch).
   - Zero Supabase/Room/HTTP calls inside Composables.
2. **Domain / Model Layer (`core:model`):**
   - Pure Kotlin immutable data classes, enums, YouTube search URL builder, game chart presets (mirrored from `lib/songs/game-presets.ts`), media file validation (≤ 8 MB image / ≤ 25 MB video), and `AppError` sealed hierarchy. Zero Android framework imports — runs on pure JVM in milliseconds.
3. **Data Layer (`core:data`):**
   - Feature-scoped repositories (`AuthRepository`, `GamesRepository`, `SongsRepository`, `VenuesRepository`, `ForumRepository`, `ProfileRepository`, `ModerationRepository`, `NotificationsRepository`).
   - Orchestrates network calls (`SupabaseClient` + OkHttp/Ktor) and Room read-through caches with explicit freshness metadata (`CacheEnvelope<T>`).
4. **Core Infrastructure (`core:network`, `core:auth`, `core:database`, `core:platform`):**
   - `core:auth`: `supabase-kt` Auth plugin configured with custom `TinkDataStoreSessionManager` (Android Keystore master key + Google Tink AEAD + Jetpack DataStore). Handles Chrome Custom Tabs PKCE OAuth (`discord`, `google`) and deep-link session exchange.
   - `core:network`: Shared OkHttp client (HTTP/2, timeouts, safe GET retries, `User-Agent: RHYVIA-Android/<ver>`), `GeocodeApi`, `MetaApi`, `AccountEdgeApi`, and `SupabaseErrorMapper`.
   - `core:database`: Room database (framework SQLite, zero native `.so`) caching `games`, `songs`, `song_charts`, `venues`, `forum_threads`, and local unsent form drafts.
   - `core:platform`: `LocationProvider` interface (`FusedLocationProviderClient` with `LocationManager` fallback), `MediaCompressor` (EXIF-stripped JPEG/WebP downscale before upload), `NetworkMonitor` (`ConnectivityManager`), `ExternalLauncher` (Google Maps intent, YouTube intent/browser).

---

## 2. Recommended Multi-Module Repository Structure

Keep modules focused and coarse-grained (no premature micro-module explosion):

```text
rhyvia-android/
├── README.md
├── ARCHITECTURE.md
├── BUILD.md
├── TESTING.md
├── CONTRIBUTING.md
├── .env.example
├── gradle/
│   └── libs.versions.toml
├── build.gradle.kts
├── settings.gradle.kts
├── app/                                 # App entry, Hilt graph, adaptive nav shell, deep links
│   └── src/main/kotlin/app/rhyvia/android/
│       ├── RhyviaApplication.kt
│       ├── MainActivity.kt
│       ├── navigation/                  # Adaptive NavSuite (BottomBar / Rail / Drawer) + NavHost
│       └── lifecycle/                   # Startup /api/v1/meta check & theme sync
├── core/
│   ├── model/                           # Pure Kotlin domain models, AppError, validation, presets
│   ├── designsystem/                    # Daylight/Night M3 ColorScheme, Typography, Badge, Card, Sheet
│   ├── auth/                            # Tink+DataStore secure session store, PKCE Chrome Custom Tabs
│   ├── network/                         # SupabaseClient factory, OkHttp, Geocode/Meta/Edge clients
│   ├── database/                        # Room DB, DAOs, CacheEnvelope, draft tables
│   └── platform/                        # LocationProvider, MediaCompressor, NetworkMonitor, PushTransport
└── feature/
    ├── auth/                            # Login, Register, OAuth, Forgot Password
    ├── map/                             # MapLibre OpenGL view, GPS beacon, clustering, city search, list/map split
    ├── venues/                          # Venue detail, cabinets, photo gallery/upload, reports (img/vid), propose edit, history
    ├── songs/                           # Extensible game chips, song/chart filter & search, detail sheet
    ├── forum/                           # Categories, threads, nested replies, safe Markdown, vote/flag
    ├── profile/                         # 4-section Profile, settings, notification prefs, delete/export account
    ├── notifications/                   # In-app inbox + FCM token lifecycle (M6)
    └── moderation/                      # Role-gated Diff Queue, Reports (inline media), Flags, Songs/Games
```

---

## 3. Adaptive Layouts, Lifecycle & Android Quality Details

- **Phone vs. Tablet (`WindowSizeClass` + `material3-adaptive`):**
  - **Compact (`< 600dp` phones):** 4-tab `NavigationBar` (`Map`, `Songs`, `Forum`, `Profile`, plus `Mod` badge/entry when role permits) and `ModalBottomSheet` for venue previews, filters, and report forms.
  - **Medium (`600–839dp` small tablets / unfolded foldables):** `NavigationRail` on left; `ListDetailPaneScaffold` for Songs & Forum.
  - **Expanded (`≥ 840dp` large tablets / landscape):** Persistent `NavigationRail` or `PermanentNavigationDrawer`; Map shows persistent 400dp side directory beside live MapLibre canvas (matching RHYVIA desktop ergonomics); Venue Detail uses 2-column layout (Photos + Cabinets | Reports + History).
- **Lifecycle & Process Recreation:**
  - `SavedStateHandle` persists active filter queries, search text, map camera target (`lat`, `lng`, `zoom`), and open tab across configuration changes and OS process death.
  - Unsent report/forum drafts persist in Room `drafts` table so switching to Camera app on low-RAM 32-bit Android phones never loses a half-written problem report.
- **MapLibre Native Android Integration:**
  - Artifact: `org.maplibre.gl:android-sdk-opengl:13.7.1` (OpenGL ES 3.0; all 4 ABIs + 16 KB ELF alignment).
  - Hosted inside Compose `AndroidView` with explicit `LifecycleEventObserver` forwarding `onStart`/`onResume`/`onPause`/`onStop`/`onDestroy`/`onLowMemory` to `MapView` (critical to prevent GL context leaks on Android!).
  - Live theme switch calls `map.setStyle(Style.Builder().fromUri(styleUrl))` and re-attaches GeoJSON sources/layers on style load, mirroring web `RhyviaMap.tsx`.
- **Safe Markdown Rendering (Forum):**
  - Parse Markdown with a pure-Kotlin AST parser (e.g., `org.commonmark:commonmark` or JetBrains `markdown`) into Compose `AnnotatedString` (headings, bold/italic, inline code, fenced code blocks, lists, blockquotes, `https://`-only clickable links). **Zero WebView HTML rendering.**
- **Gradle ABI & Packaging Configuration:**
  - Release AAB includes `arm64-v8a` and `armeabi-v7a` (`ndk { abiFilters += listOf("arm64-v8a", "armeabi-v7a") }`).
  - Release split APKs configured via `splits { abi { isEnable = ...; include("arm64-v8a", "armeabi-v7a"); isUniversalApk = true } }` for QA sideloading and direct ABI testing.
  - `packaging { jniLibs { useLegacyPackaging = false } }` ensures uncompressed 16 KB page-aligned `.so` extraction compliance on Android 15/16.
  - R8 full-mode shrinking + ProGuard keep rules for `@Serializable` DTOs, MapLibre JNI callbacks, and Ktor/Supabase models.
