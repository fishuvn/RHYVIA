# Backend Readiness Assessment for Mobile Clients

**Scope:** Evaluates whether the existing RHYVIA backend (Supabase PostgreSQL/PostGIS/Auth/Storage + Next.js App Router) can safely serve **three clients simultaneously** (Web + Android + Apple).

---

## 1. Readiness Audit by Dimension

| Dimension | Status | Verified Behavior in Existing Code | Gap for Mobile Clients |
| :--- | :--- | :--- | :--- |
| **Auth & Token Refresh** | **Ready (config needed)** | Supabase Auth issues JWT access + refresh tokens; PKCE used in `app/auth/callback/route.ts`. | Must add mobile deep-link redirect URIs (`https://rhyvia.app/auth/callback`, `rhyvia://auth/callback`, plus staging equivalents) in Supabase Dashboard and host `.well-known` files. |
| **Session Management** | **Ready** | Global sign-out (`scope: 'global'`) and OAuth identity linking/unlinking work via Supabase Auth (`actions/profile.ts`). | Mobile SDKs must persist refresh tokens exclusively in Tink-encrypted DataStore (Android) and Keychain (Apple), and revoke `device_push_tokens` on sign-out. |
| **Permissions & RLS** | **Strong (2 gaps found)** | All 15 tables enforce RLS; `guard_*` triggers enforce column immutability; 10 RPCs use `SECURITY DEFINER` + `SET search_path`. | (1) `forum_posts_insert_auth` lacks `parent_id` same-thread/non-hidden validation; (2) compound moderation actions in `actions/moderation.ts` need atomic RPCs; (3) 6 user FKs use `ON DELETE RESTRICT`, blocking account deletion. |
| **API Consistency** | **Partial** | 4 clean `GET /api/*` routes exist; **32** exported Server Actions (29 authenticated + 3 auth entrypoints) live in `actions/*.ts`. | See [SERVER_ACTIONS_MIGRATION_MATRIX.md](./SERVER_ACTIONS_MIGRATION_MATRIX.md). Use direct Supabase PostgREST/RPC + targeted Edge/HTTP endpoints governed by OpenAPI 3.1 + `docs/api/SUPABASE_CONTRACTS.md`. |
| **Data Validation** | **Strong in DB, duplicated in TS** | Postgres `CHECK` constraints, triggers, and `NOT NULL` enforce core integrity; Zod adds user-friendly validation in `lib/validation/schemas.ts`. | Mobile clients must mirror user-facing validation while relying on DB constraints/RPCs as the authoritative boundary. |
| **Error Responses** | **Inconsistent** | Web Server Actions return `ActionResult<T>` (`{ ok, code, message, fieldErrors }`); `/api/*` returns `{ error }`; PostgREST returns `{ code, message, details, hint }`. | Define a unified client error-mapping contract in `API_CONTRACT_PLAN.md` mapping PostgREST/Postgres SQLSTATE codes + HTTP errors to stable RHYVIA error codes. |
| **Pagination** | **Partial** | `search_songs` supports offset pagination (`page`, `limit`, `totalCount`); `/api/venues/*` caps at 200 rows; forum threads/posts/profile lists currently use fixed `.limit(20–50)` without cursor/offset pagination. | Add cursor or offset pagination parameters to forum threads, forum replies, and profile activity queries before mobile infinite scroll. |
| **Rate Limiting** | **Weak for Mobile** | `/api/geocode` has in-memory 30 req/min/IP; `actions/forum.ts` has in-memory per-user post cooldown. | **Critical:** In-memory `actions/forum.ts` rate limits do NOT apply when mobile writes to `forum_threads`/`forum_posts` via PostgREST. Must enforce rate limits in PostgreSQL triggers/RPCs. |
| **File & Image Handling** | **Ready** | `venue-media` (8 MB images) and `report-media` (8 MB images, 25 MB videos) with Storage RLS scoped to `{auth.uid()}/{uuid}.{ext}`. | Mobile uploads directly via Supabase Storage SDK (never via Next.js serverless 4.5 MB body limit). |
| **Location & Maps** | **Ready** | PostGIS `search_nearby_venues` & `get_venues_in_bounds` + `/api/geocode` Photon proxy + OpenFreeMap styles. | Mobile should keep coordinates transient (never stored in DB) and handle offline/denied GPS gracefully. |
| **Forum & Moderation** | **Partial** | RLS & triggers secure basic inserts/updates; `approve/reject_venue_change_request`, `set_user_ban` are RPCs. | `mod_update_problem_report`, `mod_resolve_content_flag`, `toggle_forum_vote`, and `mod_upsert_song` need atomic Postgres RPCs. |
| **Notifications (v1.0 MVP)** | **Not Ready (MVP Blocker)** | Zero tables, zero token storage, zero push dispatcher. | Promoted to **v1.0 MVP** (`CAP-6`). Requires M0 migration (`202612010002_notifications_v1.sql`) + `dispatch-push` Edge Function (FCM + APNs). See [PUSH_NOTIFICATIONS_ARCHITECTURE.md](./PUSH_NOTIFICATIONS_ARCHITECTURE.md). |
| **Account Deletion & Export** | **Not Ready (Store Blocker)** | Does not exist in web or Supabase; 6 tables have `ON DELETE RESTRICT` FKs referencing `profiles(id)`. | **Hard App Store & Google Play blocker.** Requires FK migration to nullable `ON DELETE SET NULL` + authenticated Edge Functions (`account-delete`, `account-export`) + `https://rhyvia.app/account/delete`. |
| **API Versioning & App Compat** | **Not Ready** | No version endpoint, deprecation headers, or minimum-app-version gate. | Requires `GET https://rhyvia.app/api/v1/meta` (`public.app_config`) before launching mobile v1.0. |

---

## 2. Missing Backend Capabilities (7-Part Specifications)

### CAP-1: In-App Account Deletion & Personal Data Export
1. **Required functionality:** Alter 6 `ON DELETE RESTRICT` FKs (`problem_reports.reporter_id`, `venue_change_requests.submitted_by`, `venue_photos.uploaded_by`, `forum_threads.author_id`, `forum_posts.author_id`, `content_flags.reporter_id`) to nullable `ON DELETE SET NULL` (UI renders `"Deleted User"`), delete user Storage objects under `{uid}/*`, delete `device_push_tokens`, delete `auth.users` via server-side Admin API, and provide JSON export of caller's data.
2. **Why necessary:** Legally required under GDPR/privacy rules and **strictly mandatory for Apple App Store Guideline 5.1.1(v) and Google Play Account Deletion policy**. Without relaxing the 6 `ON DELETE RESTRICT` FKs, deleting any active contributor fails with SQLSTATE `23503`.
3. **Dependent mobile features:** Account Settings -> Delete Account, Export My Data (both Android & Apple), plus web `https://rhyvia.app/profile?tab=security` & `https://rhyvia.app/account/delete`.
4. **Extend existing endpoint?** No existing endpoint handles account deletion/export.
5. **New endpoint needed:** Yes — Supabase Edge Functions `POST /functions/v1/account-delete` and `GET /functions/v1/account-export`, plus public web page `https://rhyvia.app/account/delete` (Google Play mandatory web deletion URL).
6. **Web impact:** Positive — web `/profile` gains parity Account Deletion & Data Export; web components must display `"Deleted User"` when nullable author FKs are `NULL`.
7. **Security implications:** Edge Function MUST verify the caller's Supabase JWT, derive `user_id` exclusively from the verified token (never request body), block deleting the sole remaining `admin`, clean up Storage objects safely, revoke push tokens, and invalidate refresh tokens.

### CAP-2: PostgreSQL-Enforced Rate Limiting & `forum_posts.parent_id` Integrity
1. **Required functionality:** Database-level `BEFORE INSERT` rate-limit triggers across `forum_threads` (3/min), `forum_posts` (10/min), `content_flags` (5/min), `problem_reports` (5/min), `venue_change_requests` (5/min), and `venue_photos` (10/min) raising `SQLSTATE 'P0001'` (`RATE_LIMITED`), PLUS `validate_forum_post_parent()` trigger verifying `parent_id` belongs to the same `thread_id` and `NOT is_hidden`.
2. **Why necessary:** Current rate limits live in an in-memory `Map` in `actions/forum.ts` (bypassed by mobile PostgREST), and `forum_posts_insert_auth` RLS currently lacks cross-thread `parent_id` validation.
3. **Dependent mobile features:** Forum threads/replies, content flags, problem reports, venue proposals, venue photo uploads.
4. **Extend existing endpoint?** Replaces in-memory logic inside `actions/forum.ts` (web automatically inherits DB enforcement).
5. **New endpoint needed:** No — PostgreSQL triggers in M0 migration `202612010001_mobile_readiness.sql`.
6. **Web impact:** Web actions catch `RATE_LIMITED` cleanly via `mapSupabaseActionError()` with zero regressions.
7. **Security implications:** Eliminates spam/flooding and cross-thread parent spoofing across all three clients and survives serverless cold starts.

### CAP-3: Idempotency Keys for Non-Idempotent Mobile Writes
1. **Required functionality:** Add nullable `client_request_id UUID` column with partial unique index `UNIQUE (<owner_col>, client_request_id) WHERE client_request_id IS NOT NULL` on `problem_reports`, `venue_change_requests`, `venue_photos`, `forum_threads`, and `forum_posts`.
2. **Why necessary:** Mobile networks drop responses after the server commits; retrying without idempotency creates duplicate reports, photos, proposals, and forum posts.
3. **Dependent mobile features:** Problem reports, venue/cabinet proposals, venue photo metadata inserts, forum threads and replies.
4. **Extend existing endpoint?** Additive nullable column — zero breaking change for web.
5. **New endpoint needed:** No — additive schema migration in `202612010001_mobile_readiness.sql`.
6. **Web impact:** Zero breaking change; web can optionally send UUIDs too.
7. **Security implications:** Scoped per authenticated user ID so callers cannot collide with or probe other users' UUIDs.

### CAP-4: Atomic RPCs for Compound Moderation & Forum Vote Actions
1. **Required functionality:** Promote multi-step TypeScript mutations from `actions/moderation.ts` and `actions/forum.ts` (see [SERVER_ACTIONS_MIGRATION_MATRIX.md](./SERVER_ACTIONS_MIGRATION_MATRIX.md)) into `SECURITY DEFINER` Postgres RPCs:
   - `toggle_forum_vote(p_target_type, p_target_id)`
   - `mod_update_problem_report(...)` (updates report + optional cabinet condition + auto-restore when zero open reports remain)
   - `mod_resolve_content_flag(...)` (resolves/dismisses flag + optionally hides target atomically)
   - `mod_upsert_song(...)` and `mod_upsert_game(...)` (atomic song+charts or game upsert)
   - Note: `bulkImportSongsAction` (10 MB multi-game JSON importer) remains an existing web-only Server Action for v1.0.
2. **Why necessary:** Prevents duplicating multi-table backend business rules inside Android and Apple clients.
3. **Dependent mobile features:** Forum upvoting, Moderation Console (Problem Reports, Forum Flags, Song/Game management).
4. **Extend existing endpoint?** Web `actions/moderation.ts` and `actions/forum.ts` can optionally call these same RPCs without breaking web UX.
5. **New endpoint needed:** SQL RPCs in M0 migration `202612010001_mobile_readiness.sql`.
6. **Web impact:** Eliminates partial-failure risks across web and mobile moderation actions.
7. **Security implications:** Every mod RPC enforces `is_mod_or_admin()` (or `is_admin()` for games) inside PostgreSQL with `SET search_path = public, extensions`.

### CAP-5: Mobile Client Compatibility & Feature Flag Metadata (`GET https://rhyvia.app/api/v1/meta`)
1. **Required functionality:** Public cached endpoint (`GET /api/v1/meta`, backed by `public.app_config` table) returning `min_android_version`, `recommended_android_version`, `min_ios_version`, `recommended_ios_version`, maintenance notice, configurable map style URLs (`liberty`/`dark`), and boolean feature flags (`notifications_enabled`, `mobile_moderation_enabled`, `video_reports_enabled`).
2. **Why necessary:** Enables safe version gating, independent Android/Apple rollouts, and zero-release map tile failover.
3. **Dependent mobile features:** Startup bootstrap, soft-update banner, hard-upgrade gate, feature toggles.
4. **Extend existing endpoint?** None exists.
5. **New endpoint needed:** Yes — `GET /api/v1/meta` (`Cache-Control: public, s-maxage=60`) + `public.app_config` table.
6. **Web impact:** Additive; zero breaking change.
7. **Security implications:** Strictly public non-sensitive metadata; UX gates only, never a substitute for RLS/RPC authorization.

### CAP-6: Shared Push Notifications, Preferences & Inbox (**v1.0 MVP**)
1. **Required functionality:** Full shared backend capability specified in [PUSH_NOTIFICATIONS_ARCHITECTURE.md](./PUSH_NOTIFICATIONS_ARCHITECTURE.md):
   - Tables: `notifications`, `notification_preferences`, `device_push_tokens`, `notification_deliveries` (server-only queue).
   - RPCs: `register_push_token`, `mark_all_notifications_read`, internal `enqueue_notification`.
   - Event allowlist (v1.0 MVP): `forum_reply`, `forum_mention` (<= 5/post), `venue_request_approved`, `venue_request_rejected`, `problem_report_updated`, `account_security` (mandatory).
   - Deduplication, hourly push cap (15/hr/user), exponential backoff retry, stale token pruning (`UNREGISTERED` / APNs `410`), and Edge Function `dispatch-push` (FCM HTTP v1 + APNs HTTP/2 JWT).
2. **Why necessary:** Confirmed by Product Owner as **mandatory for v1.0 MVP**.
3. **Dependent mobile features:** In-app Notification Center, Notification Preferences, OS permission prompt, deep-link routing (`https://rhyvia.app/...`), FCM (Android), APNs (Apple).
4. **Extend existing endpoint?** None exists.
5. **New endpoint needed:** M0 migration `202612010002_notifications_v1.sql` + Edge Function `dispatch-push` (dry-run testable in M0; live delivery wired once FCM/APNs credentials are provisioned for Staging/Prod).
6. **Web impact:** Web can read the same `notifications` & `notification_preferences` tables later with zero schema rework.
7. **Security implications:** Strict RLS (`recipient_id = auth.uid()` / `user_id = auth.uid()`); zero client access to `notification_deliveries`; FCM/APNs keys strictly in server secrets; tokens immediately deleted on logout, account deletion, and admin ban.

### CAP-7: Canonical `https://rhyvia.app` OAuth Callbacks, Deep Links & Password Recovery
1. **Required functionality:** Configure Supabase Auth Redirect URLs for `https://rhyvia.app/auth/callback`, `rhyvia://auth/callback`, and `staging.rhyvia.app` equivalents; host `https://rhyvia.app/.well-known/apple-app-site-association` & `https://rhyvia.app/.well-known/assetlinks.json`; add `/auth/reset-password` web recovery page.
2. **Why necessary:** Required for native Discord/Google PKCE OAuth, Universal Links, Android App Links, and password recovery.
3. **Dependent mobile features:** Sign-in/up, OAuth linking, Forgot Password, notification/share deep links.
4. **Extend existing endpoint?** Update `proxy.ts` to bypass `/.well-known/*` and `next.config.ts` to set `Content-Type: application/json` for AASA.
5. **New endpoint needed:** `/auth/reset-password` + `/.well-known/*`.
6. **Web impact:** Improves web auth completeness too.
7. **Security implications:** Single-use short-lived PKCE codes; AASA served over HTTPS HTTP 200 without redirects.

---

## 3. Revised Backend Readiness Checklist (Pre-M1 Exit Gate)

- [ ] **Schema & FKs (`CAP-1`):** 6 `ON DELETE RESTRICT` FKs altered to nullable `ON DELETE SET NULL`; web null-author fallbacks (`"Deleted User"`) verified.
- [ ] **Account Lifecycle (`CAP-1`):** `account-delete` and `account-export` Edge Functions verified on Supabase Staging (including Storage cleanup & sole-admin guard); `https://rhyvia.app/account/delete` page live on staging.
- [ ] **Abuse & Integrity (`CAP-2`):** DB rate-limit triggers active on 6 write tables + `validate_forum_post_parent()` trigger active and tested.
- [ ] **Idempotency (`CAP-3`):** `client_request_id` columns & partial unique indexes active on 5 submission tables.
- [ ] **Atomic RPCs (`CAP-4`):** All 5 new `SECURITY DEFINER` RPCs deployed to staging and verified against `migrations.test.ts` + role matrix tests.
- [ ] **Version Gate (`CAP-5`):** `public.app_config` + `GET /api/v1/meta` live and returning valid schema with fallback.
- [ ] **Notifications v1.0 (`CAP-6`):** `notifications`, `notification_preferences`, `device_push_tokens`, `notification_deliveries`, triggers, RPCs, and `dispatch-push` deployed to staging and passing unit/RLS/dry-run tests.
- [ ] **Deep Links & Auth (`CAP-7`):** `.well-known` files hosted with HTTP 200 JSON, `proxy.ts` excludes `.well-known`, `/auth/reset-password` live, Supabase Staging Redirect URLs configured.
- [ ] **Contracts & CI:** `docs/api/openapi.yaml`, `docs/api/SUPABASE_CONTRACTS.md`, golden fixtures, and `maimap` PR CI passing (`lint`, `typecheck`, `vitest`, `redocly lint`).
