# M0 Implementation Proposal — Backend Hardening & Shared Contracts

**Gate Status:** Ready for Owner Review — **Awaiting Explicit M0 Implementation Approval**  
**Target Repository:** `/srv/antigravity/maimap/` (zero changes to `rhyvia-android/` or `rhyvia-apple/` in M0; zero migrations applied to production Supabase without separate production sign-off)  
**Target Validation Environment:** Local Vitest + Supabase **Staging** project (`staging.rhyvia.app`)

---

## 1. Exact Scope of M0

M0 delivers **100% of shared backend readiness (`CAP-1`..`CAP-7`)** and freezes the versioned HTTP + Supabase DB/RPC contracts so `rhyvia-android/` and `rhyvia-apple/` can be scaffolded and built in parallel in `M1`–`M6` without backend rework:

1. **Database Hardening Migration (`202612010001_mobile_readiness.sql`):**
   - `CAP-1` prerequisite: Alter 6 `ON DELETE RESTRICT` user FKs (`problem_reports.reporter_id`, `venue_change_requests.submitted_by`, `venue_photos.uploaded_by`, `forum_threads.author_id`, `forum_posts.author_id`, `content_flags.reporter_id`) to nullable `ON DELETE SET NULL` so `account-delete` succeeds for active contributors without breaking community history.
   - `CAP-2`: DB-level `BEFORE INSERT` rate-limit triggers on `forum_threads` (3/min), `forum_posts` (10/min), `content_flags` (5/min), `problem_reports` (5/min), `venue_change_requests` (5/min), and `venue_photos` (10/min) + **`validate_forum_post_parent()`** trigger enforcing same-thread, non-hidden `parent_id`.
   - `CAP-3`: Nullable `client_request_id UUID` + per-user partial unique indexes on `problem_reports`, `venue_change_requests`, `venue_photos`, `forum_threads`, `forum_posts`.
   - `CAP-4`: 5 new atomic `SECURITY DEFINER` (`SET search_path = public, extensions`) RPCs: `toggle_forum_vote`, `mod_update_problem_report`, `mod_resolve_content_flag`, `mod_upsert_song`, `mod_upsert_game`.
   - `CAP-5`: `public.app_config` table (public read, admin write) storing mobile version gates, feature flags, and configurable OpenFreeMap/PMTiles style URLs.
2. **Notifications Schema & Contracts Migration (`202612010002_notifications_v1.sql`, `CAP-6`):**
   - Tables: `notifications`, `notification_preferences`, `device_push_tokens`, `notification_deliveries` (all RLS-enabled).
   - RPCs: `register_push_token`, `mark_all_notifications_read`, internal `enqueue_notification` with dedupe, preference checks, hourly push cap (15/hr), and `@mention` cap (<= 5).
   - Domain triggers on `forum_posts`, `venue_change_requests`, `problem_reports`, and `set_user_ban` (also pruning banned user's push tokens).
3. **Supabase Edge Functions (`supabase/functions/`):**
   - `account-delete/index.ts` (`POST /functions/v1/account-delete`) — verifies caller JWT + confirmation, deletes user's Storage objects (`venue-media/{uid}/*`, `report-media/{uid}/*`), deletes `device_push_tokens`, blocks sole remaining admin deletion, deletes `auth.users` via server-side `service_role`.
   - `account-export/index.ts` (`GET /functions/v1/account-export`) — returns caller's full JSON export.
   - `dispatch-push/index.ts` (`POST /functions/v1/dispatch-push`) — shared FCM HTTP v1 + APNs HTTP/2 worker with webhook secret auth, retry backoff, and stale token pruning (dry-run safe in staging until FCM/APNs credentials are provisioned).
4. **Next.js Web & Well-Known Additions (`/srv/antigravity/maimap/`):**
   - `app/api/v1/meta/route.ts` (`GET /api/v1/meta` with `Cache-Control: public, s-maxage=60` and graceful fallback).
   - `app/account/delete/page.tsx` (public Google Play web deletion instructions + authenticated web deletion trigger).
   - `app/auth/reset-password/page.tsx` (password recovery completion page for web & mobile fallback).
   - `public/.well-known/apple-app-site-association` & `public/.well-known/assetlinks.json` (templated with clear placeholder comments for Apple Team ID & Android release SHA-256 fingerprint; excluded from `proxy.ts` redirects; `application/json` header in `next.config.ts`).
   - Minimal UI null-author safety check across web components where `author_id`/`reporter_id`/`submitted_by`/`uploaded_by` may now be `null` (`"Deleted User"`).
5. **Versioned Contract Artifacts & CI Validation:**
   - `docs/api/openapi.yaml` (OpenAPI 3.1 for all HTTP & Edge endpoints).
   - `docs/api/SUPABASE_CONTRACTS.md` (explicit schema, RPC signatures, RLS invariants, Storage path rules, error code map, and idempotency semantics).
   - `docs/api/fixtures/*.json` (golden contract fixtures for Android & Apple unit tests).
   - `.github/workflows/ci.yml` in `maimap` running `lint`, `typecheck`, `vitest`, and OpenAPI validation.

---

## 2. Files & Repositories Affected

- **Affected Repository:** `/srv/antigravity/maimap/` **ONLY**.
  - **New files:**
    - `supabase/migrations/202612010001_mobile_readiness.sql`
    - `supabase/migrations/202612010002_notifications_v1.sql`
    - `supabase/functions/account-delete/index.ts`
    - `supabase/functions/account-export/index.ts`
    - `supabase/functions/dispatch-push/index.ts`
    - `app/api/v1/meta/route.ts`
    - `app/account/delete/page.tsx`
    - `app/auth/reset-password/page.tsx`
    - `public/.well-known/apple-app-site-association`
    - `public/.well-known/assetlinks.json`
    - `docs/api/openapi.yaml`, `docs/api/SUPABASE_CONTRACTS.md`, `docs/api/fixtures/*.json`
    - `tests/api/meta.test.ts`, `tests/supabase/notifications.test.ts` (or extended `tests/supabase/migrations.test.ts`)
    - `.github/workflows/ci.yml`
  - **Modified files (minimal, non-breaking):**
    - `proxy.ts` (ensure `/.well-known/*` is never intercepted or redirected)
    - `next.config.ts` (explicit `Content-Type: application/json` header for `/.well-known/apple-app-site-association`)
    - `lib/types/database.ts` (nullable author FKs + `app_config` + notification types)
    - `tests/supabase/migrations.test.ts` (extended static security invariants for new migrations)
    - Any web query/component displaying `"Deleted User"` fallback when joined author profile is `null`.
- **Untouched in M0:** `/srv/antigravity/rhyvia-android/` and `/srv/antigravity/rhyvia-apple/` are NOT created yet until M1 approval (or parallel M1 kickoff after M0 passes).

---

## 3. Security Implications

- **Zero `service_role` exposure:** `service_role` exists solely inside Supabase Edge Function runtime env vars (`account-delete`, `account-export`, `dispatch-push`); never imported in Next.js client code or mobile apps.
- **SQL security invariants:** Every new table has `ENABLE ROW LEVEL SECURITY`; `notification_deliveries` has zero client policies; every new `SECURITY DEFINER` function pins `SET search_path = public, extensions` and enforces `auth.uid()` / `is_mod_or_admin()` / `is_admin()` / `is_not_banned()`.
- **Sole-admin protection:** `account-delete` checks that deleting the caller does not leave `0` active admin accounts.
- **Anti-abuse:** Rate-limit triggers and `@mention` caps (<= 5) close the PostgREST bypass vector where mobile/direct API clients could otherwise bypass Next.js's in-memory `Map`.
- **Webhook authentication:** `dispatch-push` verifies `X-Rhyvia-Webhook-Secret` via constant-time comparison and rejects unauthenticated public callers (`401`).

---

## 4. Tests Required Before M0 Sign-Off

1. **Local Automated Gate (`maimap`):** `npm run lint && npm run typecheck && npm test` (all existing 104 tests + new `meta` API tests + expanded SQL RLS/`search_path`/trigger static tests).
2. **Contract Validation:** `redocly lint docs/api/openapi.yaml` passes with 0 errors.
3. **Staging Supabase Integration Verification:**
   - Apply both migrations to **Supabase Staging** (never production).
   - Test as `anon`, `user`, `banned user`, `moderator`, and `admin`:
     - Verify `toggle_forum_vote`, `mod_update_problem_report`, `mod_resolve_content_flag`, `mod_upsert_song`, `mod_upsert_game`.
     - Verify DB rate-limit trigger fires `P0001 RATE_LIMIT_EXCEEDED` on burst inserts.
     - Verify `forum_posts` rejects cross-thread `parent_id`.
     - Verify duplicate `client_request_id` does not create duplicate rows.
     - Verify `account-export` returns complete JSON and `account-delete` deletes a contributor test account cleanly (Storage blobs + `auth.users` removed; threads/posts remain attributed to `NULL` / `"Deleted User"`).
     - Verify `notifications` triggers enqueue rows with dedupe and respect `notification_preferences`.

---

## 5. Rollback Plan

- **Code rollback:** Standard `git revert` of M0 commit(s) in `maimap` — all new HTTP routes, Edge Functions, and `.well-known` files are purely additive and leave existing 32 web Server Actions operational.
- **Staging DB rollback:** Provide a tested companion down-script (`supabase/rollbacks/20261201_mobile_readiness_down.sql`, non-production) dropping the new tables (`notifications`, `notification_preferences`, `device_push_tokens`, `notification_deliveries`, `app_config`), new RPCs, new triggers, and nullable `client_request_id` columns. Note: `ON DELETE SET NULL` FK relaxation is backward-compatible and safe to keep (only reversible if no `NULL` rows were created).
- **Production protection:** Zero production DB changes occur in M0 until staging soak passes and separate production deployment approval is granted.

---

## 6. External Prerequisites for M0

| Prerequisite | Required For | Status |
| :--- | :--- | :--- |
| **Supabase Staging project** (`PRE-04`) | Live migration & Edge Function testing | `Requires staging infrastructure` *(local SQL & unit tests can run immediately; staging integration tests wait for project URL/keys)* |
| **Supabase Auth Redirect URLs** (`PRE-05`) | Adding `https://rhyvia.app/auth/callback` & `rhyvia://auth/callback` | `Requires owner configuration` |
| **Apple Team ID & Android Release SHA-256** (`PRE-08`, `PRE-09`) | Filling final values in AASA & `assetlinks.json` | `Requires external account access` *(M0 ships valid templated files with explicit `TODO-OWNER` placeholders so M0 is not blocked)* |
| **FCM Service Account & APNs `.p8` Key** (`PRE-10`, `PRE-11`) | Live push delivery in `dispatch-push` | `Requires external account access` *(M0 builds and tests `dispatch-push` in dry-run/mocked mode; live push activates once keys are added to Staging secrets)* |

---

## 7. M0 Acceptance Criteria

- [ ] `npm run lint`, `npm run typecheck`, and `npm test` pass 100% with zero regressions on web features.
- [ ] All 4 new tables and 7+ new functions/triggers pass `tests/supabase/migrations.test.ts` security assertions.
- [ ] `docs/api/openapi.yaml` passes `redocly lint` and golden fixtures cover all mobile read/write/error/notification flows.
- [ ] Both migrations and all 3 Edge Functions deploy and pass end-to-end verification on **Supabase Staging**.
- [ ] Zero `service_role` keys, signing certs, or provider credentials committed anywhere in Git.
- [ ] Zero changes made to production Supabase or store accounts during M0.
