# Apple Application Architecture (`rhyvia-apple/`)

**Target Devices:** iPhone & iPad (first-class iPadOS adaptive experience, portrait & landscape, Slide Over / Split View / Stage Manager)  
**OS Target:** **iOS 17.0 / iPadOS 17.0** minimum (Swift 6 strict concurrency; built with current Xcode 16+/26+ SDK)  
See [05-apple-architecture.md](./architecture/diagrams/05-apple-architecture.md) and [06-mobile-navigation.md](./architecture/diagrams/06-mobile-navigation.md).

---

## 1. Architecture Pattern & Swift 6 Concurrency Model

Follows idiomatic Swift 6 + SwiftUI architecture with explicit `@MainActor` UI isolation, `Sendable` domain models, and `actor`-isolated networking/cache services (zero third-party architecture framework lock-in):

1. **Presentation Layer (SwiftUI + `@Observable`):**
   - Feature stores (`@MainActor @Observable final class VenuesStore`, `SongsStore`, `ForumStore`, `AuthStore`, etc.) hold typed `ViewState<T>` (`idle`, `loading`, `loaded(T, isStale: Bool)`, `empty`, `failed(AppError)`).
   - Views are declarative, lightweight, and never import `Supabase` or `SwiftData` directly; dependencies are injected via `AppContainer` in `@Environment`.
2. **Domain Layer (`RhyviaCore` Swift Package):**
   - Pure `Sendable` structs (`Venue`, `VenueCabinet`, `VenuePhoto`, `ProblemReport`, `Song`, `SongChart`, `ForumThread`, `ProfileSummary`), `AppError`, validation rules (mirroring `lib/validation/schemas.ts`), game chart presets, YouTube URL builder, and safe Markdown AST converter.
   - Compiles and tests independently via `swift test` with zero UIKit/SwiftUI coupling.
3. **Data & Infrastructure Layer (`RhyviaData` Swift Package):**
   - **Supabase Client (`supabase-swift` 2.55.8):** Auth PKCE (`ASWebAuthenticationSession` via `ASWebAuthenticationPresentationContextProviding`), PostgREST, RPCs, Storage uploads.
   - **Keychain Session Store:** Custom `AuthLocalStorage` backed by `SecItemAdd` / `SecItemCopyMatching` with `kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`.
   - **HTTP Client (`URLSession`):** Typed async client for `/api/geocode`, `/api/v1/meta`, and Edge Functions (`account-delete`, `account-export`) with cancellation, timeouts, and safe GET retries.
   - **Offline Cache (`SwiftData`):** `@Model` entities for cached `games`, `songs`, `venues`, `forum_threads`, and unsent form drafts (`DraftRecord`), encapsulated inside a dedicated `ModelActor` so disk I/O never blocks `@MainActor`.
4. **Platform Services (`RhyviaPlatform`):**
   - `LocationService` (`CLLocationManager`, foreground `When In Use` only, handles `CLAccuracyAuthorization.reducedAccuracy` gracefully).
   - `MapLibreView` (`UIViewRepresentable` wrapping `MLNMapView` from `maplibre-gl-native-distribution` 7.0.0 with `Coordinator` delegate for clustering, pin tap, `regionDidChangeAnimated` debounced bounds emission, and live Daylight/Night style switching).
   - `MediaPreparationService` (`PhotosPicker` / `UIImagePickerController`, downscales/strips EXIF metadata on photos, validates ≤ 8 MB image / ≤ 25 MB video limits before Storage upload).
   - `PushService` (`UNUserNotificationCenter` + APNs token registration for M6).

---

## 2. Recommended Repository & SwiftPM Module Structure

Using local Swift Packages inside `rhyvia-apple/` enforces strict compile-time module boundaries and fast incremental builds:

```text
rhyvia-apple/
├── README.md
├── ARCHITECTURE.md
├── BUILD.md
├── TESTING.md
├── CONTRIBUTING.md
├── .env.example                         # Documents Info.plist / xcconfig keys (never secrets)
├── project.yml                          # XcodeGen spec (reproducible .xcodeproj)
├── Config/
│   ├── Base.xcconfig
│   ├── Debug.xcconfig
│   ├── Staging.xcconfig
│   └── Release.xcconfig
├── App/                                 # Thin iOS/iPadOS executable target
│   ├── RhyviaApp.swift                  # WindowGroup, .onOpenURL (OAuth/deep links), scenePhase
│   ├── AppContainer.swift               # Concrete dependency graph
│   ├── RootNavigationView.swift         # Adaptive iPhone TabView vs. iPad NavigationSplitView
│   ├── Resources/                       # Assets.xcassets (BrandMark, Light/Dark colors), Info.plist, PrivacyInfo.xcprivacy
│   └── Entitlements/                    # Associated Domains (applinks:), Push (M6)
├── Packages/
│   ├── RhyviaCore/                      # Pure Swift 6 domain models, validation, presets, Markdown AST
│   ├── RhyviaDesignSystem/              # Daylight/Night tokens, Typography, Badge, Button, Sheet, Empty/Error views
│   ├── RhyviaData/                      # supabase-swift wrapper, Keychain store, URLSession clients, SwiftData ModelActor
│   └── RhyviaFeatures/                  # Feature modules (Auth, Map, Venues, Songs, Forum, Profile, Notifications, Moderation)
└── Tests/
    ├── RhyviaCoreTests/                 # Swift Testing unit & JSON contract fixture tests
    ├── RhyviaDataTests/                 # Mocked networking, auth refresh, error mapping, cache TTL tests
    └── RhyviaUITests/                   # XCUITest flows on iPhone & iPad (portrait + landscape)
```

---

## 3. First-Class iPhone & iPad Adaptive Experience (Brief §7.1)

- **Adaptive Root Navigation (`horizontalSizeClass`):**
  - **Compact width (iPhone portrait & iPad Slide Over):** Bottom `TabView` (`Map`, `Songs`, `Forum`, `Profile`, plus conditional `Mod` tab/entry) with independent `NavigationStack` per tab and native `.sheet(item:)` detents (`.medium`, `.large`) for venue previews, filters, and problem reports.
  - **Regular width (iPad portrait/landscape & large iPhone landscape):** `NavigationSplitView` with:
    - **Column 1 (Sidebar):** Persistent navigation rail (`Map`, `Songs`, `Forum`, `Profile`, role-gated `Moderation`, plus quick Rhythm Game filters).
    - **Column 2 (Content) + Column 3 (Detail):**
      - *Map:* Interactive MapLibre canvas paired side-by-side with a scrollable Venue Directory & Filter inspector pane (zero modal covering the map).
      - *Songs:* Filterable song list in Content column, full Chart Breakdown + YouTube gameplay launcher in Detail column.
      - *Forum:* Thread list in Content column, full nested discussion + reply composer in Detail column.
      - *Moderation:* Pending queue in Content column, side-by-side Venue Field Diff / inline Photo & Video Report inspection in Detail column.
- **iPad Productivity & Input Polish:**
  - Hardware keyboard shortcuts (`.keyboardShortcut("f", modifiers: .command)` for search, `⌘R` refresh, `⌘N` new thread/report where applicable).
  - Pointer hover effects (`.hoverEffect(.highlight)`) and context menus on venue cards/photos/forum posts.
  - Full support for Dynamic Type (`@ScaledMetric`, zero fixed-height text clipping up to `accessibilityExtraExtraExtraLarge`), VoiceOver rotor/labels, Reduce Motion (`@Environment(\.accessibilityReduceMotion)`), and System/Light/Night `.preferredColorScheme(...)`.
- **Apple Privacy Manifest (`PrivacyInfo.xcprivacy`) & Permissions:**
  - Declare required reason APIs (`UserDefaults`, file timestamps, disk space if queried by image cache) accurately in `PrivacyInfo.xcprivacy`.
  - `NSLocationWhenInUseUsageDescription`: Explains clearly why foreground location is requested for "Find Arcades Nearby"; never requests `Always` authorization.
  - `NSCameraUsageDescription` / `NSPhotoLibraryUsageDescription`: Requested strictly when uploading venue photos or optional problem-report media.
  - **Mandatory Build Constraint Note:** `rhyvia-apple/` cannot be compiled or tested on the current Linux host; compilation, Swift Testing, and Simulator/device runs must execute on macOS (local Mac or GitHub Actions `macos-15` / Xcode Cloud).
