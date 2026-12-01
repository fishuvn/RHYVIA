# Complete Server Actions Migration Matrix (All 32 Verified Operations)

**Verification Scope:** Exhaustive line-by-line audit of all 7 files under `/srv/antigravity/maimap/actions/*.ts` cross-checked against `supabase/migrations/202611290001`–`202611300001`.  
**Inventory Correction `[VERIFIED]`:** Earlier discovery counted `31` Server Actions. Direct audit of `export async function` across `actions/*.ts` confirms **32 total exported Server Actions** (**29 authenticated mutations** + **3 unauthenticated auth entrypoints** in `actions/auth.ts`). Every single operation is accounted for below.

---

## 1. Destination Classification Legend

1. **Direct RLS-protected Supabase operation** — Mobile clients call Supabase Auth / PostgREST directly via `supabase-kt` / `supabase-swift`; authorization, immutability, and rate limiting are enforced inside PostgreSQL RLS & triggers.
2. **PostgreSQL RPC** — Mobile (and optionally web) calls an atomic `SECURITY DEFINER` (`SET search_path = public, extensions`) Postgres RPC that encapsulates multi-step state transitions, optimistic locking, or cross-table validation.
3. **Supabase Edge Function** — Operation requires server-side `service_role`, external provider credentials (FCM/APNs), or heavy multi-chunk server orchestration.
4. **Existing web-only Server Action** — Remains in Next.js `actions/*.ts` for web cookie/form ergonomics (mobile uses native Supabase SDK or dedicated equivalent).
5. **Retired operation** — Deprecated or removed (none retired in v1.0 so existing web UX remains 100% intact).

---

## 2. Complete 32-Operation Migration Matrix (With M0 Implementation Status)

**M0 Status Legend:**
- `Implemented locally (Staging pending)` = M0 SQL migration, trigger, RPC, Edge Function, or `.well-known` / web route authored & unit-tested locally; awaiting Supabase Staging (`PRE-04`) apply.
- `Ready (Existing DB/Auth)` = Already enforced in existing migrations `202611290001`–`202611300001` and Supabase Auth.
- `Web-only (Unchanged)` = Preserved untouched in `actions/*.ts` for v1.0 web admin workflows.

### A. Authentication (`actions/auth.ts` — 4 exports)

| # | Export Name | Auth / Role | Current Behavior | Future Destination (Mobile) | Web Status | M0 Implementation Status |
| :-: | :--- | :--- | :--- | :--- | :--- | :--- |
| 1 | `signInWithEmailAction` | Public (unauth) | `supabase.auth.signInWithPassword` + Next.js cookie + `redirect()` | **Direct RLS-protected Supabase operation** (Supabase Auth SDK) | Existing web-only Server Action | `Ready (Existing DB/Auth)` |
| 2 | `signUpWithEmailAction` | Public (unauth) | `supabase.auth.signUp` with username metadata + `emailRedirectTo` | **Direct RLS-protected Supabase operation** (`emailRedirectTo: https://rhyvia.app/auth/callback`) | Existing web-only Server Action | `Blocked on owner config (PRE-05)` |
| 3 | `startOAuthSignInAction` | Public (unauth) | `supabase.auth.signInWithOAuth` (Discord/Google) + `redirect()` | **Direct RLS-protected Supabase operation** (PKCE Custom Tabs / `ASWebAuthenticationSession`) | Existing web-only Server Action | `Implemented locally (AASA/assetlinks templated; PRE-05/08/09 pending)` |
| 4 | `signOutAction` | Authenticated | `supabase.auth.signOut()` + `redirect('/')` | **Direct RLS-protected Supabase operation** (Auth `signOut()` + delete `device_push_tokens` + wipe cache) | Existing web-only Server Action | `Implemented locally (Staging pending)` (`device_push_tokens_delete_own`) |

### B. Profile & Account Security (`actions/profile.ts` — 5 exports)

| # | Export Name | Auth / Role | Current Behavior | Future Destination (Mobile) | Web Status | M0 Implementation Status |
| :-: | :--- | :--- | :--- | :--- | :--- | :--- |
| 5 | `updateProfileAction` | Auth (non-banned) | `UPDATE profiles SET username, display_name, bio, home_country WHERE id = uid` | **Direct RLS-protected Supabase operation** (`profiles_update_own` + `trg_profiles_guard_update`) | Existing web-only Server Action | `Ready (Existing DB/Auth)` |
| 6 | `updatePasswordAction` | Authenticated | `supabase.auth.updateUser({ password })` | **Direct RLS-protected Supabase operation** + `/auth/reset-password` web recovery | Existing web-only Server Action | `Implemented locally` (`app/auth/reset-password/page.tsx`) |
| 7 | `signOutAllSessionsAction` | Authenticated | `supabase.auth.signOut({ scope: 'global' })` | **Direct RLS-protected Supabase operation** (`scope: 'global'` + delete all own `device_push_tokens`) | Existing web-only Server Action | `Implemented locally (Staging pending)` |
| 8 | `linkOAuthIdentityAction` | Authenticated | `supabase.auth.linkIdentity(provider)` + redirect | **Direct RLS-protected Supabase operation** (`linkIdentity` via PKCE) | Existing web-only Server Action | `Blocked on owner config (PRE-05)` |
| 9 | `unlinkIdentityAction` | Authenticated | Verifies `identities.length >= 2`, then `unlinkIdentity` | **Direct RLS-protected Supabase operation** (`unlinkIdentity` + >= 2 guard) | Existing web-only Server Action | `Ready (Existing DB/Auth)` |

### C. Problem Reports & Cabinet Confirmations (`actions/reports.ts` — 3 exports)

| # | Export Name | Auth / Role | Current Behavior | Future Destination (Mobile) | Web Status | M0 Implementation Status |
| :-: | :--- | :--- | :--- | :--- | :--- | :--- |
| 10 | `submitProblemReportAction` | Auth (non-banned) | `INSERT INTO problem_reports` (optional `media_url`, `media_type`) | **Direct RLS-protected Supabase operation** (`trg_problem_reports_rate_limit` + `client_request_id`) | Existing web-only Server Action | `Implemented locally (Staging pending)` |
| 11 | `resolveOwnProblemReportAction` | Auth (non-banned, own open report) | `UPDATE problem_reports SET status='resolved'` | **Direct RLS-protected Supabase operation** (`problem_reports_update_own_resolve` + guards) | Existing web-only Server Action | `Ready (Existing DB/Auth)` |
| 12 | `confirmCabinetWorkingAction` | Auth (non-banned) | Calls RPC `confirm_cabinet_working(p_cabinet_id)` | **PostgreSQL RPC** (`confirm_cabinet_working`) | Existing web-only Server Action | `Ready (Existing DB/Auth)` |

### D. Venue Change Requests (`actions/venue-changes.ts` — 3 exports)

| # | Export Name | Auth / Role | Current Behavior | Future Destination (Mobile) | Web Status | M0 Implementation Status |
| :-: | :--- | :--- | :--- | :--- | :--- | :--- |
| 13 | `submitNewVenueRequestAction` | Auth (non-banned) | `INSERT INTO venue_change_requests (request_type='create_venue')` | **Direct RLS-protected Supabase operation** (`trg_venue_change_requests_rate_limit` + `client_request_id`) | Existing web-only Server Action | `Implemented locally (Staging pending)` |
| 14 | `submitVenueUpdateRequestAction` | Auth (non-banned) | `INSERT INTO venue_change_requests (request_type='update_venue', base_revision_id)` | **Direct RLS-protected Supabase operation** (`trg_venue_change_requests_rate_limit` + `client_request_id`) | Existing web-only Server Action | `Implemented locally (Staging pending)` |
| 15 | `submitCabinetChangeRequestAction` | Auth (non-banned) | `INSERT INTO venue_change_requests (request_type='cabinet_change', base_revision_id)` | **Direct RLS-protected Supabase operation** (`trg_venue_change_requests_rate_limit` + `client_request_id`) | Existing web-only Server Action | `Implemented locally (Staging pending)` |

### E. Venue Photos (`actions/venue-photos.ts` — 2 exports)

| # | Export Name | Auth / Role | Current Behavior | Future Destination (Mobile) | Web Status | M0 Implementation Status |
| :-: | :--- | :--- | :--- | :--- | :--- | :--- |
| 16 | `addVenuePhotoAction` | Auth (non-banned) | `INSERT INTO venue_photos` after upload to `venue-media` | **Direct RLS-protected Supabase operation** (`trg_venue_photos_rate_limit` + `client_request_id`) | Existing web-only Server Action | `Implemented locally (Staging pending)` |
| 17 | `deleteVenuePhotoAction` | Auth (uploader or mod/admin) | `DELETE FROM venue_photos WHERE id = photoId` *(known outstanding issue: does not yet delete underlying `venue-media` Storage object)* | **Direct RLS-protected Supabase operation** (`venue_photos_delete_own_or_mod` + client Storage delete) | Existing web-only Server Action | `Ready (Existing DB/Auth)` (null-safe UI ownership hardened; web Storage orphan cleanup tracked as known debt) |

### F. Community Forum (`actions/forum.ts` — 6 exports)

| # | Export Name | Auth / Role | Current Behavior | Future Destination (Mobile) | Web Status | M0 Implementation Status |
| :-: | :--- | :--- | :--- | :--- | :--- | :--- |
| 18 | `createForumThreadAction` | Auth (non-banned) | In-memory rate limit (3/min) + `INSERT INTO forum_threads` | **Direct RLS-protected Supabase operation** (`trg_forum_threads_rate_limit` + `client_request_id`) | Existing web-only Server Action | `Implemented locally (Staging pending)` |
| 19 | `createForumReplyAction` | Auth (non-banned) | In-memory rate limit (10/min) + thread/parent checks + `INSERT INTO forum_posts` | **Direct RLS-protected Supabase operation** (`trg_forum_posts_rate_limit` + hardened `validate_forum_post_parent` + `client_request_id` + `trg_forum_posts_notify`) | Existing web-only Server Action | `Implemented locally (Staging pending)` |
| 20 | `toggleForumVoteAction` | Auth (non-banned) | Check + insert/delete + count | **PostgreSQL RPC** (`toggle_forum_vote`) | Existing web-only Server Action | `Implemented locally (Staging pending)` |
| 21 | `submitContentFlagAction` | Auth (non-banned) | In-memory rate limit (5/min) + `INSERT INTO content_flags` | **Direct RLS-protected Supabase operation** (`trg_content_flags_rate_limit` + `content_flags_insert_auth`) | Existing web-only Server Action | `Implemented locally (Staging pending)` |
| 22 | `modUpdateThreadStateAction` | Moderator / Admin | `UPDATE forum_threads SET is_pinned, is_locked, is_hidden` | **Direct RLS-protected Supabase operation** (`forum_threads_update_mod` + guard trigger) | Existing web-only Server Action | `Ready (Existing DB/Auth)` |
| 23 | `modToggleHidePostAction` | Moderator / Admin | `UPDATE forum_posts SET is_hidden` | **Direct RLS-protected Supabase operation** (`forum_posts_update_mod` + guard trigger) | Existing web-only Server Action | `Ready (Existing DB/Auth)` |

### G. Moderation & Administration (`actions/moderation.ts` — 9 exports)

| # | Export Name | Auth / Role | Current Behavior | Future Destination (Mobile) | Web Status | M0 Implementation Status |
| :-: | :--- | :--- | :--- | :--- | :--- | :--- |
| 24 | `approveChangeRequestAction` | Moderator / Admin | Calls RPC `approve_venue_change_request` | **PostgreSQL RPC** (`approve_venue_change_request` + `trg_venue_change_requests_notify`) | Existing web-only Server Action | `Implemented locally (Staging pending)` |
| 25 | `rejectChangeRequestAction` | Moderator / Admin | Calls RPC `reject_venue_change_request` | **PostgreSQL RPC** (`reject_venue_change_request` + `trg_venue_change_requests_notify`) | Existing web-only Server Action | `Implemented locally (Staging pending)` |
| 26 | `updateProblemReportModAction` | Moderator / Admin | Updates `problem_reports` + optional cabinet auto-restore | **PostgreSQL RPC** (`mod_update_problem_report` + `trg_problem_reports_notify`) | Existing web-only Server Action | `Implemented locally (Staging pending)` |
| 27 | `resolveContentFlagAction` | Moderator / Admin | Optionally hides target + updates `content_flags` | **PostgreSQL RPC** (`mod_resolve_content_flag`) | Existing web-only Server Action | `Implemented locally (Staging pending)` |
| 28 | `upsertSongAction` | Moderator / Admin | Upserts `songs` + `song_charts` + sanitizes YouTube URLs | **PostgreSQL RPC** (`mod_upsert_song`) | Existing web-only Server Action | `Implemented locally (Staging pending)` |
| 29 | `bulkImportSongsAction` | Moderator / Admin | 10 MB multi-game JSON parser + chunked batch upsert | **Existing web-only Server Action** (v1.0 desktop admin workflow; v1.1 optional Edge Function) | `Web-only (Unchanged)` | `Web-only (Unchanged)` |
| 30 | `upsertGameAction` | Admin | Upserts `games` row by `slug` | **PostgreSQL RPC** (`mod_upsert_game`) | Existing web-only Server Action | `Implemented locally (Staging pending)` |
| 31 | `updateUserRoleAction` | Admin (not self) | `UPDATE profiles SET role` | **Direct RLS-protected Supabase operation** (`profiles_update_admin` + `trg_profiles_guard_update` + `trg_profiles_security_notify`) | Existing web-only Server Action | `Implemented locally (Staging pending)` |
| 32 | `setUserBanAction` | Admin (not self) | Calls RPC `set_user_ban` | **PostgreSQL RPC** (`set_user_ban` + `trg_profiles_security_notify` token purge) | Existing web-only Server Action | `Implemented locally (Staging pending)` |

---

## 3. Additional New Mobile-Required Operations (Not in Existing 32 Server Actions)

| Operation | Destination | Purpose | Milestone |
| :--- | :--- | :--- | :---: |
| **Account Deletion (`POST /functions/v1/account-delete`)** | **Supabase Edge Function** (`CAP-1`) | Deletes Storage blobs, detaches/anonymizes user content (`ON DELETE SET NULL` FKs), deletes `auth.users` via server-side `service_role`. Mandatory for App Store & Play Store. | M0 (backend) / M5 (UI) |
| **Account Data Export (`GET /functions/v1/account-export`)** | **Supabase Edge Function** (`CAP-1`) | Exports caller's profile, reports, change requests, photos, forum threads/posts, votes, notifications, and preferences as JSON. | M0 (backend) / M5 (UI) |
| **App Compatibility & Flags (`GET /api/v1/meta`)** | **Next.js HTTP Route** (`CAP-5`) | Serves `min_android_version`, `min_ios_version`, recommended versions, maintenance state, map style URLs, and feature flags from `public.app_config`. | M0 |
| **Register / Deregister Push Token** | **Direct RLS-protected Supabase operation** (`device_push_tokens` upsert/delete) (`CAP-6`) | Registers FCM / APNs token scoped to `auth.uid()`, platform, and environment (`sandbox`/`production`); deletes on sign-out. | M0 (schema) / M5–M6 (mobile) |
| **Read / Mark Notifications & Preferences** | **Direct RLS-protected Supabase operation** + **`mark_all_notifications_read()` RPC** (`CAP-6`) | Reads user's `notifications`, updates `read_at`, updates `notification_preferences`. | M0 (schema) / M5–M6 (mobile) |
| **Push Dispatch Worker (`POST /functions/v1/dispatch-push`)** | **Supabase Edge Function** (`CAP-6`) | Dispatches queued notifications to FCM HTTP v1 & APNs with deduplication, retries, and stale token pruning. | M0 (contract) / M5–M6 (live) |

---

## 4. Summary Distribution Across All 32 Existing Actions

| Destination Category | Count | Operations |
| :--- | :---: | :--- |
| **Direct RLS-protected Supabase operation** (Auth SDK / PostgREST + hardened triggers) | **21** | `#1–11`, `#13–19`, `#21–23`, `#31` |
| **PostgreSQL RPC** (4 existing + 5 new atomic RPCs) | **10** | Existing: `#12`, `#24`, `#25`, `#32` · New (`CAP-4`): `#20`, `#26`, `#27`, `#28`, `#30` *(plus 6 existing read/mod RPCs not wrapped in `actions/`: `search_nearby_venues`, `get_venues_in_bounds`, `search_songs`, `mod_update_venue`, `set_venue_verified`, `revert_venue_revision`)* |
| **Existing web-only Server Action** (not exposed to mobile v1.0) | **1** | `#29` (`bulkImportSongsAction` — desktop/web 10 MB bulk JSON importer; v1.1 optional Edge Function) |
| **Supabase Edge Function** | **0 existing** (+3 new) | New: `account-delete`, `account-export`, `dispatch-push` |
| **Retired operation** | **0** | All 32 web Server Actions remain functional so web has zero regression |

---

## 5. Two Critical Schema Gaps Discovered During Audit (Fixed in M0)

1. **`ON DELETE RESTRICT` on 6 User-Authored Foreign Keys `[VERIFIED]`:**
   - `problem_reports.reporter_id`, `venue_change_requests.submitted_by`, `venue_photos.uploaded_by`, `forum_threads.author_id`, `forum_posts.author_id`, and `content_flags.reporter_id` are all `NOT NULL ... ON DELETE RESTRICT`.
   - Deleting `auth.users(id)` (which cascades to `profiles(id)`) will **fail with SQLSTATE `23503`** for any user who has ever contributed content.
   - **M0 Fix:** Alter those 6 columns to nullable `ON DELETE SET NULL` (preserving community threads, venue history, and moderation audit trails attributed to `"Deleted User"` while cleanly allowing `auth.users` deletion; `account-delete` also purges user-owned private files/tokens and unverified pending drafts per policy).
2. **`forum_posts.parent_id` Cross-Thread / Hidden Parent Gap `[VERIFIED]`:**
   - `actions/forum.ts` lines 250–260 verify that `parent_id` belongs to the same `thread_id` and `NOT is_hidden`, but `forum_posts_insert_auth` RLS does not check `parent_id`.
   - **M0 Fix:** Add a `BEFORE INSERT` trigger `validate_forum_post_parent()` on `forum_posts` enforcing same-thread, non-hidden parent validation for all clients (Web, Android, Apple).
