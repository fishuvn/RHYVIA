# Quality Standards & Testing Strategy

**Engineering Standard (Brief §12 & §17):** Compiling is never proof of correctness. Distinguish **tested**, **partially tested**, and **untested** behavior on every milestone report.

---

## 1. Realistic Performance & Quality Targets (Measured, Not Guessed)

| Metric | Target (Mid-Range Phone Baseline) | Measurement Method |
| :--- | :--- | :--- |
| **Cold Startup (TTID)** | `< 1.5s` on modern 64-bit phone; `< 2.5s` on low-end 32-bit `armeabi-v7a` Android / older iPhone | Android Macrobenchmark (`StartupTimingMetric`) & Xcode Instruments (`App Launch` template) |
| **Frame Smoothness (Scrolling & Map Pan)** | `≥ 95%` frames within `16.6ms` (60Hz) / `8.3ms` (120Hz) — zero > 100ms UI freezes | Android `FrameTimingMetric` / `adb shell dumpsys gfxinfo`; Xcode Instruments `Core Animation Commits` & `Hangs` |
| **API / RPC P95 Latency** | `< 400ms` (`search_songs`, `get_venues_in_bounds`, `search_nearby_venues`); `< 600ms` (`/api/geocode` cache miss) | Structured client latency telemetry (endpoint + status + duration, zero PII) |
| **Memory Footprint** | `< 180 MB` steady-state with MapLibre active (`< 140 MB` on 2 GB RAM 32-bit Android devices) | Android Studio Profiler / `dumpsys meminfo`; Xcode Memory Graph & Allocations |
| **Battery Impact** | Zero background GPS drain; location updates strictly paused in `onStop` / `scenePhase != .active` | Android Battery Historian; Xcode Energy Log |
| **Crash-Free Sessions** | `≥ 99.5%` beta / `≥ 99.8%` production | Google Play Vitals & Apple Xcode Organizer / MetricKit |
| **Accessibility** | Zero critical TalkBack / VoiceOver / contrast / touch-target failures (`≥ 48dp` / `≥ 44pt`) | Android Accessibility Scanner + Compose semantics assertions; Xcode Accessibility Inspector |
| **Build Reliability** | `100%` reproducible green PR builds on CI with pinned dependencies | GitHub Actions pass rate across Android & macOS workflows |

---

## 2. Multi-Layer Test Pyramid (Local vs. CI)

| Test Layer | Android Tooling | Apple Tooling | Runs Locally | Runs in CI (PR) | Runs Nightly / Pre-Release |
| :--- | :--- | :--- | :---: | :---: | :---: |
| **Static Analysis & Lint** | `ktlint` / `detekt`, Android Lint, dependency vulnerability check | `SwiftLint`, Swift 6 strict concurrency (`-strict-concurrency=complete`), `xcodebuild analyze` | Yes | **Blocking** | Yes |
| **Unit & Domain Tests** | JUnit + Kotlin Coroutines Test + Turbine (`core:model`, `ViewModel`, validators, game presets, Markdown AST, YouTube URLs, error mapper) | Swift Testing (`RhyviaCoreTests` & `RhyviaDataTests`: stores, validators, presets, Markdown AST, error mapper) | Yes | **Blocking** | Yes |
| **API Contract Fixture Tests** | Deserialize golden JSON fixtures from `docs/api/fixtures/*.json` into Kotlin DTOs + serialize request payloads | Decode/encode identical golden JSON fixtures into Swift `Codable` DTOs | Yes | **Blocking** | Yes |
| **Auth, Session & Error Tests** | Fake `SupabaseAuth` + real `TinkDataStoreSessionManager` (token refresh, expiry, global sign-out, banned user handling) | Mocked `URLProtocol` + Keychain adapter tests (refresh, expiry, 401/403/429 handling) | Yes | **Blocking** | Yes |
| **Offline & Network Failure Tests** | Room in-memory DAO tests (TTL expiry, stale flags, draft preservation, duplicate `client_request_id` handling, timeout cancellation) | SwiftData in-memory container tests (TTL, stale flags, draft preservation, idempotency retry, task cancellation) | Yes | **Blocking** | Yes |
| **UI, Navigation & A11y Tests** | Compose UI Test (`createComposeRule`) + Robolectric (Compact & Expanded `WindowSizeClass`, semantics, contentDescriptions, 200% font scale) | XCUITest on iPhone + iPad Simulators (portrait & landscape, `NavigationSplitView`, Dynamic Type `AX3`, VoiceOver labels) | Yes (macOS for Apple) | **Blocking** (PR subset) | **Full Suite** |
| **Location Permission & Map Degradation Tests** | Instrumented tests verifying manual search works when GPS denied, tile outage fallback banner, lifecycle `MapView` cleanup | XCUITest + mocked `LocationService` verifying denied/reduced-accuracy handling and tile outage fallback | Emulator/Sim | Yes (mocked) | Physical device |
| **Android ABI & 16 KB ELF Verification** | Automated Gradle task + `check_elf_alignment.sh` inspecting every `.so` inside AAB & split APKs (`arm64-v8a` & `armeabi-v7a`) + Android 15/16 16 KB emulator launch test | N/A | Yes (with Android SDK) | **Blocking** (ELF check on every PR; emulator on `main`/release) | **Mandatory on physical 32-bit & 64-bit hardware** |
| **Backend Integration & RLS Tests** | Staging Supabase project integration test verifying real anon vs. user vs. mod vs. admin RLS boundaries across clients | Same staging Supabase integration suite | Optional | Main / Nightly | **Mandatory pre-release** |

---

## 3. Mandatory Physical Device Compatibility Matrix (Brief §17.5)

Simulator/emulator runs are necessary for CI but **never sufficient to claim hardware compatibility**. Before production release (Milestone M7), verify on real hardware:

| Platform | Device Category | Representative Target | Mandatory Checks |
| :--- | :--- | :--- | :--- |
| **Android** | Low-end 32-bit ARM (`armeabi-v7a`) | Android 8.1–11 phone with 2–3 GB RAM (e.g., older Moto G / Samsung A-series 32-bit) | Clean install of `armeabi-v7a` APK/AAB, cold start `< 2.5s`, MapLibre OpenGL ES tile render + pan/pinch without OOM, camera photo upload + draft survival |
| **Android** | Modern 64-bit ARM (`arm64-v8a`) | Android 15/16 device (16 KB page-size capable, e.g., Pixel 8/9) | 16 KB page-size launch, live GPS + `Nearby`, Chrome Custom Tabs OAuth, video report playback, TalkBack |
| **Android** | Android Tablet (`Expanded ≥ 840dp`) | 10–11" tablet (e.g., Galaxy Tab / Pixel Tablet) | Persistent `NavigationRail`, side-by-side Map+Directory, Song/Forum 2-pane split, portrait ↔ landscape rotation |
| **Apple** | Older Supported iPhone (Min OS) | iPhone XS/XR/11 on iOS 17.x | Minimum OS compatibility, MapLibre Metal rendering, Keychain persistence, Dynamic Type `AX3` |
| **Apple** | Modern iPhone | iPhone 15/16/17 on current iOS | Dynamic Island safe areas, `ASWebAuthenticationSession` Discord/Google OAuth, camera/video upload, VoiceOver, Light/Night map sync |
| **Apple** | iPad (iPadOS 17+) | iPad Air / Pro (11" or 13") | `NavigationSplitView` sidebar + 2/3-column layouts, Slide Over collapse to compact tabs, Stage Manager resize, hardware keyboard (`⌘F`/`⌘R`) & trackpad hover |
