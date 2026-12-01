# Implementation Roadmap (Revised v1.0 MVP: Milestones M0–M7)

**Authoritative Product Baseline:** `https://rhyvia.app` · 3 independent Git repos (`/srv/antigravity/maimap/`, `/srv/antigravity/rhyvia-android/`, `/srv/antigravity/rhyvia-apple/`) · GitHub Actions hosted `macos-15` runners for Apple · **Push Notifications (`CAP-6`, FCM + APNs) included in v1.0 MVP**.  
**See Also:** [FINAL_PRODUCT_DECISIONS.md](./FINAL_PRODUCT_DECISIONS.md), [PUSH_NOTIFICATIONS_ARCHITECTURE.md](./PUSH_NOTIFICATIONS_ARCHITECTURE.md), [M0_IMPLEMENTATION_PROPOSAL.md](./M0_IMPLEMENTATION_PROPOSAL.md).

> **Complexity Scale:** `S` = 1–3 engineer-days · `M` = 4–7 engineer-days · `L` = 8–15 engineer-days · `XL` = 16+ engineer-days (assuming 1 focused engineer per mobile repo working in parallel after `M0`).

---

## 1. Scope Separation: v1.0 MVP vs. Post-MVP (v1.1+)

### v1.0 MVP-Required Capabilities (Milestones `M0`–`M7`)
- Canonical `https://rhyvia.app` OAuth PKCE, App Links, Universal Links, password reset, and guest browsing.
- Games Directory, Song/Chart Database (`search_songs`), YouTube gameplay search, and bounded offline read cache (`Room` / `SwiftData`).
- Interactive MapLibre Native map (`android-sdk-opengl:13.7.1` / `maplibre-ios:7.0.0`), OpenFreeMap `liberty`/`dark`, clustering, foreground-only GPS, `/api/geocode`, and tablet/iPad split views.
- Venue details, 1-tap cabinet confirm, EXIF-stripped photo uploads (`venue-media`), problem reports with photo/video (`report-media`), audited venue/cabinet proposals, and revision history.
- Community forum (threads, nested replies, safe native Markdown, atomic upvotes, flags) and 4-tab Profile + **in-app Account Deletion & Data Export (`CAP-1`)**.
- **Shared Push Notifications (`CAP-6`):** In-app Notification Center, per-category preferences, FCM (Android) + APNs (Apple) delivery for the 6 allowlisted MVP events (`forum_reply`, `forum_mention`, `venue_request_approved`, `venue_request_rejected`, `problem_report_updated`, `account_security`), deduplication, rate caps, deep linking, and logout token cleanup.
- Role-gated Moderation Console (Venue diff queue, Problem reports with photo/video playback, Content flags, single-song/game upsert).
- Physical hardware verification (32-bit `armeabi-v7a`, 64-bit `arm64-v8a` 16 KB ELF, Android tablet, older/modern iPhone, iPad, live FCM & APNs) and staged store launch.

### Post-MVP Improvements (v1.1+ — Explicitly Out of v1.0 Scope)
- Mobile bulk 5,000-song JSON importer Edge Function (`mod-bulk-import-songs`; web `bulkImportSongsAction` serves desktop admins in v1.0).
- Offline downloadable regional vector tile packs (MapLibre HTTP cache serves v1.0).
- Offline-queued text mutations / background upload outbox (v1.0 uses draft preservation + manual idempotent retry).
- Watched-venue proximity alerts and opt-in moderator queue digests.
- Optional shared Redis/KV rate-limit cache for `/api/geocode` (`PRE-12`, unless staging load testing requires it earlier).
- Vulkan opt-in benchmarking on `arm64-v8a` Android devices.

---

## 2. Milestone Overview (v1.0 MVP)

| Milestone | Focus | Parallelizable? | Complexity | External Prereq Gate |
| :---: | :--- | :---: | :---: | :--- |
| **M0** | Backend Hardening, Account Lifecycle, Notifications Contracts & OpenAPI | Backend only (`maimap`) | **L** | `PRE-04` (Staging Supabase), `PRE-05` |
| **M1** | Independent Mobile Scaffolds, CI (`ubuntu-latest` + `macos-15`), Design System, Shells & Auth | Yes (parallel) | **L** | `PRE-06` (GitHub repos/Actions), `PRE-03`, `PRE-07` |
| **M2** | Rhythm-Game Directory, Song/Chart DB & Offline Read Cache | Yes (parallel) | **M** | None beyond `M1` |
| **M3** | Global Map (MapLibre Native), GPS, Geocoder & Adaptive Tablet/iPad Split | Yes (parallel) | **L** | None beyond `M1`/`M2` |
| **M4** | Venue Detail, EXIF-Stripped Photos, Photo/Video Reports, Proposals & History | Yes (parallel) | **XL** | `PRE-04` (Staging Storage buckets) |
| **M5** | Community Forum, Safe Markdown, Profile & In-App Account Deletion / Export | Yes (parallel) | **L** | `M0` (`CAP-1`..`CAP-4`) |
| **M6** | **v1.0 MVP Push Notifications (FCM + APNs), Inbox & Role-Gated Moderation Console** | Backend push keys + parallel mobile | **L** | `PRE-09` (Apple Dev), `PRE-10` (FCM), `PRE-11` (APNs), `PRE-14` (phys iOS) |
| **M7** | Physical Hardware Matrix QA (incl. 32-bit ARM & Live Push), A11y/Perf & Store Release | Independent store trains | **M** | `PRE-08`, `PRE-09`, `PRE-13`, `PRE-14` |

---

## 3. Detailed Milestone Specifications

### M0 — Backend Hardening, Account Lifecycle, Push Contracts & OpenAPI (`maimap` + Supabase Staging)
- **Objective:** Close all 7 backend gaps (`CAP-1`..`CAP-7`), fix the 6 `ON DELETE RESTRICT` FKs and `forum_posts.parent_id` RLS gap, freeze HTTP + Supabase DB/RPC contracts, and validate everything on **Supabase Staging** (zero production changes).
- **Deliverables:**
  - `202612010001_mobile_readiness.sql` (`ON DELETE SET NULL` FKs, DB rate-limit triggers, `validate_forum_post_parent()`, `client_request_id` idempotency, 5 atomic `SECURITY DEFINER` RPCs, `app_config`).
  - `202612010002_notifications_v1.sql` (`notifications`, `notification_preferences`, `device_push_tokens`, `notification_deliveries`, `register_push_token`, `mark_all_notifications_read`, `enqueue_notification` + 6 MVP event triggers).
  - Supabase Edge Functions: `account-delete`, `account-export`, `dispatch-push` (dry-run testable without live keys).
  - Next.js additions: `GET /api/v1/meta`, `/account/delete`, `/auth/reset-password`, `/.well-known/apple-app-site-association`, `/.well-known/assetlinks.json`, null-author `"Deleted User"` web safety, `.github/workflows/ci.yml`.
  - `docs/api/openapi.yaml`, `docs/api/SUPABASE_CONTRACTS.md`, `docs/api/fixtures/*.json`.
- **Dependencies:** Explicit M0 Owner Approval; `PRE-04` (Supabase Staging) for live integration tests.
- **Risks:** Nullable FK regressions in web queries; staging vs. prod migration drift.
- **Acceptance Criteria:** `npm run lint && npm run typecheck && npm test` green; all new tables/RPCs pass `migrations.test.ts`; `redocly lint` green; staging end-to-end tests pass for account deletion, rate limiting, idempotency, RPCs, and notification enqueueing.
- **Required Tests:** Vitest suite + SQL security invariants + OpenAPI lint + staging role-matrix tests.
- **Estimated Complexity:** **L** *(upgraded from M due to adding full `CAP-6` M0 contracts, `ON DELETE SET NULL` migration, and `dispatch-push` scaffold)*.
- **Completion Conditions:** Approved, tested on staging, contracts tagged `v1.0-rc0`, web zero-regression verified.

### M1 — Independent Mobile Scaffolds, CI (`ubuntu-latest` & `macos-15`), Design System & Auth
- **Objective:** Create `/srv/antigravity/rhyvia-android/` and `/srv/antigravity/rhyvia-apple/` as independent Git repos with working CI, Daylight/Night themes, adaptive Phone/Tablet/iPad shells, and `https://rhyvia.app` PKCE Auth.
- **Deliverables:**
  - **Android:** Multi-module Gradle repo (`minSdk 26`, `targetSdk 36`, `android-sdk-opengl:13.7.1`), Hilt, Room, DataStore+Tink, Material 3 Adaptive shell, Auth PKCE (Custom Tabs), `/api/v1/meta` version gate, `android-pr.yml` with `check_elf_alignment.sh` (4 ABIs + 16 KB ELF).
  - **Apple:** Swift 6 strict-concurrency Xcode project + local Swift packages (`iOS 17.0+`), Keychain `ThisDeviceOnly`, `ASWebAuthenticationSession` PKCE, `SwiftData`, iPhone `TabView` / iPad `NavigationSplitView`, `PrivacyInfo.xcprivacy`, `/api/v1/meta` gate, `apple-pr.yml` on GitHub Actions `macos-15` (explicit Xcode pin + iPhone & iPad simulator matrix).
- **Dependencies:** `M0` (`CAP-5`, `CAP-7`), `PRE-06` (GitHub repos + `macos-15` runner access).
- **Risks:** `macos-15` CI minutes/quota limits; Android 16 KB ELF transitive dependency regressions.
- **Acceptance Criteria:** Both repos pass PR CI cleanly; guest mode + email/Discord/Google PKCE + session restore + version gate verified on emulators/simulators.
- **Required Tests:** Auth/storage/version-gate unit tests, Android ELF/ABI CI gate, Apple iPhone+iPad simulator CI matrix.
- **Estimated Complexity:** **L**
- **Completion Conditions:** Green CI on both independent repos against `staging.rhyvia.app`.

### M2 — Rhythm-Game Directory, Song/Chart Database & Offline Catalog Cache
- **Objective:** Deliver Games Directory, `search_songs` Song/Chart DB, YouTube gameplay search, and bounded offline read-through caching (`Room` / `SwiftData`).
- **Deliverables:** Games list/detail, Song search with debounced CJK/ASCII filters & pagination, Song Detail with charts + YouTube launch, offline freshness banner, tablet/iPad 2-pane split.
- **Dependencies:** `M1`.
- **Risks:** Search debounce race conditions; unvirtualized chart lists on low-RAM 32-bit Android.
- **Acceptance Criteria:** 1:1 search/sort parity with web; Airplane Mode serves cached games & recent songs cleanly.
- **Required Tests:** `search_songs` fixture contract tests, YouTube URL parity tests, offline cache tests, phone + tablet/iPad UI smoke tests.
- **Estimated Complexity:** **M**
- **Completion Conditions:** Full catalog parity verified online and offline on both platforms.

### M3 — Global Map (MapLibre Native), GPS, Geocoder & Venue Discovery
- **Objective:** Deliver Editorial Cartography map powered by MapLibre Native + OpenFreeMap (`liberty`/`dark`) with clustering, optional foreground GPS, `/api/geocode` search, and tablet/iPad persistent split view.
- **Deliverables:** MapLibre OpenGL (`13.7.1`) & MapLibre iOS (`7.0.0`), debounced `get_venues_in_bounds` + `search_nearby_venues`, antimeridian handling, manual search fallback when GPS denied, external Maps chooser.
- **Dependencies:** `M1`, `M2`.
- **Risks:** Android OpenGL lifecycle leaks; SwiftUI `UIViewRepresentable` camera update loops; 32-bit GPU memory limits.
- **Acceptance Criteria:** Smooth pan/zoom with >= 200 clustered pins; zero leaks across 20 rotations; full usability with location permission denied.
- **Required Tests:** Antimeridian/bounds unit tests, geocode debounce/cancel tests, permission-denied UI tests, 32-bit Android + iPad layout verification.
- **Estimated Complexity:** **L**
- **Completion Conditions:** Map + Nearby + Search verified on phone and tablet/iPad.

### M4 — Venue Details, EXIF-Stripped Photos, Photo/Video Reports, Proposals & History
- **Objective:** Deliver complete venue detail and community contribution loop with secure media uploads and idempotent writes.
- **Deliverables:** Venue Detail, 1-tap `confirm_cabinet_working`, photo gallery + EXIF-GPS-stripped upload (`venue-media` <= 8 MB), Problem Report with photo/video (`report-media` <= 25 MB), New Venue / Edit proposals (`base_revision_id`), revision history timeline, `"Deleted User"` null-author handling.
- **Dependencies:** `M0` (`CAP-2`, `CAP-3`), `M3`.
- **Risks:** Large video upload timeouts on arcade cellular; HEIC/4K MOV transcoding on iOS; orphaned Storage blobs on DB error.
- **Acceptance Criteria:** EXIF GPS provably stripped pre-upload; > 25 MB videos blocked client-side; retried submissions with same `client_request_id` never duplicate.
- **Required Tests:** EXIF-stripping unit tests, MIME/size validator tests, idempotency retry tests, Storage failure cleanup tests.
- **Estimated Complexity:** **XL**
- **Completion Conditions:** End-to-end venue contribution loop passing on Staging Supabase.

### M5 — Community Forum, Safe Markdown & Profile / Account Deletion
- **Objective:** Deliver Community Forum and complete 4-tab Profile including mandatory store-compliant in-app Account Deletion and Data Export.
- **Deliverables:** Forum categories/threads/nested replies, pure-native safe Markdown renderer (zero WebView, `http`/`https` link allowlist), `toggle_forum_vote`, content flagging, 4-tab Profile (Info/Theme, Security/Reset, Linked Services, Published Content), in-app `account-export` & `account-delete` with full local token/DB/image-cache wipe.
- **Dependencies:** `M0` (`CAP-1`..`CAP-4`), `M1`.
- **Risks:** Markdown XSS/scheme-bypass payloads; partial cache wipe on account deletion.
- **Acceptance Criteria:** Adversarial Markdown payloads render inertly; DB rate-limit errors preserve user draft text; account deletion completes in-app and wipes all local data.
- **Required Tests:** Adversarial Markdown parity tests (`tests/markdown/sanitize.test.ts`), forum vote/flag tests, account-delete wipe integration test.
- **Estimated Complexity:** **L**
- **Completion Conditions:** Forum + Profile + Store Account Deletion verified on staging.

### M6 — v1.0 MVP Push Notifications (FCM + APNs), Inbox & Role-Gated Moderation Console
- **Objective:** Ship v1.0 MVP shared push notifications across Android (FCM) and Apple (APNs) + role-gated Moderation Console.
- **Deliverables:**
  - **Backend Live Push Activation (`PRE-10`, `PRE-11`):** Configure FCM service account JSON & APNs `.p8` key in Supabase Staging secrets, wire Database Webhook -> `dispatch-push`, verify live delivery, deduplication, rate cap, and `410`/`UNREGISTERED` token pruning.
  - **Mobile Notifications (Android + Apple):** In-app Notification Center (cursor pagination, unread badge, `mark_all_notifications_read`), Notification Preferences screen, contextual OS permission prompt (never on cold launch), `register_push_token` + sign-out token cleanup, deep-link routing (`https://rhyvia.app/...`) from foreground/background/cold-start taps.
  - **Role-Gated Moderation Console:** Venue Diff Queue (`approve`/`reject` with optimistic-lock conflict UI), Problem Reports with Coil/Kingfisher photo viewer + Media3 ExoPlayer/`AVPlayer` video player (`mod_update_problem_report`), Content Flags (`mod_resolve_content_flag`), Single-song/game upsert (`mod_upsert_song`, `mod_upsert_game`).
- **Dependencies:** `M0` (`CAP-4`, `CAP-6`), `M4`, `M5`, `PRE-09`, `PRE-10`, `PRE-11`, `PRE-14`.
- **Risks:** Live APNs sandbox vs. production mismatch; push token leakage across account switches; ExoPlayer/`AVPlayer` lifecycle leaks.
- **Acceptance Criteria:** All 6 allowlisted MVP events deliver end-to-end to physical Android & iPhone/iPad; muted preferences suppress pushes; sign-out immediately revokes token; non-moderators never see Moderation UI and are blocked by RLS/RPC.
- **Required Tests:** Push token registration/revocation tests, deep-link allowlist tests, preference/dedupe/pruning tests, role-gating tests, **physical Android + iPhone/iPad push delivery tests**.
- **Estimated Complexity:** **L**
- **Completion Conditions:** Live FCM & APNs push + Moderation Console verified on Staging with physical devices.

### M7 — Hardware Matrix QA, A11y/Perf Audit & Independent Store Releases
- **Objective:** Prove stability, ABI compliance, accessibility, live push, and store policy compliance on real physical hardware, then execute staged production releases on Google Play and App Store.
- **Deliverables:**
  - Production Supabase migration promotion (separate explicit owner approval) + production `https://rhyvia.app` `.well-known` files (with final Apple Team ID & Android release SHA-256) + production FCM/APNs secrets.
  - Physical hardware sign-off (`PRE-13`, `PRE-14`): 32-bit `armeabi-v7a` Android 8–11, 64-bit `arm64-v8a` Android 14–16 (16 KB ELF), Android tablet, iPhone (iOS 17 + latest), iPad (Split View/Slide Over/keyboard/pointer).
  - TalkBack + VoiceOver + 200% Dynamic Type/Font Scale + LeakCanary/Instruments + cold-start profiling.
  - Play Store Data Safety + Apple App Privacy nutrition labels + **in-app Open Source Licenses & Attributions screens (mandatory on Android due to `META-INF/AL2.0` exclusion and on Apple for MapLibre/Supabase/OFL/ODbL compliance)** + reviewer notes (UGC moderation + demo account + deletion walkthrough).
  - Staged Google Play rollout (`10% -> 25% -> 50% -> 100%`) and Apple 7-day Phased Release via GitHub Actions protected `production` environments.
- **Dependencies:** `M6`, `PRE-03`, `PRE-08`, `PRE-09`, `PRE-13`, `PRE-14`, explicit production migration & release approval.
- **Risks:** App Review Guideline 1.2 (UGC safety) or 5.1.1(v) (Account Deletion) feedback; Play 16 KB alignment or foreground permission flags.
- **Acceptance Criteria:** Zero P0/P1 crashes across 48h internal/TestFlight beta soak; crash-free >= 99.5%; in-app Open Source Licenses screens verified on Android & Apple; all store compliance checklists signed off.
- **Required Tests:** Full automated CI suites + physical device QA sign-off sheet ([TESTING_STRATEGY.md](./TESTING_STRATEGY.md)).
- **Estimated Complexity:** **M**
- **Completion Conditions:** Both `rhyvia-android` and `rhyvia-apple` live at 100% on production `https://rhyvia.app`.
