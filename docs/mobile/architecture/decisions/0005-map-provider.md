# ADR-0005: Map Engine & Tile Provider (MapLibre Native + OpenFreeMap)

- **Status:** Proposed (Pending Approval)
- **Date:** 2026-12-01
- **Deciders:** RHYVIA Engineering
- **Related Docs:** [TECHNOLOGY_EVALUATION.md](../../TECHNOLOGY_EVALUATION.md), [ANDROID_ARCHITECTURE.md](../../ANDROID_ARCHITECTURE.md), [APPLE_ARCHITECTURE.md](../../APPLE_ARCHITECTURE.md), [DESIGN_AND_NAVIGATION.md](../../DESIGN_AND_NAVIGATION.md)

---

## Context

RHYVIA's web app uses MapLibre GL JS over OpenFreeMap's free, open-source vector styles (`https://tiles.openfreemap.org/styles/liberty` for Daylight and `https://tiles.openfreemap.org/styles/dark` for Night) with custom terracotta/sage/amber markers and clustering. The mobile apps must preserve visual continuity, avoid per-load commercial map licensing fees, work without requiring Google Play Services on Android, and run reliably on both legacy 32-bit `armeabi-v7a` Android 8–10 phones and modern 16 KB page-size Android 15/16 devices plus iPhone/iPad (iOS 17+).

## Decision

1. **Map Engine:** Use **MapLibre Native** on both platforms:
   - **Android:** `org.maplibre.gl:android-sdk-opengl:13.7.1` (OpenGL ES 3.0 backend).
   - **Apple:** `maplibre-gl-native-distribution` `7.0.0` via Swift Package Manager (Metal backend, wrapped in `UIViewRepresentable` + `Coordinator` around `MLNMapView`).
2. **Vector Style & Tile Source:** Continue using **OpenFreeMap** vector styles (`liberty` in Daylight, `dark` in Night) with RHYVIA's custom GeoJSON `ShapeSource` / `SymbolLayer` / `CircleLayer` clustering on-device.
3. **External Turn-by-Turn Navigation:** Delegate turn-by-turn directions to native installed maps apps (Google Maps / system chooser on Android; Apple Maps / Google Maps chooser on iOS) rather than embedding a routing SDK.

## Alternatives Considered

| Alternative | Why Rejected |
| :--- | :--- |
| **`org.maplibre.gl:android-sdk:13.7.1` (Vulkan default on Android)** | Default Vulkan renderer in MapLibre Android 13.x suffers driver instability on legacy 32-bit `armeabi-v7a` Android 8–10 GPUs (Mali/Adreno). The official `android-sdk-opengl:13.7.1` artifact uses OpenGL ES while shipping all 4 ABIs (`armeabi-v7a`, `arm64-v8a`, `x86`, `x86_64`) and 16 KB ELF page alignment. |
| **Google Maps SDK for Android / iOS** | Requires paid API key billing, depends on Google Play Services on Android, and cannot render RHYVIA's OpenFreeMap Editorial Cartography vector styles consistently with the web app. |
| **Apple MapKit (iOS) + Google Maps (Android)** | Breaks visual style parity across Web/Android/iOS, diverges clustering & styling code completely, and still leaves Android dependent on Google Play Services + billing. |
| **Mapbox Mobile SDK** | Proprietary license with MAU billing thresholds and closed telemetry requirements; unnecessary when MapLibre + OpenFreeMap is open-source and already proven on web. |

## Consequences

### Positive
- Exact Daylight (`liberty`) and Night (`dark`) cartographic visual parity across Web, Android, and iPhone/iPad at zero map-tile licensing cost.
- `android-sdk-opengl:13.7.1` satisfies both 32-bit `armeabi-v7a` compatibility and Google Play's 16 KB ELF page-size requirement (`arm64-v8a` / `x86_64`).
- Zero Google Play Services dependency for core map rendering on Android.

### Negative
- `libmaplibre.so` is the sole native C++ library in `rhyvia-android`, adding ~7–10 MB per ABI split (managed cleanly by Play Store AAB ABI delivery).
- OpenFreeMap is a public community-operated tile host; if RHYVIA scales dramatically or OpenFreeMap experiences an outage, we should be ready to swap the style URL via `app_config` (`GET /api/v1/meta`) to self-hosted Protomaps PMTiles on Cloudflare R2 with zero mobile app release required.

## Maintenance Implications

- Load the OpenFreeMap style URLs from `app_config` (with hardcoded defaults `liberty`/`dark`) so tile provider failover requires no app store update.
- Keep `check_elf_alignment.sh` in Android PR CI to catch any future MapLibre upgrade that drops an ABI or breaks 16 KB alignment.
- Evaluate switching `arm64-v8a` builds to Vulkan only in a future release after physical GPU benchmarks prove stability across target devices.
