# Implementation Backlog

**Scope:** Ordered, execution-ready backlog across Shared Backend (`SHARED-*`), Android (`ANDROID-*`), and Apple (`APPLE-*`).  
**Parallel Execution Legend:**
- `[BACKEND-CHANGE]` = Modifies `/srv/antigravity/maimap` or Supabase migrations/Edge Functions.
- `[WAITS-FOR-CONTRACT]` = Requires specific `SHARED-*` contract/migration before live integration (UI/mocks can start earlier).
- `[INDEPENDENT]` = Can run immediately in parallel with zero new backend dependencies.

---

## 1. Shared Backend & Contract Tasks (`maimap` + Supabase)

### `SHARED-001` — DB-Enforced Rate Limiting, `parent_id` Guard & `ON DELETE SET NULL` FKs (`CAP-1` prep, `CAP-2`)
- **Tag:** `[BACKEND-CHANGE]` (Milestone `M0`)
- **Priority:** `P0`
- **Description:** In `202612010001_mobile_readiness.sql`: (1) alter 6 `ON DELETE RESTRICT` FKs (`problem_reports.reporter_id`, `venue_change_requests.submitted_by`, `venue_photos.uploaded_by`, `forum_threads.author_id`, `forum_posts.author_id`, `content_flags.reporter_id`) to nullable `ON DELETE SET NULL` + add `"Deleted User"` null-author fallback in web queries; (2) add PostgreSQL `BEFORE INSERT` rate-limit triggers on `forum_threads` (3/min), `forum_posts` (10/min), `content_flags` (5/min), `problem_reports` (5/min), `venue_change_requests` (5/min), and `venue_photos` (10/min); (3) add `validate_forum_post_parent()` trigger enforcing same-thread, non-hidden `parent_id`.
- **Dependencies:** Explicit M0 Owner Approval.
- **Expected Files / Modules:** `supabase/migrations/202612010001_mobile_readiness.sql`, `lib/types/database.ts`, `tests/supabase/migrations.test.ts`.
- **Acceptance Criteria:** Burst inserts raise `SQLSTATE P0001` (`RATE_LIMITED`); cross-thread or hidden `parent_id` inserts fail; deleting a test `auth.users` row succeeds without `23503` FK error; all 104 existing web tests remain green.
- **Testing Requirements:** SQL migration invariant tests + Supabase Staging verification.
- **Risks:** Web UI components assuming non-null `author_id` / `reporter_id` (audit and add `"Deleted User"` fallback).

### `SHARED-002` — Idempotency Keys (`client_request_id`) on User Submissions (`CAP-3`)
- **Tag:** `[BACKEND-CHANGE]`
- **Priority:** `P1`
- **Description:** Add nullable `client_request_id UUID` column + partial unique index `(submitted_by/author_id, client_request_id) WHERE client_request_id IS NOT NULL` on `problem_reports`, `venue_change_requests`, `forum_threads`, and `forum_posts`.
- **Dependencies:** `SHARED-001` (same migration).
- **Expected Files / Modules:** `supabase/migrations/202612010001_mobile_readiness.sql`, `lib/types/database.ts`.
- **Acceptance Criteria:** Retrying an identical insert with the same `client_request_id` yields conflict/idempotent response without duplicate rows; web inserts omitting the column continue working unchanged.
- **Testing Requirements:** Migration unit tests + duplicate-insert integration check on staging.
- **Risks:** None (additive nullable column).

### `SHARED-003` — Atomic Moderation & Forum Vote RPCs (`CAP-4`)
- **Tag:** `[BACKEND-CHANGE]`
- **Priority:** `P1`
- **Description:** Promote multi-step TypeScript mutations from `actions/forum.ts`, `actions/moderation.ts`, and `actions/songs.ts` into `SECURITY DEFINER` (`SET search_path = public, extensions`) RPCs: `toggle_forum_vote`, `mod_update_problem_report`, `mod_resolve_content_flag`, `mod_upsert_song`, `mod_upsert_game`.
- **Dependencies:** `SHARED-001`.
- **Expected Files / Modules:** `supabase/migrations/202612010001_mobile_readiness.sql`, `tests/supabase/migrations.test.ts`.
- **Acceptance Criteria:** All 5 RPCs enforce `auth.uid()` / `is_moderator()`, check ban status, run atomically, and pass `migrations.test.ts` security assertions.
- **Testing Requirements:** Migration static security tests + staging RPC call tests as anon, user, banned user, and moderator.
- **Risks:** Drift between RPC validation and `lib/validation/schemas.ts`; keep Zod constraints mirrored in SQL `CHECK`/guard clauses.

### `SHARED-004` — App Compatibility & Feature Flags Endpoint (`CAP-5`)
- **Tag:** `[BACKEND-CHANGE]`
- **Priority:** `P1`
- **Description:** Add `public.app_config` table (public read, admin write) and `GET /api/v1/meta` endpoint returning `min_android_version`, `recommended_android_version`, `min_ios_version`, `recommended_ios_version`, `maintenance_mode`, and `feature_flags`.
- **Dependencies:** `SHARED-001`.
- **Expected Files / Modules:** `supabase/migrations/202612010001_mobile_readiness.sql`, `app/api/v1/meta/route.ts`, `tests/api/meta.test.ts`.
- **Acceptance Criteria:** Endpoint responds `< 100ms` with `Cache-Control: public, s-maxage=60`, degrades gracefully if Supabase is unconfigured, and validates output shape.
- **Testing Requirements:** Vitest route handler tests (configured + fallback + headers).
- **Risks:** Misconfigured `min_*_version` accidentally blocking active users (enforce semantic version check and admin-only update).

### `SHARED-005` — In-App Account Deletion & Data Export Edge Functions (`CAP-1`)
- **Tag:** `[BACKEND-CHANGE]`
- **Priority:** `P0` *(App Store & Google Play Blocker)*
- **Description:** Implement Supabase Edge Functions `account-delete` (`POST`) and `account-export` (`GET`) authenticating caller via Supabase JWT, using server-side `service_role` solely inside the Edge Function to delete user Storage objects, anonymize/remove owned rows per privacy spec, delete `auth.users`, and add public `/account/delete` web page.
- **Dependencies:** None (can run in parallel with `SHARED-001`).
- **Expected Files / Modules:** `supabase/functions/account-delete/index.ts`, `supabase/functions/account-export/index.ts`, `app/account/delete/page.tsx`.
- **Acceptance Criteria:** Deleting a test account removes `auth.users`, deletes uploaded `venue-media`/`report-media` files owned by that UID, preserves anonymized community history where specified, and rejects unauthenticated or mismatched-UID calls.
- **Testing Requirements:** Automated Edge Function tests against staging Supabase + negative authz tests.
- **Risks:** Foreign-key cascade surprises on `venue_revisions` or `forum_threads` (verify `ON DELETE SET NULL` vs `CASCADE` in `202611290001_initial_schema.sql` before deploying).

### `SHARED-006` — Canonical `https://rhyvia.app` OAuth Redirects, Universal Links & App Links (`CAP-7`)
- **Tag:** `[BACKEND-CHANGE]` (Milestone `M0`)
- **Priority:** `P0`
- **Description:** Configure Supabase Auth Redirect URL allowlist (`https://rhyvia.app/auth/callback`, `rhyvia://auth/callback`, plus `staging.rhyvia.app` equivalents), host `public/.well-known/apple-app-site-association` & `public/.well-known/assetlinks.json` (templated until final Apple Team ID / Android release SHA-256 are confirmed), exclude `/.well-known/*` in `proxy.ts`, set `application/json` header in `next.config.ts`, and add `/auth/reset-password` recovery page.
- **Dependencies:** `PRE-03` (`rhyvia.app` hosting), `PRE-05` (Supabase Auth redirect config); final signing IDs (`PRE-08`, `PRE-09`) before store launch.
- **Expected Files / Modules:** `public/.well-known/apple-app-site-association`, `public/.well-known/assetlinks.json`, `app/auth/reset-password/page.tsx`, `proxy.ts`, `next.config.ts`.
- **Acceptance Criteria:** `apple-app-site-association` serves `application/json` with HTTP 200 (zero redirects); `assetlinks.json` validates against Digital Asset Links schema; OAuth PKCE returns cleanly to both apps on staging.
- **Testing Requirements:** HTTP header & `proxy.ts` bypass test + physical device Universal Link / App Link test in `M7`.
- **Risks:** `proxy.ts` intercepting `.well-known` requests.

### `SHARED-007a` — v1.0 MVP Notifications Schema, RLS, RPCs & Event Triggers (`CAP-6`, Milestone `M0`)
- **Tag:** `[BACKEND-CHANGE]` (Milestone `M0` — **v1.0 MVP**)
- **Priority:** `P1` *(Promoted to v1.0 MVP)*
- **Description:** Create `202612010002_notifications_v1.sql` defining `notifications`, `notification_preferences`, `device_push_tokens`, and server-only `notification_deliveries` (all RLS-enabled), RPCs (`register_push_token`, `mark_all_notifications_read`, internal `enqueue_notification` with dedupe, 15/hr push cap, <= 5 `@mention` cap), and triggers for the 6 allowlisted MVP events (`forum_reply`, `forum_mention`, `venue_request_approved`, `venue_request_rejected`, `problem_report_updated`, `account_security`) plus token cleanup on `set_user_ban`.
- **Dependencies:** `SHARED-001`, `SHARED-003`.
- **Expected Files / Modules:** `supabase/migrations/202612010002_notifications_v1.sql`, `tests/supabase/migrations.test.ts`.
- **Acceptance Criteria:** Strict per-user RLS on inbox/preferences/tokens; zero client policies on `notification_deliveries`; duplicate `dedupe_key` ignored cleanly; max 10 tokens/user enforced; account switch transfers token cleanly; ban deletes tokens.
- **Testing Requirements:** Static SQL security tests + Supabase Staging RLS & trigger integration tests.
- **Risks:** Trigger recursion or push storms (bounded by `dedupe_key`, hourly push cap, and 5-mention limit).

### `SHARED-007b` — Shared Push Dispatch Edge Function (`dispatch-push`, FCM + APNs, `CAP-6`)
- **Tag:** `[BACKEND-CHANGE]` (Scaffold & dry-run in `M0`; live provider wiring in `M6` — **v1.0 MVP**)
- **Priority:** `P1` *(Promoted to v1.0 MVP)*
- **Description:** Implement `supabase/functions/dispatch-push/index.ts` authenticating internal webhook calls via constant-time `X-Rhyvia-Webhook-Secret`, dispatching queued `notification_deliveries` to FCM HTTP v1 (Android) and APNs HTTP/2 JWT (`sandbox` / `production` per token), applying exponential retry backoff (3 attempts) on `429`/`5xx`, and deleting permanently invalid tokens (`UNREGISTERED` / APNs `410`).
- **Dependencies:** `SHARED-007a`; `PRE-10` (FCM service account) & `PRE-11` (APNs `.p8` key) for live delivery in Staging/Prod.
- **Expected Files / Modules:** `supabase/functions/dispatch-push/index.ts`.
- **Acceptance Criteria:** Unauthenticated requests return `401`; dry-run mode validates payload shaping in M0; live staging tests deliver to physical Android & iPhone/iPad and prune invalid tokens cleanly.
- **Testing Requirements:** Edge Function unit tests (payload, JWT, retry, `410`/`UNREGISTERED` pruning, auth) + staging physical push test.
- **Risks:** APNs sandbox vs. production host mismatch (explicitly driven by `device_push_tokens.environment`).

### `SHARED-008` — Versioned OpenAPI 3.1 Spec, Supabase Contract Catalog & Golden Fixtures (`M0`)
- **Tag:** `[BACKEND-CHANGE]` (Milestone `M0`)
- **Priority:** `P1`
- **Description:** Publish `docs/api/openapi.yaml` (HTTP & Edge Functions), `docs/api/SUPABASE_CONTRACTS.md` (tables, nullable FKs, all 17 RPCs, RLS, Storage, notification contracts, error codes), `docs/api/fixtures/*.json`, and `.github/workflows/ci.yml` in `maimap`.
- **Dependencies:** `SHARED-003`, `SHARED-004`, `SHARED-005`, `SHARED-007a`.
- **Expected Files / Modules:** `docs/api/openapi.yaml`, `docs/api/SUPABASE_CONTRACTS.md`, `docs/api/fixtures/*.json`, `.github/workflows/ci.yml`.
- **Acceptance Criteria:** Passes `redocly lint`; fixtures cover happy path, empty results, validation error, rate limit, optimistic-lock conflict, and notification inbox/preferences; `maimap` PR CI passes.
- **Testing Requirements:** CI OpenAPI lint + breaking-change check (`oasdiff`) + `npm test`.
- **Risks:** Spec drift unless enforced on every PR in `maimap` CI.

---

## 2. Android Application Tasks (`rhyvia-android/`)

### `ANDROID-001` — Repository Scaffold, Gradle Catalog & CI Pipeline
- **Tag:** `[INDEPENDENT]`
- **Priority:** `P0`
- **Description:** Create multi-module Gradle Kotlin DSL repo (`:app`, `:core:model`, `:core:designsystem`, `:core:network`, `:core:database`, `:core:auth`, `:core:testing`, `:feature:*`) with `minSdk = 26`, `targetSdk = 36`, Kotlin 2.2+, Compose BOM, Hilt, ktlint, detekt, and GitHub Actions PR CI including `check_elf_alignment.sh` (16 KB ELF + 4-ABI check).
- **Dependencies:** None.
- **Expected Files / Modules:** `settings.gradle.kts`, `gradle/libs.versions.toml`, `app/build.gradle.kts`, `.github/workflows/android-pr.yml`, `scripts/check_elf_alignment.sh`.
- **Acceptance Criteria:** `./gradlew ktlintCheck detekt lintDebug testDebugUnitTest assembleDebug` passes on clean Linux runner; ELF script validates 16 KB alignment.
- **Testing Requirements:** CI smoke test + empty placeholder unit test passing.
- **Risks:** Transitive dependencies pulling unwanted native `.so` files (enforced by CI `.so` allowlist check).

### `ANDROID-002` — Daylight & Night Design System & Adaptive Navigation Shell
- **Tag:** `[INDEPENDENT]`
- **Priority:** `P0`
- **Description:** Implement `DESIGN.md` Daylight & Night Editorial Cartography tokens in Material 3 (`:core:designsystem`), bundle `Bricolage Grotesque`, `Public Sans`, and `JetBrains Mono`, build non-color-only status pills, and wire adaptive navigation (`NavigationBar` on Compact phone, `NavigationRail` + `ListDetailPaneScaffold` on Medium/Expanded tablets) with type-safe Navigation Compose.
- **Dependencies:** `ANDROID-001`.
- **Expected Files / Modules:** `:core:designsystem/theme/*`, `:core:designsystem/components/*`, `:app/navigation/*`.
- **Acceptance Criteria:** All 4 root tabs (Map, Games, Songs, Community) + Profile entry render in Daylight & Night with >= 4.5:1 text contrast and 48dp minimum touch targets.
- **Testing Requirements:** Compose UI tests for Compact & Expanded window classes + 200% font scale check.
- **Risks:** Edge-to-edge system bar overlaps on Android 15/16 (test with `enableEdgeToEdge()` and `WindowInsets`).

### `ANDROID-003` — Network Layer, Room Database & Version Compatibility Gate
- **Tag:** `[WAITS-FOR-CONTRACT]` (`SHARED-004`, `SHARED-008` for live `/api/v1/meta`; scaffolding `[INDEPENDENT]`)
- **Priority:** `P0`
- **Description:** Configure `supabase-kt:3.9.0` with Ktor `OkHttp` engine, `kotlinx.serialization`, retry/backoff interceptors, Room DB schema (OS SQLite, zero native `.so`) for catalog/venue caches, and startup `/api/v1/meta` soft/hard update gate.
- **Dependencies:** `ANDROID-001`, `SHARED-004`.
- **Expected Files / Modules:** `:core:network/*`, `:core:database/*`, `:feature:startup/*`.
- **Acceptance Criteria:** Offline network calls return typed domain errors cleanly; version gate renders soft banner and hard-update blocker on mocked payloads.
- **Testing Requirements:** MockEngine Ktor contract tests against `docs/api/fixtures/*.json`, Room DAO unit tests.
- **Risks:** Ktor timeout/cancellation leaks if not bound to structured coroutine scopes.

### `ANDROID-004` — Authentication, Secure Token Storage (DataStore + Tink) & Deep Links
- **Tag:** `[WAITS-FOR-CONTRACT]` (`SHARED-006` for live OAuth callbacks)
- **Priority:** `P0`
- **Description:** Implement Supabase Auth email/password, Discord & Google OAuth PKCE via Chrome Custom Tabs, password reset, guest mode, and encrypted session persistence using **Jetpack DataStore + Google Tink (`tink-android`)** backed by Android Keystore (explicitly avoiding deprecated `security-crypto`).
- **Dependencies:** `ANDROID-002`, `ANDROID-003`, `SHARED-006`.
- **Expected Files / Modules:** `:core:auth/*`, `:feature:auth/*`, `AndroidManifest.xml` (App Links + `rhyvia://auth/callback`).
- **Acceptance Criteria:** Session persists encrypted across process death; expired access tokens auto-refresh; logout wipes encrypted tokens; zero tokens appear in Logcat or backup (`allowBackup="false"` / `dataExtractionRules`).
- **Testing Requirements:** Auth state machine unit tests, Tink encryption round-trip test, deep-link URI parser tests.
- **Risks:** Keystore corruption on select Android 8–9 OEM devices (include graceful Keyset reset -> clean re-login recovery, never crash loop).

### `ANDROID-005` — Rhythm-Game Directory (`:feature:games`)
- **Tag:** `[INDEPENDENT]` (uses existing `games` table & counts)
- **Priority:** `P1`
- **Description:** Build Games Directory grid/list, search/genre filters, Game Detail (linked venues + songs shortcuts), Room read-through cache, and tablet 2-pane `ListDetailPaneScaffold`.
- **Dependencies:** `ANDROID-002`, `ANDROID-003`.
- **Expected Files / Modules:** `:feature:games/*`, `:core:database/dao/GameDao.kt`.
- **Acceptance Criteria:** Loads 14+ canonical games smoothly, serves cached data offline with freshness indicator, and deep-links cleanly to filtered Songs/Map views.
- **Testing Requirements:** ViewModel UDF tests, offline cache fallback test, Compose list/detail UI test.
- **Risks:** Low.

### `ANDROID-006` — Song & Chart Database + YouTube Search (`:feature:songs`)
- **Tag:** `[INDEPENDENT]` (uses existing `search_songs` RPC)
- **Priority:** `P1`
- **Description:** Implement debounced search, game/difficulty/level/sort filters, paginated `search_songs` RPC client, Song Detail with chart cards, Room cache for recent songs, and 1-tap external YouTube gameplay search matching `lib/songs/youtube.ts`.
- **Dependencies:** `ANDROID-003`, `ANDROID-005`.
- **Expected Files / Modules:** `:feature:songs/*`, `:core:model/YoutubeQueryBuilder.kt`.
- **Acceptance Criteria:** CJK + ASCII search, pagination, and level filters match web behavior; offline mode displays cached songs cleanly.
- **Testing Requirements:** YouTube URL builder parity unit tests, pagination/debounce cancellation tests, Compose filter UI tests.
- **Risks:** Rapid typing triggering out-of-order responses (use `flatMapLatest` cancellation).

### `ANDROID-007` — MapLibre Native OpenGL Map, Clustering & Discovery (`:feature:map`)
- **Tag:** `[INDEPENDENT]` (uses existing spatial RPCs & `/api/geocode`)
- **Priority:** `P0`
- **Description:** Integrate `org.maplibre.gl:android-sdk-opengl:13.7.1` loading OpenFreeMap `liberty`/`dark` styles, debounced `get_venues_in_bounds` + `search_nearby_venues`, pin clustering, manual search via `GET /api/geocode`, optional foreground GPS (`ACCESS_COARSE_LOCATION` / `ACCESS_FINE_LOCATION` only), phone bottom sheet, and tablet split list+map layout.
- **Dependencies:** `ANDROID-002`, `ANDROID-003`, `ANDROID-005`.
- **Expected Files / Modules:** `:feature:map/*`.
- **Acceptance Criteria:** Smooth pan/zoom, Daylight/Night map style sync, graceful denied-GPS fallback, antimeridian bounds safety, zero MapView lifecycle leaks across rotation/backgrounding.
- **Testing Requirements:** Bounds/antimeridian unit tests, geocode debounce tests, permission-denied Compose UI test, 16 KB ELF + 32-bit `armeabi-v7a` device smoke test.
- **Risks:** OpenGL context loss on older `armeabi-v7a` GPUs (strictly forward Compose `LifecycleEventEffect` to `MapView` `onStart`/`onResume`/`onPause`/`onStop`/`onDestroy`).

### `ANDROID-008` — Venue Detail, Cabinet Confirm & Revision History (`:feature:venue`)
- **Tag:** `[INDEPENDENT]` (uses existing `venues`, `venue_cabinets`, `venue_photos`, `venue_revisions`, `confirm_cabinet_working`)
- **Priority:** `P0`
- **Description:** Build Venue Detail view with cabinet cards, 1-tap `confirm_cabinet_working` optimistic update, Coil 3 photo gallery with full-screen zoom, external Google Maps directions intent, and chronological `venue_revisions` timeline.
- **Dependencies:** `ANDROID-004`, `ANDROID-007`.
- **Expected Files / Modules:** `:feature:venue/*`, `:core:database/dao/VenueDao.kt`.
- **Acceptance Criteria:** Guest users can view everything and get an inline sign-in prompt on write actions; recently opened venues remain readable offline.
- **Testing Requirements:** Optimistic update rollback unit test, offline venue detail test, accessibility TalkBack semantics test.
- **Risks:** Stale cabinet status after backgrounding (refresh on resume with ETag/timestamp check).

### `ANDROID-009` — Venue Photo Upload & Problem Report with Photo/Video (`:feature:venue`)
- **Tag:** `[WAITS-FOR-CONTRACT]` (`SHARED-001`, `SHARED-002` for rate limits & `client_request_id`)
- **Priority:** `P1`
- **Description:** Implement Android Photo Picker / Camera capture -> JPEG/WebP resize + EXIF GPS strip (`<= 8 MB`) -> upload to `venue-media` + `venue_photos` insert; and Problem Report sheet with optional photo (`<= 8 MB`) or video (`<= 25 MB` MP4/WebM/MOV) upload to `report-media` + idempotent `problem_reports` insert.
- **Dependencies:** `ANDROID-008`, `SHARED-001`, `SHARED-002`.
- **Expected Files / Modules:** `:feature:venue/media/*`, `:feature:venue/report/*`.
- **Acceptance Criteria:** EXIF GPS stripped before upload; > 25 MB videos rejected pre-upload; upload progress & retry with identical `client_request_id` prevent duplicate reports.
- **Testing Requirements:** EXIF-stripping unit test, MIME/size validator unit tests, mocked Storage failure cleanup test.
- **Risks:** Scoped Storage URI permission expiry across configuration changes (copy/stream safely in ViewModel/repository scope).

### `ANDROID-010` — Audited Venue Proposals (New Venue & Propose Edit)
- **Tag:** `[WAITS-FOR-CONTRACT]` (`SHARED-002`)
- **Priority:** `P1`
- **Description:** Build New Venue submission wizard (interactive MapLibre pin placement + initial cabinets) and Propose Venue Edit form capturing `base_revision_id`, submitting to `venue_change_requests` with `client_request_id`.
- **Dependencies:** `ANDROID-007`, `ANDROID-008`, `SHARED-002`.
- **Expected Files / Modules:** `:feature:venue/proposal/*`.
- **Acceptance Criteria:** Validates required fields client-side matching `lib/validation/schemas.ts`; preserves form draft across screen rotation.
- **Testing Requirements:** Form validation unit tests, payload serialization contract tests.
- **Risks:** Duplicate venue submissions (prompt with nearby existing venues before submit).

### `ANDROID-011` — Community Forum & Safe Native Markdown Renderer (`:feature:forum`)
- **Tag:** `[WAITS-FOR-CONTRACT]` (`SHARED-001`, `SHARED-002`, `SHARED-003`)
- **Priority:** `P1`
- **Description:** Build Forum categories, filterable threads (by category, game, venue), nested replies, pure-Kotlin Compose `AnnotatedString` Markdown renderer (strict allowlist matching `lib/markdown/sanitize.ts`, zero WebView), `toggle_forum_vote`, create thread/reply with `client_request_id`, and `content_flags` reporting.
- **Dependencies:** `ANDROID-004`, `SHARED-001`, `SHARED-002`, `SHARED-003`.
- **Expected Files / Modules:** `:feature:forum/*`, `:core:designsystem/markdown/SafeMarkdownText.kt`.
- **Acceptance Criteria:** All XSS/injection Markdown vectors render safely as plain text; DB rate-limit errors display clear countdown without clearing draft input.
- **Testing Requirements:** Adversarial Markdown test suite (parity with web `sanitize.test.ts`), vote toggle optimistic UI tests.
- **Risks:** Deeply nested reply trees causing layout depth issues (cap visual indentation at 3 levels).

### `ANDROID-012` — Profile, Settings & In-App Account Deletion / Export (`:feature:profile`)
- **Tag:** `[WAITS-FOR-CONTRACT]` (`SHARED-005`)
- **Priority:** `P0` *(Play Store Blocker)*
- **Description:** Build 4-section Profile (Personal Info + Theme switcher, Security + Password Reset, Linked OAuth Services, Published Content) plus in-app **Export Data** (`account-export` -> Android Share Sheet) and **Delete Account** (`account-delete` -> wipe Room + Tink DataStore -> guest state).
- **Dependencies:** `ANDROID-004`, `SHARED-005`.
- **Expected Files / Modules:** `:feature:profile/*`.
- **Acceptance Criteria:** Account deletion requires explicit confirmation, succeeds end-to-end, wipes all local user data, and redirects to guest browsing.
- **Testing Requirements:** Account deletion local-wipe integration test, profile edit validation tests.
- **Risks:** Partial local cleanup leaving stale cached private data (explicitly clear Room tables + DataStore + Coil disk cache on delete/logout).

### `ANDROID-013` — v1.0 MVP Notifications Center, Preferences & FCM Push (`:feature:notifications`, Milestone `M6`)
- **Tag:** `[WAITS-FOR-CONTRACT]` (`SHARED-007a`, `SHARED-007b`)
- **Priority:** `P1` *(Promoted to v1.0 MVP)*
- **Description:** Build Notification Center (cursor pagination, unread badge, `mark_all_notifications_read`), granular Notification Preferences screen, contextual Android 13+ `POST_NOTIFICATIONS` permission prompt, notification channels (`forum`, `venues`, `security`), and `FirebaseMessagingService` behind `:core:push` `PushProvider` calling `register_push_token` and deleting the token before sign-out.
- **Dependencies:** `ANDROID-004`, `SHARED-007a`, `SHARED-007b`, `PRE-10` (FCM staging project).
- **Expected Files / Modules:** `:feature:notifications/*`, `:core:push/*`.
- **Acceptance Criteria:** Deep-links (`https://rhyvia.app/...`) open exact target thread/venue from foreground, background, and cold start; logout immediately deletes token from `device_push_tokens`; core app runs with zero crashes on devices without Play Services.
- **Testing Requirements:** Deep-link allowlist parser tests, logout token-cleanup unit test, preference sync tests, **physical Android staging push test**.
- **Risks:** Firebase dependency bloat or Play Services assumptions (isolate FCM behind `:core:push` interface; zero native `.so`).

### `ANDROID-014` — Role-Gated Moderation Console (`:feature:moderation`, Milestone M6)
- **Tag:** `[WAITS-FOR-CONTRACT]` (`SHARED-003`)
- **Priority:** `P2`
- **Description:** Build moderator/admin-only screens (Venue Change Request Diff Queue, Problem Reports with Coil image viewer + Media3 ExoPlayer video playback, Content Flags Queue, Song/Game upsert + JSON document picker import).
- **Dependencies:** `ANDROID-008`, `ANDROID-011`, `SHARED-003`.
- **Expected Files / Modules:** `:feature:moderation/*`.
- **Acceptance Criteria:** Hidden for non-moderator roles; handles optimistic-lock `CONFLICT` on concurrent venue approvals gracefully; plays `report-media` videos smoothly with pause-on-background.
- **Testing Requirements:** Role-gating unit tests, diff calculation tests, optimistic-lock conflict UI test.
- **Risks:** ExoPlayer surface leaks in LazyColumn (bind player strictly to detail/modal sheet, never auto-play inside scrolling lists).

### `ANDROID-015` — Release Signing, Play Console Pipeline & ABI Split Verification
- **Tag:** `[INDEPENDENT]` (final upload waits for Play Console account)
- **Priority:** `P0` *(Release Blocker)*
- **Description:** Configure R8 shrinking + keep rules, release `signingConfigs` via env vars, `.github/workflows/android-release.yml` producing signed AAB (`arm64-v8a` + `armeabi-v7a`) + split APKs + mapping/debug symbols, and automated `check_elf_alignment.sh` gate.
- **Dependencies:** `ANDROID-001`..`ANDROID-012`.
- **Expected Files / Modules:** `app/proguard-rules.pro`, `.github/workflows/android-release.yml`.
- **Acceptance Criteria:** Signed release AAB passes Play 16 KB alignment check and launches cleanly without `ClassNotFoundException` or serialization crashes.
- **Testing Requirements:** R8 release smoke test on 32-bit `armeabi-v7a` and 64-bit `arm64-v8a` devices.
- **Risks:** R8 stripping `kotlinx.serialization` serializers or MapLibre JNI classes.

### `ANDROID-016` — Hardware Matrix QA, A11y Audit & Staged Play Rollout
- **Tag:** `[INDEPENDENT]`
- **Priority:** `P0` *(Release Blocker)*
- **Description:** Execute physical hardware matrix (32-bit `armeabi-v7a` Android 8–11, 64-bit `arm64-v8a` Android 14–16, Android tablet), TalkBack + 200% font scale audit, LeakCanary/Macrobenchmark profiling, Play Data Safety form, and staged Play rollout (10% -> 100%).
- **Dependencies:** `ANDROID-015`.
- **Expected Files / Modules:** `docs/release/android-qa-signoff.md`.
- **Acceptance Criteria:** Zero P0/P1 defects; crash-free >= 99.5% across beta soak.
- **Testing Requirements:** Full manual + automated release checklist from `TESTING_STRATEGY.md`.
- **Risks:** OEM-specific camera/WebView/Custom Tabs quirks on low-RAM 32-bit devices.

---

## 3. Apple Application Tasks (`rhyvia-apple/`)

### `APPLE-001` — Xcode Project, Swift 6 Packages, Privacy Manifest & macOS CI
- **Tag:** `[INDEPENDENT]`
- **Priority:** `P0`
- **Description:** Create Swift 6 strict-concurrency Xcode project (`iOS 17.0+` / `iPadOS 17.0+`) with local Swift Packages (`RhyviaCore`, `RhyviaDesignSystem`, `RhyviaNetworking`, `RhyviaAuth`, `RhyviaPersistence`, `RhyviaFeatures`), locked `Package.resolved`, `PrivacyInfo.xcprivacy`, SwiftLint, and `.github/workflows/apple-pr.yml` on `macos-15` (iPhone + iPad simulators).
- **Dependencies:** None (requires macOS or `macos-15` CI runner to compile/test).
- **Expected Files / Modules:** `Rhyvia.xcodeproj`, `Packages/*`, `Rhyvia/PrivacyInfo.xcprivacy`, `.github/workflows/apple-pr.yml`.
- **Acceptance Criteria:** Compiles cleanly with `SWIFT_STRICT_CONCURRENCY = complete` and passes iPhone + iPad simulator tests on `macos-15`.
- **Testing Requirements:** Swift Testing baseline suite on iPhone & iPad simulators.
- **Risks:** Linux host cannot compile locally — every PR must pass `macos-15` CI before merge.

### `APPLE-002` — Daylight & Night Design System & Adaptive iPhone/iPad Shell
- **Tag:** `[INDEPENDENT]`
- **Priority:** `P0`
- **Description:** Translate `DESIGN.md` tokens into SwiftUI Asset Catalog semantic colors + Dynamic Type font wrappers (`Bricolage Grotesque`, `Public Sans`, `JetBrains Mono`), non-color-only status badges, and adaptive shell (`TabView` on compact iPhone; `NavigationSplitView` sidebar + master-detail + keyboard shortcuts on iPad).
- **Dependencies:** `APPLE-001`.
- **Expected Files / Modules:** `Packages/RhyviaDesignSystem/*`, `Rhyvia/App/RootNavigationView.swift`.
- **Acceptance Criteria:** All root destinations adapt seamlessly between iPhone portrait/landscape, iPad full-screen, and iPad Slide Over/Split View; passes Dynamic Type Accessibility XXL without clipped text.
- **Testing Requirements:** SwiftUI preview/snapshot tests + iPhone & iPad XCUITest navigation smoke tests.
- **Risks:** iPad `NavigationSplitView` column visibility state desync on rotation (drive selection via single `@Observable` router).

### `APPLE-003` — Networking (`supabase-swift`), SwiftData Cache & Version Gate
- **Tag:** `[WAITS-FOR-CONTRACT]` (`SHARED-004`, `SHARED-008` for live `/api/v1/meta`; scaffolding `[INDEPENDENT]`)
- **Priority:** `P0`
- **Description:** Wire `supabase-swift:2.55.8` + `URLSession` client, `Sendable` `Codable` DTOs, `SwiftData` `@ModelActor` cache for games/songs/recent venues, and startup `/api/v1/meta` version-compatibility gate.
- **Dependencies:** `APPLE-001`, `SHARED-004`.
- **Expected Files / Modules:** `Packages/RhyviaNetworking/*`, `Packages/RhyviaPersistence/*`.
- **Acceptance Criteria:** Zero Swift 6 actor-isolation warnings; offline errors map to typed `AppError`; contract fixtures decode identically to Android.
- **Testing Requirements:** Swift Testing DTO decoding tests against `docs/api/fixtures/*.json`, in-memory `ModelContainer` cache tests.
- **Risks:** `SwiftData` model context threading mistakes (enforce all persistence writes inside `@ModelActor`).

### `APPLE-004` — Authentication, Keychain Session Storage & Universal Links
- **Tag:** `[WAITS-FOR-CONTRACT]` (`SHARED-006`)
- **Priority:** `P0`
- **Description:** Implement Supabase Auth email/password, Discord & Google OAuth PKCE via `ASWebAuthenticationSession`, password reset, guest mode, and Apple Keychain (`kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`) custom `AuthLocalStorage`.
- **Dependencies:** `APPLE-002`, `APPLE-003`, `SHARED-006`.
- **Expected Files / Modules:** `Packages/RhyviaAuth/*`, `Rhyvia/Rhyvia.entitlements` (Associated Domains).
- **Acceptance Criteria:** Tokens never touch `UserDefaults` or iCloud Keychain sync; session restores cleanly on relaunch; expired tokens auto-refresh; logout wipes Keychain.
- **Testing Requirements:** Keychain storage wrapper tests, Auth coordinator state tests, Universal Link & `rhyvia://` callback parser tests.
- **Risks:** `ASWebAuthenticationSession` presentation anchor missing on iPad multi-window scenes (resolve active `UIWindowScene`).

### `APPLE-005` — Rhythm-Game Directory (`GamesFeature`)
- **Tag:** `[INDEPENDENT]`
- **Priority:** `P1`
- **Description:** Build Games Directory (`LazyVGrid`/list), search/genre filter, Game Detail, SwiftData read-through cache, and iPad `NavigationSplitView` detail pane.
- **Dependencies:** `APPLE-002`, `APPLE-003`.
- **Expected Files / Modules:** `Packages/RhyviaFeatures/Sources/GamesFeature/*`.
- **Acceptance Criteria:** Displays 14+ canonical games online and offline; navigates to pre-filtered Songs and Map screens.
- **Testing Requirements:** `@Observable` ViewModel unit tests + offline cache test.
- **Risks:** Low.

### `APPLE-006` — Song & Chart Database + YouTube Search (`SongsFeature`)
- **Tag:** `[INDEPENDENT]`
- **Priority:** `P1`
- **Description:** Implement `search_songs` RPC search with debounced Swift Concurrency task cancellation, game/difficulty/level/sort filters, pagination, Song Detail chart list, SwiftData cache, and 1-tap YouTube gameplay search matching `lib/songs/youtube.ts`.
- **Dependencies:** `APPLE-003`, `APPLE-005`.
- **Expected Files / Modules:** `Packages/RhyviaFeatures/Sources/SongsFeature/*`.
- **Acceptance Criteria:** Identical search/filter/sort semantics to web & Android; offline cached songs remain inspectable.
- **Testing Requirements:** YouTube query parity unit tests, structured-concurrency cancellation tests, iPhone/iPad UI tests.
- **Risks:** SwiftUI `.searchable` debounce leaks (use `.task(id: query)` with `Task.sleep` cancellation).

### `APPLE-007` — MapLibre Native iOS Map, CoreLocation & Discovery (`MapFeature`)
- **Tag:** `[INDEPENDENT]`
- **Priority:** `P0`
- **Description:** Wrap MapLibre Native iOS `7.0.0` (`MLNMapView` via `UIViewRepresentable` + `Coordinator`) loading OpenFreeMap `liberty`/`dark` styles, debounced `get_venues_in_bounds` + `search_nearby_venues`, clustering, manual search via `GET /api/geocode`, optional `When In Use` CoreLocation, iPhone detent `.sheet`, and iPad side-by-side list + map layout.
- **Dependencies:** `APPLE-002`, `APPLE-003`, `APPLE-005`.
- **Expected Files / Modules:** `Packages/RhyviaFeatures/Sources/MapFeature/*`.
- **Acceptance Criteria:** Zero SwiftUI `updateUIView` camera-feedback loops; smooth clustering; Daylight/Night style swap preserves viewport; full manual search works when location is denied.
- **Testing Requirements:** Bounds/antimeridian unit tests, CoreLocation denied-state tests, iPhone + iPad simulator map lifecycle tests.
- **Risks:** `UIViewRepresentable` delegate retain cycles or re-applying style on unrelated state updates (diff style URL strictly in `Coordinator`).

### `APPLE-008` — Venue Detail, Cabinet Confirm & Revision History (`VenueFeature`)
- **Tag:** `[INDEPENDENT]`
- **Priority:** `P0`
- **Description:** Build Venue Detail screen, cabinet status list with 1-tap `confirm_cabinet_working`, Kingfisher photo gallery with full-screen pinch-to-zoom, Apple Maps / Google Maps external directions chooser, and `venue_revisions` timeline.
- **Dependencies:** `APPLE-004`, `APPLE-007`.
- **Expected Files / Modules:** `Packages/RhyviaFeatures/Sources/VenueFeature/*`.
- **Acceptance Criteria:** Guest users browse freely and get clean auth sheet on writes; recent venues remain readable offline; VoiceOver reads cabinet status & counts cleanly.
- **Testing Requirements:** Optimistic confirm rollback unit tests, VoiceOver accessibility label checks.
- **Risks:** Low.

### `APPLE-009` — Venue Photo Upload & Problem Report with Photo/Video (`VenueFeature`)
- **Tag:** `[WAITS-FOR-CONTRACT]` (`SHARED-001`, `SHARED-002`)
- **Priority:** `P1`
- **Description:** Implement `PhotosPicker` / camera capture -> JPEG/HEIC-to-JPEG compression + `CGImageDestination` EXIF GPS strip (`<= 8 MB`) -> `venue-media` upload + `venue_photos` insert; Problem Report sheet with optional photo (`<= 8 MB`) or video (`<= 25 MB` MP4/MOV) upload to `report-media` + idempotent `problem_reports` insert.
- **Dependencies:** `APPLE-008`, `SHARED-001`, `SHARED-002`.
- **Expected Files / Modules:** `Packages/RhyviaFeatures/Sources/VenueFeature/Media/*`, `Report/*`.
- **Acceptance Criteria:** EXIF GPS removed prior to upload; HEIC transcoded safely to JPEG/WebP; > 25 MB videos rejected pre-upload; idempotent retries prevent duplicates.
- **Testing Requirements:** EXIF GPS strip verification unit test, size/MIME validator tests, mocked Storage failure rollback tests.
- **Risks:** HEIC/ProRAW or 4K60 MOV sizes exceeding 25 MB (run client-side `AVAssetExportSession` preset check or prompt before upload).

### `APPLE-010` — Audited Venue Proposals (New Venue & Propose Edit)
- **Tag:** `[WAITS-FOR-CONTRACT]` (`SHARED-002`)
- **Priority:** `P1`
- **Description:** Build New Venue proposal flow (with MapLibre pin picker) and Propose Venue Edit capturing `base_revision_id`, submitting to `venue_change_requests` with `client_request_id`.
- **Dependencies:** `APPLE-007`, `APPLE-008`, `SHARED-002`.
- **Expected Files / Modules:** `Packages/RhyviaFeatures/Sources/VenueFeature/Proposals/*`.
- **Acceptance Criteria:** Client validation mirrors `lib/validation/schemas.ts`; nearby duplicate check alerts user before creating redundant venues.
- **Testing Requirements:** Form validation and payload serialization tests.
- **Risks:** Low.

### `APPLE-011` — Community Forum & Safe Native Markdown Renderer (`ForumFeature`)
- **Tag:** `[WAITS-FOR-CONTRACT]` (`SHARED-001`, `SHARED-002`, `SHARED-003`)
- **Priority:** `P1`
- **Description:** Build Forum categories, thread filtering/search, nested replies, safe native SwiftUI `AttributedString` / `swift-markdown` renderer (strict allowlist matching `lib/markdown/sanitize.ts`, zero `WKWebView`), `toggle_forum_vote`, create thread/reply with `client_request_id`, and `content_flags` reporting.
- **Dependencies:** `APPLE-004`, `SHARED-001`, `SHARED-002`, `SHARED-003`.
- **Expected Files / Modules:** `Packages/RhyviaFeatures/Sources/ForumFeature/*`, `Packages/RhyviaDesignSystem/Sources/SafeMarkdownView.swift`.
- **Acceptance Criteria:** Malicious Markdown/HTML/scheme links render inertly; rate-limit errors preserve draft text and show retry message.
- **Testing Requirements:** Adversarial Markdown test suite (parity with web `sanitize.test.ts`), vote toggle unit tests.
- **Risks:** SwiftUI `AttributedString(markdown:)` unexpectedly opening non-http(s) URLs (explicitly validate URL scheme allowlist `http`/`https` on every link attribute).

### `APPLE-012` — Profile, Settings & In-App Account Deletion / Export (`ProfileFeature`)
- **Tag:** `[WAITS-FOR-CONTRACT]` (`SHARED-005`)
- **Priority:** `P0` *(App Store Guideline 5.1.1(v) Blocker)*
- **Description:** Build 4-section Profile (Personal Info + Theme switcher, Security + Password Reset, Linked Services, Published Content) plus in-app **Export My Data** (`account-export` -> `ShareLink`) and **Delete Account** (`account-delete` -> wipe SwiftData + Keychain + Kingfisher cache -> guest state).
- **Dependencies:** `APPLE-004`, `SHARED-005`.
- **Expected Files / Modules:** `Packages/RhyviaFeatures/Sources/ProfileFeature/*`.
- **Acceptance Criteria:** Deletion flow works completely in-app without requiring email/support tickets, wipes all local user data, and returns cleanly to guest mode.
- **Testing Requirements:** Local data-wipe unit/integration tests, profile edit validation tests.
- **Risks:** App Store rejection if deletion button is hidden or requires leaving the app.

### `APPLE-013` — v1.0 MVP Notifications Center, Preferences & APNs Push (`NotificationsFeature`, Milestone `M6`)
- **Tag:** `[WAITS-FOR-CONTRACT]` (`SHARED-007a`, `SHARED-007b`)
- **Priority:** `P1` *(Promoted to v1.0 MVP)*
- **Description:** Build Notification Center (cursor pagination, unread badge, `mark_all_notifications_read`), Notification Preferences screen, contextual `UNUserNotificationCenter` permission prompt, APNs token hex-encoding + `register_push_token` (tagging `sandbox` vs. `production` by build config), token deletion prior to sign-out, and `https://rhyvia.app/...` deep-link routing on iPhone & iPad `NavigationSplitView`.
- **Dependencies:** `APPLE-004`, `SHARED-007a`, `SHARED-007b`, `PRE-09` (Apple Dev Push capability), `PRE-11` (APNs `.p8`), `PRE-14` (physical iPhone/iPad).
- **Expected Files / Modules:** `Packages/RhyviaFeatures/Sources/NotificationsFeature/*`, `Rhyvia/App/PushNotificationDelegate.swift`.
- **Acceptance Criteria:** Tapping push opens exact venue/thread from foreground, background, and cold start on iPhone and iPad; sign-out deletes APNs token immediately; denied OS permission still leaves in-app inbox fully functional.
- **Testing Requirements:** APNs token encoder & deep-link allowlist tests, logout cleanup tests, **physical iPhone/iPad staging APNs delivery test**.
- **Risks:** APNs sandbox vs. production environment mismatch (driven strictly by `.xcconfig` `APNS_ENVIRONMENT`).

### `APPLE-014` — Role-Gated Moderation Console (`ModerationFeature`, Milestone M6)
- **Tag:** `[WAITS-FOR-CONTRACT]` (`SHARED-003`)
- **Priority:** `P2`
- **Description:** Build moderator/admin-only screens (Venue Change Request Diff Queue — ideal on iPad multi-column, Problem Reports with inline photo + `AVPlayer` video playback, Content Flags Queue, Song/Game upsert + `fileImporter` JSON import).
- **Dependencies:** `APPLE-008`, `APPLE-011`, `SHARED-003`.
- **Expected Files / Modules:** `Packages/RhyviaFeatures/Sources/ModerationFeature/*`.
- **Acceptance Criteria:** Completely hidden for non-moderators; handles optimistic-lock `CONFLICT` clearly; `AVPlayer` stops cleanly on sheet dismiss.
- **Testing Requirements:** Role-gating unit tests, diff engine tests, conflict handling tests.
- **Risks:** Low.

### `APPLE-015` — Archive Signing, TestFlight Pipeline & App Privacy Manifest
- **Tag:** `[INDEPENDENT]` (final upload waits for Apple Developer account)
- **Priority:** `P0` *(Release Blocker)*
- **Description:** Configure `.github/workflows/apple-release.yml` on `macos-15` (ephemeral keychain, App Store Connect API `.p8`, `xcodebuild archive`, `exportArchive`, dSYM upload, TestFlight distribution), complete `PrivacyInfo.xcprivacy`, and prepare App Store metadata & reviewer notes.
- **Dependencies:** `APPLE-001`..`APPLE-012`.
- **Expected Files / Modules:** `.github/workflows/apple-release.yml`, `ExportOptions.plist`, `Rhyvia/PrivacyInfo.xcprivacy`.
- **Acceptance Criteria:** Release archive validates cleanly with zero missing usage strings or privacy manifest warnings and uploads to TestFlight Internal.
- **Testing Requirements:** Signed archive validation on `macos-15` CI.
- **Risks:** Provisioning profile / Associated Domains entitlement mismatches.

### `APPLE-016` — Physical iPhone & iPad QA, VoiceOver Audit & Phased App Store Release
- **Tag:** `[INDEPENDENT]`
- **Priority:** `P0` *(Release Blocker)*
- **Description:** Verify on physical iPhones (iOS 17 + latest iOS) and physical iPad (Split View, Slide Over, keyboard, pointer), run VoiceOver + Dynamic Type XXL + Instruments memory/launch profiling, complete App Store review package, and launch 7-day Phased Release.
- **Dependencies:** `APPLE-015`.
- **Expected Files / Modules:** `docs/release/apple-qa-signoff.md`.
- **Acceptance Criteria:** Zero P0/P1 issues across TestFlight soak; crash-free >= 99.5%; passes App Review on first submission.
- **Testing Requirements:** Full manual + automated release checklist from `TESTING_STRATEGY.md`.
- **Risks:** App Review Guideline 1.2 (UGC safety) or 5.1.1(v) (Account Deletion) scrutiny — provide clear reviewer test credentials and document moderation + reporting flows in App Review Notes.
