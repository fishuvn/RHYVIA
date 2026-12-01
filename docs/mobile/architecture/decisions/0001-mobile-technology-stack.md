# ADR-0001: Native Mobile Technology Stacks (`rhyvia-android` & `rhyvia-apple`)

- **Status:** Proposed (Pending Approval)
- **Date:** 2026-12-01
- **Deciders:** RHYVIA Engineering
- **Related Docs:** [TECHNOLOGY_EVALUATION.md](../../TECHNOLOGY_EVALUATION.md), [ANDROID_ARCHITECTURE.md](../../ANDROID_ARCHITECTURE.md), [APPLE_ARCHITECTURE.md](../../APPLE_ARCHITECTURE.md)

---

## Context

RHYVIA requires two independent mobile applications — `rhyvia-android/` (Android phones and tablets across `armeabi-v7a`, `arm64-v8a`, `x86`, `x86_64`) and `rhyvia-apple/` (iPhone and iPad, iOS/iPadOS 17+) — sharing the existing Supabase PostgreSQL/PostGIS backend (`maimap`). Both apps are map-centric (MapLibre vector tiles + clustering), media-enabled (camera/photo/video uploads), and require strong platform-native ergonomics (Material 3 Adaptive on Android tablets, `NavigationSplitView` + keyboard/pointer on iPad, TalkBack/VoiceOver, and strict 16 KB ELF + 32-bit `armeabi-v7a` Android compatibility).

## Decision

1. **Android (`rhyvia-android/`):** Native **Kotlin 2.2+ + Jetpack Compose + Material 3 Adaptive**, UDF/MVVM, Hilt DI, `supabase-kt:3.9.0` + Ktor `OkHttp`, Room (OS SQLite), Jetpack DataStore + Google Tink, MapLibre Native OpenGL (`13.7.1`), Coil 3, Media3 ExoPlayer, `minSdk = 26`, `targetSdk = 36`.
2. **Apple (`rhyvia-apple/`):** Native **Swift 6 (strict concurrency) + SwiftUI + `@Observable`**, adaptive iPhone `TabView` / iPad `NavigationSplitView`, `supabase-swift:2.55.8`, `URLSession`, SwiftData (`@ModelActor`), Apple Keychain (`ThisDeviceOnly`), MapLibre Native iOS (`7.0.0`), CoreLocation, Kingfisher 8, `AVPlayer`, minimum deployment target **iOS/iPadOS 17.0**.

## Alternatives Considered

| Alternative | Why Rejected |
| :--- | :--- |
| **Flutter** | Adds a large C++ Impeller/Skia engine binary across all ABIs, requires platform-channel bridging for MapLibre Native, compromises native iPadOS `NavigationSplitView` / pointer / Dynamic Type feel, and conflicts with the mandate for two independent native-quality apps. |
| **React Native / Expo** | Hermes/JSI bridge overhead on map gesture callbacks and video pickers, fragile native module linking across 32-bit `armeabi-v7a` + 16 KB page-size mandates, and weaker iPad multi-column ergonomics. |
| **Kotlin Multiplatform (KMP) Shared Core** | Introduces cross-repo Gradle/XCFramework build coupling, increases Swift 6 interop friction (`Flow`/sealed classes), and slows independent Android/Apple release cadences when Supabase already provides official idiomatic Kotlin (`supabase-kt`) and Swift (`supabase-swift`) SDKs. |
| **Capacitor / WebView Wrapper** | Fails native performance, gesture smoothness, MapLibre WebGL memory stability on low-end 32-bit Android, and App Store Guideline 4.2 (minimum functionality / native utility). |

## Consequences

### Positive
- First-class platform UX on Android phones/tablets and iPhones/iPads with zero bridge overhead.
- Minimal native `.so` footprint on Android (`libmaplibre.so` only), making 32-bit `armeabi-v7a` and 16 KB ELF compliance straightforward to guarantee in CI.
- Independent repositories, CI runners, and release schedules.
- First-party Supabase SDKs (`supabase-kt`, `supabase-swift`) eliminate boilerplate networking and auth crypto.

### Negative
- Business presentation logic and UI screens are implemented twice (Kotlin and Swift).
- Mitigated by keeping authorization, spatial math, search ranking, and atomic mutations in PostgreSQL RLS + `SECURITY DEFINER` RPCs and documenting shared schemas in OpenAPI + golden JSON fixtures.

## Maintenance Implications

- Both teams share `docs/api/openapi.yaml` and `docs/api/fixtures/*.json` as the contract source of truth.
- Any new backend RPC or column change must follow additive expand-and-contract rules in `CI_CD_AND_RELEASE.md`.
