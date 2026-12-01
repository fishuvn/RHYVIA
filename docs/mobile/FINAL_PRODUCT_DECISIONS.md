# Final Product Decision Record — RHYVIA Mobile

**Status:** Authoritative Product Decisions Confirmed (Pre-M0 Execution Gate)  
**Decision Date:** 2026-12-01  
**Applies To:** `/srv/antigravity/maimap/` (Web & Shared Backend), `/srv/antigravity/rhyvia-android/` (Android), `/srv/antigravity/rhyvia-apple/` (Apple iOS/iPadOS)

---

## 1. Confirmed Authoritative Decisions

| Decision Area | Confirmed Authoritative Value | Status |
| :--- | :--- | :--- |
| **Canonical Production Domain** | `https://rhyvia.app` | Confirmed |
| **Web & Shared Backend Repository** | `/srv/antigravity/maimap/` | Confirmed (Existing) |
| **Android Repository** | `/srv/antigravity/rhyvia-android/` | Confirmed (Independent Git Repo) |
| **Apple Repository** | `/srv/antigravity/rhyvia-apple/` | Confirmed (Independent Git Repo) |
| **Repository Topology** | Three independent Git repositories (strictly **no monorepo**) integrated through versioned contracts | Confirmed |
| **Apple CI / Build Environment** | GitHub Actions hosted macOS runners (`macos-15`, explicit Xcode pinning) | Confirmed |
| **Push Notifications Scope** | **Included in v1.0 MVP** (promoted from deferred M6; shared backend capability via FCM + APNs) | Confirmed |
| **Android Application ID** | `app.rhyvia.android` | **Provisional** — verify Play Console ownership before registering |
| **Apple Bundle Identifier** | `app.rhyvia.apple` | **Provisional** — verify Apple Developer Portal ownership before registering |

> **Identifier Guardrail:** Do not register, publish, or hardcode irreversible store bundle/application IDs into production signing profiles until ownership is verified in Google Play Console and Apple Developer Portal.

---

## 2. Environment Domain & Callback Matrix (Dev / Staging / Production)

All three clients (`maimap`, `rhyvia-android`, `rhyvia-apple`) must strictly separate **Development**, **Staging**, and **Production** hosts, Supabase projects, OAuth callbacks, and push environments.

| Surface / Endpoint | Development (Local) | Staging (Pre-Prod Validation) | Production (Authoritative) |
| :--- | :--- | :--- | :--- |
| **Canonical Web Origin** | `http://localhost:3000` | `https://staging.rhyvia.app` *(provisional subdomain)* | `https://rhyvia.app` |
| **Supabase Project** | Local Supabase CLI / Dev project | Dedicated Supabase Staging project | Production Supabase project |
| **OAuth Web Callback** | `http://localhost:3000/auth/callback` | `https://staging.rhyvia.app/auth/callback` | `https://rhyvia.app/auth/callback` |
| **Mobile OAuth Universal / App Link** | `rhyvia-dev://auth/callback` | `https://staging.rhyvia.app/auth/callback` + `rhyvia-staging://auth/callback` | `https://rhyvia.app/auth/callback` + `rhyvia://auth/callback` |
| **Password Reset Web Fallback** | `http://localhost:3000/auth/reset-password` | `https://staging.rhyvia.app/auth/reset-password` | `https://rhyvia.app/auth/reset-password` |
| **Account Deletion Web Page (Play Policy)** | `http://localhost:3000/account/delete` | `https://staging.rhyvia.app/account/delete` | `https://rhyvia.app/account/delete` |
| **AASA (Apple Universal Links)** | N/A (custom scheme in local dev) | `https://staging.rhyvia.app/.well-known/apple-app-site-association` | `https://rhyvia.app/.well-known/apple-app-site-association` |
| **Digital Asset Links (Android App Links)** | N/A (custom scheme in local dev) | `https://staging.rhyvia.app/.well-known/assetlinks.json` | `https://rhyvia.app/.well-known/assetlinks.json` |
| **Version Gate & Flags API** | `http://localhost:3000/api/v1/meta` | `https://staging.rhyvia.app/api/v1/meta` | `https://rhyvia.app/api/v1/meta` |
| **Geocoder Proxy API** | `http://localhost:3000/api/geocode` | `https://staging.rhyvia.app/api/geocode` | `https://rhyvia.app/api/geocode` |
| **Account Lifecycle Edge Functions** | `<dev-supabase>/functions/v1/account-{delete,export}` | `<staging-supabase>/functions/v1/account-{delete,export}` | `<prod-supabase>/functions/v1/account-{delete,export}` |
| **Push Dispatch Edge Function** | `<dev-supabase>/functions/v1/dispatch-push` (dry-run) | `<staging-supabase>/functions/v1/dispatch-push` (FCM staging + APNs sandbox) | `<prod-supabase>/functions/v1/dispatch-push` (FCM prod + APNs prod) |
| **Android Build Flavor / App ID** | `app.rhyvia.android.debug` | `app.rhyvia.android.staging` | `app.rhyvia.android` *(provisional)* |
| **Apple Build Config / Bundle ID** | `app.rhyvia.apple.dev` | `app.rhyvia.apple.staging` | `app.rhyvia.apple` *(provisional)* |

---

## 3. External Infrastructure & Account Prerequisites

Every external prerequisite is explicitly classified using the six required readiness states:
- `Verified and available`
- `Requires owner configuration`
- `Requires external account access`
- `Requires staging infrastructure`
- `Requires physical device testing`
- `Still undecided`

| ID | Prerequisite | Impacted Milestones | Current Status | Notes / Action Required |
| :--- | :--- | :--- | :--- | :--- |
| `PRE-01` | Existing `maimap` Git repo & test harness (`npm test`, `eslint`, `tsc`) | M0 | **Verified and available** | Clean `main` @ `76ce9fc`, 22/22 test files (104 tests) passing locally. |
| `PRE-02` | Host Java (`java`/`javac`) on Linux workspace | M1 | **Verified and available** | Present on Debian 13 host; Android SDK/Gradle/NDK not yet installed locally. |
| `PRE-03` | Production domain `https://rhyvia.app` DNS + HTTPS hosting | M0, M1, M7 | **Requires owner configuration** | Must serve `/.well-known/apple-app-site-association` (`application/json`, HTTP 200, no redirects) and `/.well-known/assetlinks.json`. |
| `PRE-04` | Staging Supabase project & `staging.rhyvia.app` deployment | M0–M6 | **Requires staging infrastructure** | Mandatory for validating SQL migrations, RLS policies, Edge Functions, and mobile integration tests before production. |
| `PRE-05` | Supabase Auth Redirect URL allowlist & OAuth provider redirect updates (Discord + Google) | M0, M1 | **Requires owner configuration** | Add `https://rhyvia.app/auth/callback`, `rhyvia://auth/callback`, and staging equivalents in Supabase Auth + Discord/Google OAuth consoles. |
| `PRE-06` | GitHub repositories created (`rhyvia-android`, `rhyvia-apple`) with Actions enabled (`ubuntu-latest` + `macos-15`) | M1 | **Requires external account access** | GitHub Actions `macos-15` minutes billing/quota must be enabled for Apple builds. |
| `PRE-07` | Android SDK, NDK r28+, Gradle & `check_elf_alignment.sh` on CI/dev | M1 | **Requires owner configuration** | Provisioned automatically in GitHub Actions `ubuntu-latest`; optional local install on Linux host. |
| `PRE-08` | Google Play Console developer account & `app.rhyvia.android` ID verification | M1, M7 | **Requires external account access** | Needed for Play App Signing upload keystore, SHA-256 fingerprint for `assetlinks.json`, Internal/Beta tracks, and Play API service account. |
| `PRE-09` | Apple Developer Program membership, App Store Connect & `app.rhyvia.apple` ID verification | M1, M6, M7 | **Requires external account access** | Required for Team ID (needed by AASA), App ID, Associated Domains, Push capability, Distribution Cert `.p12`, Provisioning Profile, and App Store Connect `.p8` API key. |
| `PRE-10` | Firebase project (FCM HTTP v1 service account) for Android push | M0 (contract), M5/M6 (live delivery) | **Requires external account access** | Service account JSON stored strictly in Supabase Edge Function secrets (never in mobile repo). `google-services.json` scoped to Android client app ID. |
| `PRE-11` | Apple APNs Auth Key (`.p8` Key ID + Team ID) for Apple push | M0 (contract), M5/M6 (live delivery) | **Requires external account access** | Stored strictly in Supabase Edge Function secrets; supports both APNs sandbox (staging/TestFlight) and production endpoints. |
| `PRE-12` | Shared rate-limit / geocode cache store (e.g., Upstash Redis / Cloudflare KV) for `/api/geocode` | M3–M7 | **Still undecided** | Optional for M0/initial staging; recommended before public launch if mobile traffic exceeds Photon per-instance cache budget. |
| `PRE-13` | Physical Android test devices (32-bit `armeabi-v7a` Android 8–11, 64-bit `arm64-v8a` Android 14–16, Android tablet) | M3, M7 | **Requires physical device testing** | Mandatory to verify OpenGL ES MapLibre on 32-bit hardware, 16 KB page alignment, camera/video upload, and TalkBack. |
| `PRE-14` | Physical Apple test devices (older iPhone iOS 17, modern iPhone iOS 18+, iPad) | M3, M6, M7 | **Requires physical device testing** | Mandatory because APNs push delivery, Universal Links, Metal MapLibre performance, camera capture, and iPad keyboard/pointer cannot be fully proven in simulators. |

---

## 4. Approval Boundary & Governance

- **Authorized Now:** Finalizing planning docs, ADRs, 32-operation Server Actions matrix, push architecture, test plans, CI configuration designs, and M0 implementation proposal.
- **Requires Explicit Next Approval (M0 Gate):** Executing `M0` database migrations on Supabase staging, adding Edge Functions / API routes / `.well-known` files in `/srv/antigravity/maimap/`, and publishing `docs/api/openapi.yaml`.
- **Prohibited Without Separate Production Approval:** Applying migrations to production Supabase, creating production signing credentials/keys, registering final store bundle IDs, or publishing to Play Store / App Store.
