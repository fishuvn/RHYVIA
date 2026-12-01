# Shared API & Data Contract Plan

**Governance Goal:** Web, Android, and Apple share **one canonical contract** with zero duplicated backend rules and explicit backward-compatibility guarantees.

---

## 1. Contract Format & Ownership Strategy (ADR-0003)

**Canonical Production Origin:** `https://rhyvia.app` · **Staging Origin:** `https://staging.rhyvia.app` · **Local Dev:** `http://localhost:3000` (see [FINAL_PRODUCT_DECISIONS.md](./FINAL_PRODUCT_DECISIONS.md)).

Because RHYVIA uses a hybrid architecture (Next.js/Edge HTTP routes + direct Supabase PostgREST/RPC/Storage), contracts are explicitly separated into two tested layers under `docs/api/` inside `/srv/antigravity/maimap/`:

1. **HTTP & Edge Function Contracts (`docs/api/openapi.yaml` — OpenAPI 3.1):**
   - Covers `GET https://rhyvia.app/api/geocode`, `GET /api/venues/bounds`, `GET /api/venues/nearby`, `GET /api/songs`, `GET /api/v1/meta`, `POST /functions/v1/account-delete`, `GET /functions/v1/account-export`, and internal `POST /functions/v1/dispatch-push`.
   - Validated in CI using `redocly lint` and `oasdiff breaking`.
2. **Direct Supabase Database, RPC, RLS & Storage Contracts (`docs/api/SUPABASE_CONTRACTS.md` + `docs/api/error-codes.json`):**
   - Explicitly defines every PostgREST-exposed table, nullable FK (`"Deleted User"` rules), exact RPC signatures & return JSON shapes (10 existing + 7 new M0 RPCs including `register_push_token` and `mark_all_notifications_read`), RLS access boundaries, Storage path/MIME/size rules (`venue-media`, `report-media`), idempotency (`client_request_id`), and rate-limit thresholds.
   - Verified automatically by `tests/supabase/migrations.test.ts` and Supabase Staging integration tests.
3. **Model & Fixture Verification Policy:** Avoid brittle heavy code-gen frameworks; keep lightweight handwritten Kotlin `@Serializable` DTOs and Swift `Codable Sendable` DTOs verified against golden JSON fixtures exported from `docs/api/fixtures/*.json` in both mobile repositories' CI suites. Full mapping of all 32 existing Server Actions is in [SERVER_ACTIONS_MIGRATION_MATRIX.md](./SERVER_ACTIONS_MIGRATION_MATRIX.md).

---

## 2. Verified Existing Contracts vs. Proposed New Contracts

### 2.1 Verified Existing HTTP Endpoints (`app/api/**`)

| Endpoint | Method | Auth | Request Query / Params | Response Shape (Verified) | Caching & Rate Limits |
| :--- | :---: | :---: | :--- | :--- | :--- |
| `/api/geocode` | `GET` | Public | `q` (2–120 chars) | `200: { results: [{ label, lat, lng, city?, countryCode? }] }` | `Cache-Control: public, max-age=300`; 30 req/min/IP (`429` + `Retry-After`) |
| `/api/venues/bounds` | `GET` | Public | `minLat`, `minLng`, `maxLat`, `maxLng`, optional `games` (CSV slugs), `verifiedOnly`, `workingOnly`, `q` | `200: { venues: MapVenueItem[], configured: boolean, meta: { count } }` | `force-dynamic`, max 200 venues |
| `/api/venues/nearby` | `GET` | Public | `lat`, `lng`, `radiusKm` (1–200), optional `games`, `verifiedOnly`, `workingOnly`, `q` | `200: { venues: MapVenueItem[], configured: boolean, meta: { lat, lng, radiusKm, count } }` | `force-dynamic`, sorted by `distance_km ASC` |
| `/api/songs` | `GET` | Public | `game`, `q`, `genre`, `difficulty`, `minLevel` (0–50), `maxLevel` (0–50), `version`, `sort`, `page`, `limit` (1–100), `includeFacets` (`1`) | `200: { songs: SearchSongRow[], totalCount, page, limit, totalPages, configured, facets?: { genres, versions } }` | `Cache-Control: public, max-age=15, stale-while-revalidate=60` |

### 2.2 Verified Existing Supabase Auth, Storage & RPC Contracts

| Domain | Operation | Transport | Auth / Role | Key Parameters & Semantics |
| :--- | :--- | :--- | :--- | :--- |
| **Auth** | Email Sign-In / Sign-Up / Refresh / Sign-Out (`scope: 'global'`) / Password Update / OAuth PKCE (`discord`, `google`) / Link & Unlink Identity | Supabase Auth `/auth/v1/*` | Public / Bearer JWT | PKCE flow; redirect allowlist must include `rhyvia://auth/callback` & Universal/App Link callback. |
| **Games** | List active games | PostgREST `GET /rest/v1/games?is_active=eq.true&order=sort_order.asc` | Public | Stable UUID `id`, unique `slug`, `name`, `short_name`, `publisher`, `accent_color`. |
| **Venues (Spatial)** | `rpc/get_venues_in_bounds`, `rpc/search_nearby_venues` | Supabase RPC | Public | PostGIS spatial queries with antimeridian wrap & `ST_DWithin`. |
| **Venue Detail** | Read venue + cabinets + photos + reports + revisions + linked threads | PostgREST filtered selects by `venue_id` / `slug` | Public | RLS hides hidden forum threads; `venue_revisions` ordered `created_at DESC`. |
| **Cabinet Confirm** | `rpc/confirm_cabinet_working(p_cabinet_id)` | Supabase RPC | Auth + non-banned | Updates `last_confirmed_at`, restores `unknown → working`. |
| **Venue Photos** | Upload to bucket `venue-media`, insert/delete `venue_photos` | Supabase Storage + PostgREST | Auth + non-banned (delete: owner or mod) | Path `{uid}/{uuid}.{ext}`; JPG/PNG/WebP/AVIF ≤ 8 MB; `photo_type` in `cabinet|atmosphere|entrance|other`. |
| **Problem Reports** | Optional upload to bucket `report-media`, insert `problem_reports`, update own open report to `resolved` | Supabase Storage + PostgREST | Auth + non-banned | Images ≤ 8 MB, MP4/WebM/MOV ≤ 25 MB; paired `media_url` + `media_type`; `guard_problem_report_update` prevents non-mod field tampering. |
| **Venue Edits** | Insert `venue_change_requests` (`create_venue`, `update_venue`, `cabinet_change`) | PostgREST | Auth + non-banned | Includes `base_revision_id` (optimistic concurrency) + `payload` JSONB (incl. up to 8 proposed photos on `create_venue`). |
| **Moderation (Existing RPCs)** | `approve_venue_change_request`, `reject_venue_change_request`, `mod_update_venue`, `set_venue_verified`, `revert_venue_revision`, `set_user_ban` | Supabase RPC | `moderator`/`admin` (`set_user_ban`: `admin` only) | Enforced server-side via `is_mod_or_admin()` / `is_admin()`; `approve` raises conflict if `base_revision_id` is stale unless `p_force_apply = true`. |
| **Songs & Charts** | `rpc/search_songs(...)` | Supabase RPC | Public | Offset pagination (`p_page`, `p_limit`), returns embedded `charts` JSON array + `total_count`. |
| **Forum (Reads & Basic Writes)** | Select `forum_categories`, `forum_threads`, `forum_posts`; insert threads/posts/flags | PostgREST | Read: Public; Write: Auth + non-banned | `validate_forum_post_parent` & `sync_thread_reply_stats` triggers enforce hierarchy & reply counts. |

### 2.3 Proposed New Contracts (Milestone M0 — Required Before Mobile Feature Parity)

| ID | Endpoint / RPC | Auth / Role | Request / Params | Response / Behavior | Impact on Web |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **NEW-1** | `GET /api/v1/meta` | Public | Optional `?platform=android\|ios&version=...` | `{ apiVersion: 1, minVersion: { androidCode, iosBuild }, recommendedVersion: { ... }, maintenance: { active, message? }, featureFlags: { notifications, mobileModeration, videoReports } }` | Additive; zero breaking change. |
| **NEW-2** | `POST /functions/v1/account-delete` | Bearer JWT (fresh auth / confirm) | `{ confirmation: "DELETE" }` | Deletes `{uid}/*` Storage objects, removes/anonymizes personal profile data per policy, deletes `auth.users` row via server-side `service_role`. Blocks sole remaining admin. | Enables web `/profile` account deletion too. |
| **NEW-3** | `GET /functions/v1/account-export` | Bearer JWT | None | `200 application/json` containing caller's profile, reports, change requests, venue photos, forum threads, forum posts, votes. | Enables web `/profile` data export too. |
| **NEW-4** | `rpc/toggle_forum_vote(p_target_type, p_target_id)` | Auth + non-banned | `thread\|post`, UUID | `{ voted: boolean, vote_count: number }` atomically. | Simplifies `actions/forum.ts`. |
| **NEW-5** | `rpc/mod_update_problem_report(...)` | Mod / Admin | `p_report_id`, `p_status`, `p_resolution_note`, `p_cabinet_condition`, `p_auto_restore_cabinet` | Atomically updates report + cabinet condition + restores cabinet when 0 open reports remain. | Simplifies `actions/moderation.ts`. |
| **NEW-6** | `rpc/mod_resolve_content_flag(...)` | Mod / Admin | `p_flag_id`, `p_status`, `p_hide_target` | Atomically updates flag + sets `is_hidden = true` on target thread/post/report. | Simplifies `actions/moderation.ts`. |
| **NEW-7** | `rpc/mod_upsert_song(...)` & `rpc/mod_upsert_game(...)` | Mod / Admin (Game: Admin) | Validated song + charts JSONB / game metadata | Atomically upserts song + charts or game row and returns `{ id }`. | Simplifies `actions/moderation.ts`. |
| **NEW-8** | DB Triggers + `client_request_id` (`202612010001_mobile_readiness.sql`) | Automatic on `INSERT` | Nullable `client_request_id UUID` on reports/requests/photos/threads/posts + `validate_forum_post_parent()` + 6 FKs `ON DELETE SET NULL` | Enforces DB-level posting rate limits (`RATE_LIMITED`), cross-thread parent safety, deduplicates retried writes, and enables safe account deletion. | Removes in-memory `Map` limiter in `actions/forum.ts`. |
| **NEW-9** | Notifications v1.0 MVP (`202612010002_notifications_v1.sql` + `dispatch-push`, **M0 contract / v1.0 MVP**) | Auth (`auth.uid() = user_id`) | `rpc/register_push_token`, `rpc/mark_all_notifications_read`, `notifications`, `notification_preferences`, `device_push_tokens`, `POST /functions/v1/dispatch-push` | Cursor-paginated inbox, 6 allowlisted MVP events, dedupe/rate caps, FCM HTTP v1 + APNs HTTP/2 dispatch, stale token pruning. | Optional web notification bell later. |

---

## 3. Unified Error Contract

All clients map HTTP status codes, Supabase Auth errors, and Postgres `SQLSTATE` codes into **8 canonical client error codes** (matching `lib/errors.ts` `ActionErrorCode`):

| Canonical Code | HTTP / Postgres Source | Client UX Handling |
| :--- | :--- | :--- |
| `UNAUTHENTICATED` | HTTP `401`, expired refresh token | Trigger silent refresh once; if failed, clear local session and prompt Sign In. |
| `FORBIDDEN` | HTTP `403`, RLS denial (`42501`), banned user | Show clear role/suspension message; never retry. |
| `VALIDATION_ERROR` | HTTP `400`, `23514` (`check_violation`), `22P02` | Highlight offending form fields with actionable text. |
| `NOT_FOUND` | HTTP `404`, `PGRST116` | Show empty/not-found screen with navigation back. |
| `CONFLICT` | HTTP `409`, `23505` (`unique_violation`), stale `base_revision_id` | If `client_request_id` collision → treat as already submitted; if `base_revision_id` → prompt refresh or mod force-apply. |
| `RATE_LIMITED` | HTTP `429`, `P0001` (`RATE_LIMITED`) | Show cooldown message (`Retry-After` if present); disable rapid re-tap. |
| `UNAVAILABLE` | HTTP `502/503/504`, network offline, timeout | Show offline/retry banner; preserve form drafts. |
| `INTERNAL_ERROR` | HTTP `500`, unexpected error | Log sanitized diagnostic event (zero PII/tokens); show generic retry message. |

---

## 4. Pagination, Versioning & Backward Compatibility Policy (Brief §9.1)

- **Pagination Rules:**
  - `songs` (`search_songs`): Offset pagination (`page >= 1`, `limit = 24`, max `100`) returning `totalCount` & `totalPages`.
  - `forum_threads`, `forum_posts`, `problem_reports`, `venue_revisions`, `notifications`, and profile activity lists: Keyset/cursor pagination (`created_at < cursor` or `last_activity_at < cursor`, page size `20–30`) to prevent skipped/duplicated rows during live activity.
  - `venues` spatial queries: Viewport-bounded / radius-bounded with hard server cap (`200` venues) + zoom-in prompt when capped.
- **API Versioning & Deprecation:**
  - Next.js HTTP routes adopt `/api/v1/*` for new endpoints while keeping existing `/api/geocode`, `/api/songs`, `/api/venues/*` backward-compatible as `v1` aliases.
  - Database schema & RPC changes follow **expand-and-contract**: additive nullable columns and optional defaulted RPC parameters only; never remove or rename a column/parameter until **all supported mobile versions** below `minVersion` have been retired (minimum 6-month deprecation window for non-security changes).
  - Clients check `GET /api/v1/meta` on cold launch (cached 6h):
    - `appVersion < minVersion` → Non-dismissible "Update Required" gate with Play Store / App Store link.
    - `minVersion <= appVersion < recommendedVersion` → Dismissible soft update banner.
