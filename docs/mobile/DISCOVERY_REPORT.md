# Phase 1 — Discovery Report

**Inspected Repository:** `/srv/antigravity/maimap` (branch `main`, commit `76ce9fc`)  
**Inspection Date:** 2026-12-01  
**Confidence Tagging:** `[VERIFIED]` = observed directly in repo or host environment; `[EXTERNAL]` = verified from current official documentation; `[ASSUMPTION]` = conservative default where not yet decided.

---

## 1. What Can Be Reused Immediately

1. **PostgreSQL + PostGIS Schema & Row-Level Security (`supabase/migrations/202611290001`–`202611300001`) `[VERIFIED]`**
   - All **15 tables** (`profiles`, `games`, `venues`, `venue_cabinets`, `venue_photos`, `problem_reports`, `venue_change_requests`, `venue_revisions`, `forum_categories`, `forum_threads`, `forum_posts`, `forum_votes`, `content_flags`, `songs`, `song_charts`) have RLS enabled, strict column-immutability triggers (`guard_*`), and zero reliance on `service_role` in application code.
   - Because authorization lives in PostgreSQL RLS + `SECURITY DEFINER` RPCs rather than Next.js-only middleware, both Android and Apple can reuse the exact same database security boundary via official Supabase SDKs (`supabase-kt`, `supabase-swift`).
2. **10 Hardened `SECURITY DEFINER` RPCs (`supabase/migrations/202611290003_rls_and_rpcs.sql`) `[VERIFIED]`**
   - Spatial discovery: `search_nearby_venues`, `get_venues_in_bounds` (handles antimeridian wrapping).
   - Player & moderation workflows: `confirm_cabinet_working`, `approve_venue_change_request` (with `base_revision_id` optimistic locking), `reject_venue_change_request`, `mod_update_venue`, `set_venue_verified`, `revert_venue_revision`, `set_user_ban`.
   - Song & chart search: `search_songs` (full-text + `pg_trgm` fuzzy + level range + sorting + pagination).
3. **Supabase Auth & Storage Buckets `[VERIFIED]`**
   - Email/password + Discord & Google OAuth via Supabase Auth.
   - `venue-media` (images ≤ 8 MB) and `report-media` (images ≤ 8 MB, MP4/WebM/MOV videos ≤ 25 MB) buckets with user-folder Storage RLS (`(storage.foldername(name))[1] = auth.uid()::text`). Direct client-to-Storage upload works identically on Android and Apple.
4. **4 Public Read REST Endpoints (`app/api/**`) `[VERIFIED]`**
   - `GET /api/geocode` (Photon geocoding proxy with LRU cache, 30 req/min rate limit, 4s timeout, normalized JSON) — directly reusable by mobile apps without exposing raw Photon calls or duplicating normalization.
   - `GET /api/venues/bounds`, `GET /api/venues/nearby`, `GET /api/songs` — usable as public cached read endpoints or mirrored via direct Supabase RPCs.
5. **Design System & Canonical Domain Assets `[VERIFIED]`**
   - Daylight & Night Editorial Cartography palette (`DESIGN.md`, `app/globals.css`), typography hierarchy (`Bricolage Grotesque`, `Public Sans`, `JetBrains Mono`), status badge semantics, and `app/icon.svg` geometric brand mark.
   - Canonical 14-game seed (`supabase/seed.sql`), per-game chart presets (`lib/songs/game-presets.ts`), and YouTube gameplay search URL builder (`lib/songs/youtube.ts`).
   - OpenFreeMap vector map styles (`https://tiles.openfreemap.org/styles/liberty` and `https://tiles.openfreemap.org/styles/dark`) — free, open-source, and directly loadable in both MapLibre Native Android and MapLibre Native iOS.

---

## 2. What Is Missing

1. **No Mobile-Callable Mutation API Layer (Next.js Server Actions Lock-in) `[VERIFIED]`**
   - All **32 exported Server Actions** (**29 authenticated mutations** + **3 auth entrypoints**, see [SERVER_ACTIONS_MIGRATION_MATRIX.md](./SERVER_ACTIONS_MIGRATION_MATRIX.md)) live in `actions/*.ts` (`'use server'`), which use Next.js internal RSC wire framing and HTTP cookies. Native mobile clients cannot call Next.js Server Actions.
   - While 21 operations map directly to Supabase Auth / PostgREST under RLS (after adding missing DB rate-limit & `forum_posts.parent_id` triggers), **5 compound mutations** require atomic PostgreSQL RPCs and 6 `ON DELETE RESTRICT` foreign keys block account deletion until migrated.
2. **No Account Deletion or Personal Data Export `[VERIFIED]`**
   - **Store Release Blocker:** Apple App Store Guideline 5.1.1(v) and Google Play Data Safety / Account Deletion policy mandate in-app account deletion for apps supporting account creation. Neither a database RPC nor a server endpoint exists today.
3. **No Notification Infrastructure `[VERIFIED]`**
   - Zero database tables for notifications, user notification preferences, or device push tokens (`FCM` / `APNs`), and zero push dispatch pipeline.
4. **No Password Recovery UI / Deep-Link Flow `[VERIFIED]`**
   - Supabase Auth supports `resetPasswordForEmail`, but RHYVIA has no password-reset request or recovery callback flow yet.
5. **No OpenAPI / Versioned Shared Contract Specification `[VERIFIED]`**
   - Types exist only as TypeScript interfaces in `lib/types/database.ts` and Zod schemas in `lib/validation/schemas.ts`. No `openapi.yaml` or client compatibility metadata (`/api/v1/meta` or `app_config` table) exists.
6. **No CI/CD Pipeline Anywhere `[VERIFIED]`**
   - `.github/workflows/` does not exist in `/srv/antigravity/maimap` yet (tracked in `docs/QUALITY_SCORE.md`).
7. **No Mobile Build Toolchains on Current Host `[VERIFIED]`**
   - Current host is Debian 13 Linux (`x86_64`) with `java`/`javac` only: **missing** Android SDK, Gradle, NDK, ADB, and **cannot run macOS/Xcode/Swift** locally. Mobile builds will require Android SDK installation (for Android) and macOS hardware or CI macOS runners / Xcode Cloud (for Apple).

---

## 3. Required Backend Changes (Prioritized)

Detailed 7-part specifications are in [BACKEND_READINESS.md](./BACKEND_READINESS.md). Summary:

| Priority | Backend Change | Mechanism | Why Mandatory |
| :---: | :--- | :--- | :--- |
| **P0** | **In-app Account Deletion & Data Export** | Supabase Edge Functions (`account-delete`, `account-export`) + `service_role` strictly server-side + public web deletion URL | Mandatory for Apple App Store & Google Play approval; cannot delete `auth.users` from anon client. |
| **P0** | **Database-Enforced Forum Rate Limiting** | PostgreSQL trigger/function on `forum_threads` & `forum_posts` (replacing in-memory `Map` in `actions/forum.ts`) | Prevents mobile/PostgREST clients from bypassing web-only in-memory rate limits. |
| **P0** | **Mobile OAuth Redirect & Deep-Link Config** | Supabase Auth Redirect URL allowlist (`rhyvia://auth/callback`, Universal Links / App Links) + `/.well-known/apple-app-site-association` & `assetlinks.json` | Required for native Discord/Google OAuth PKCE & password-recovery links. |
| **P1** | **Atomic Moderation & Song-Upsert RPCs** | Postgres RPCs: `mod_update_problem_report`, `mod_resolve_content_flag`, `mod_upsert_song`, `mod_upsert_game`, `toggle_forum_vote`, `submit_client_idempotent_report` | Eliminates multi-step client-side orchestration currently buried in `actions/moderation.ts` & `actions/forum.ts`. |
| **P1** | **App Compatibility & Feature Flags Endpoint** | Public `app_config` table or `GET /api/v1/meta` returning `min_android_version`, `min_ios_version`, `recommended_version`, `feature_flags` | Required by Brief §9.1 & §19 to manage staggered Android/Apple updates safely. |
| **P1** | **Idempotency Keys on Write Submissions** | Optional `client_request_id UUID` unique index (partial `WHERE client_request_id IS NOT NULL`) on `problem_reports`, `venue_change_requests`, `forum_threads`, `forum_posts` | Prevents duplicate submissions on flaky arcade cellular/Wi-Fi retries (Brief §10.2 & §11.1). |
| **P1 (v1.0 MVP)** | **Notifications Schema & Push Pipeline (`CAP-6`)** | M0 migration (`notifications`, `notification_preferences`, `device_push_tokens`, `notification_deliveries`) + `dispatch-push` Edge Function (FCM + APNs) | Confirmed by Product Owner as **mandatory for v1.0 MVP** (see [PUSH_NOTIFICATIONS_ARCHITECTURE.md](./PUSH_NOTIFICATIONS_ARCHITECTURE.md)). |
| **P1** | **Versioned OpenAPI 3.1 + Supabase Contract Docs** | `docs/api/openapi.yaml` (HTTP & Edge) + `docs/api/SUPABASE_CONTRACTS.md` + golden JSON fixtures | Prevents schema drift across Web, Android, and Apple. |

---

## 4. Risks and Dependencies

1. **MapLibre Android Vulkan vs. OpenGL ES on 32-bit `armeabi-v7a` (High Risk)**
   - `org.maplibre.gl:android-sdk:13.7.1` defaults to Vulkan; many legacy 32-bit `armeabi-v7a` Android 8–10 devices lack reliable Vulkan drivers. **Mitigation:** Adopt `org.maplibre.gl:android-sdk-opengl:13.7.1` (ships all 4 ABIs + 16 KB page alignment) and validate on real 32-bit hardware + 16 KB Android 15/16 emulator.
2. **Host OS Cannot Compile or Simulator-Test Apple Builds (Resolved by CI Choice, Operational Dependency Remains)**
   - Current host is Linux (`x86_64`). Product Owner confirmed **GitHub Actions hosted `macos-15` runners** for `rhyvia-apple/` builds and simulator tests; physical iPhone/iPad testing remains mandatory for live APNs push, Universal Links, and Metal performance.
3. **Account Deletion Blocked by 6 `ON DELETE RESTRICT` Foreign Keys (High Risk — Fixed in M0)**
   - `problem_reports`, `venue_change_requests`, `venue_photos`, `forum_threads`, `forum_posts`, and `content_flags` use `ON DELETE RESTRICT` on `profiles(id)`. M0 alters these 6 FKs to nullable `ON DELETE SET NULL` before `account-delete` deploys.
4. **Supabase Migration Drift & Staging Isolation (Medium Risk)**
   - Live Supabase must never receive untested migrations. All M0 changes validate on a dedicated **Supabase Staging** project first.
5. **Photon Free Geocoder Rate Limits & Terms (Medium Risk)**
   - Public `photon.komoot.io` is community-funded and rate-limited; shared rate-limit/cache infrastructure (e.g., Upstash Redis / Cloudflare KV) remains an open pre-scale option (`PRE-12`).
6. **External Store & Push Credentials (Medium Operational Dependency)**
   - Choosing GitHub Actions + v1.0 push does not auto-provision Apple Developer Program, Google Play Console, Firebase (FCM), or APNs `.p8` credentials — tracked explicitly in [FINAL_PRODUCT_DECISIONS.md](./FINAL_PRODUCT_DECISIONS.md).

---

## 5. Product Decisions — RESOLVED (2026-12-01)

All 4 previously blocking product decisions have been **confirmed authoritatively** by the Product Owner (full record in [FINAL_PRODUCT_DECISIONS.md](./FINAL_PRODUCT_DECISIONS.md)):

1. **Canonical Production Domain:** **`https://rhyvia.app`** (provisional IDs: `app.rhyvia.android` / `app.rhyvia.apple` pending developer-account ownership verification).
2. **Repository Layout:** **Three independent Git repositories** — `/srv/antigravity/maimap/` (existing web/backend), `/srv/antigravity/rhyvia-android/`, and `/srv/antigravity/rhyvia-apple/` (no monorepo).
3. **Apple CI / Build Infrastructure:** **GitHub Actions hosted macOS runners (`macos-15`)** with explicit Xcode version pinning.
4. **Notification Scope:** **Push notifications (`CAP-6`, FCM + APNs) are included in v1.0 MVP**, with backend contracts/schema in M0 and full mobile delivery in the v1.0 MVP milestones.

---

## 6. Recommended Implementation Sequence (Updated for v1.0 MVP)

See [IMPLEMENTATION_ROADMAP.md](./IMPLEMENTATION_ROADMAP.md) and [M0_IMPLEMENTATION_PROPOSAL.md](./M0_IMPLEMENTATION_PROPOSAL.md) for full details. First authorized execution step after approval: **Milestone M0** in `/srv/antigravity/maimap/` validated against **Supabase Staging**.
