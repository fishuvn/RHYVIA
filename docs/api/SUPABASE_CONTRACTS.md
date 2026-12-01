# RHYVIA Direct Supabase Database, RPC, RLS & Storage Contracts

**Canonical Production Origin:** `https://rhyvia.app`  
**Companion HTTP Spec:** [openapi.yaml](./openapi.yaml) · **Error Registry:** [error-codes.json](./error-codes.json)  
**Contract Enforcement:** Verified locally by `tests/supabase/migrations.test.ts`, `tests/mobile/*.test.ts`, and `docs/api/fixtures/*.json`; live execution requires Supabase Staging (`PRE-04`).

---

## 1. Account Deletion & Data Retention Policy (Authoritative)

Triggered via `POST /functions/v1/account-delete` (`{ "confirmation": "DELETE" }`) with caller's verified Supabase Bearer JWT.

| Data Category | Action on Account Deletion | Technical Mechanism | Notes / Exceptions |
| :--- | :--- | :--- | :--- |
| **Auth credentials, email, OAuth identities** | **Deleted permanently** | `adminClient.auth.admin.deleteUser(uid)` | Immediately invalidates future token refresh. |
| **User Profile (`profiles`)** | **Deleted permanently** | `ON DELETE CASCADE` from `auth.users(id)` | Releases username; removes display name, avatar URL, bio, home country. |
| **Device Push Tokens (`device_push_tokens`)** | **Deleted immediately** | Explicit delete before `deleteUser` + `ON DELETE CASCADE` | Prevents any post-deletion push delivery. |
| **Notifications & Preferences (`notifications`, `notification_preferences`)** | **Deleted permanently** | `ON DELETE CASCADE` (`recipient_id`/`user_id`) | Notifications where the deleted user was `actor_id` keep the recipient's inbox intact with `actor_id = NULL`. |
| **Forum Votes & Cabinet Confirmations (`forum_votes`, `cabinet_confirmations`)** | **Deleted permanently** | `ON DELETE CASCADE` | Removes personal vote & confirmation records. |
| **User-Uploaded Storage Media (`venue-media/{uid}/*`, `report-media/{uid}/*`)** | **Deleted before `auth.users` removal** | Recursive `storage.from(bucket).list(uid)` + batched `.remove()` | **Partial-failure recovery:** If any Storage deletion fails, Edge Function returns `502 PARTIAL_STORAGE_CLEANUP` (`retryable: true`) **before** deleting `auth.users` so caller can safely retry without orphaning media. |
| **Authored Forum Threads & Replies (`forum_threads`, `forum_posts`)** | **Anonymized & retained** | `author_id` set to `NULL` (`ON DELETE SET NULL`) | Preserves discussion continuity; Web, Android & Apple display `"Deleted User"` (no `@handle`). |
| **Problem Reports (`problem_reports`)** | **Anonymized & retained** | `reporter_id` / `resolved_by` set to `NULL` (`ON DELETE SET NULL`) | Preserves hardware maintenance history for arcades; attached `{uid}/*` media blobs are removed. |
| **Venue Submissions, Photos Metadata & Revisions (`venue_change_requests`, `venue_photos`, `venue_revisions`)** | **Anonymized & retained** | `submitted_by`, `reviewed_by`, `approved_by`, `uploaded_by` set to `NULL` (`ON DELETE SET NULL`) | Preserves audited map revision history; `venue_photos` blobs under `{uid}/*` are removed. |
| **Content Flags (`content_flags`)** | **Anonymized & retained** | `reporter_id`, `resolved_by` set to `NULL` (`ON DELETE SET NULL`) | Preserves moderation audit trail. |
| **Sole-Admin Exception** | **Blocked (`409 SOLE_ADMIN_BLOCKED`)** | Active non-banned admin count check (`countOtherActiveAdmins >= 1`) | Prevents leaving RHYVIA with zero active administrators. |
| **Idempotency** | **Idempotent** | Repeated calls if `auth.users` is already gone return `200 { deleted: true, idempotent: true }` (or `401` once JWT is rejected by GoTrue). | Safe across network retries. |

---

## 2. Atomic Rate Limiting & Idempotency Contract

### 2.1 Rate-Limit Dimensions (`public.rate_limit_buckets` + `public.consume_rate_limit`)

Enforced atomically inside PostgreSQL via `pg_advisory_xact_lock` + `INSERT ... ON CONFLICT (user_id, action, bucket_start) DO UPDATE RETURNING hit_count` so concurrent PostgREST or RPC requests cannot race past limits.

| Action Key | Enforced Path(s) | Window | Max Hits per User | Error Code |
| :--- | :--- | :---: | :---: | :--- |
| `create_thread` | `BEFORE INSERT` on `forum_threads` | 60s | 3 | `P0001 RATE_LIMITED:create_thread` |
| `create_reply` | `BEFORE INSERT` on `forum_posts` | 60s | 10 | `P0001 RATE_LIMITED:create_reply` |
| `submit_flag` | `BEFORE INSERT` on `content_flags` | 60s | 5 | `P0001 RATE_LIMITED:submit_flag` |
| `submit_report` | `BEFORE INSERT` on `problem_reports` | 600s (10m) | 5 | `P0001 RATE_LIMITED:submit_report` |
| `submit_venue_change` | `BEFORE INSERT` on `venue_change_requests` | 600s (10m) | 5 | `P0001 RATE_LIMITED:submit_venue_change` |
| `upload_venue_photo` | `BEFORE INSERT` on `venue_photos` | 600s (10m) | 10 | `P0001 RATE_LIMITED:upload_venue_photo` |
| `toggle_vote` | `toggle_forum_vote` RPC | 60s | 40 | `P0001 RATE_LIMITED:toggle_vote` |
| `mod_action` | `mod_update_problem_report`, `mod_resolve_content_flag`, `mod_upsert_song`, `mod_upsert_game` | 60s | 60 | `P0001 RATE_LIMITED:mod_action` |

### 2.2 Interaction Between Retries and `client_request_id`
- Tables supporting `client_request_id UUID`: `problem_reports`, `venue_change_requests`, `venue_photos`, `forum_threads`, `forum_posts`.
- Unique index is scoped per owner: `(owner_col, client_request_id) WHERE client_request_id IS NOT NULL AND owner_col IS NOT NULL`.
- **Retry Behavior:** In `enforce_write_rate_limit()`, if `NEW.client_request_id IS NOT NULL` and a matching `(auth.uid(), NEW.client_request_id)` row already exists, the trigger **skips** `consume_rate_limit()` and lets the unique index raise clean SQLSTATE `23505`. Clients treat `23505` on their own `client_request_id` as an **idempotent success** without burning extra rate-limit quota.

### 2.3 Public Venue Discovery HTTP Rate Limiting (Process-Local)
- `GET /api/venues/bounds`, `GET /api/venues/nearby`, and `GET /api/venues/[slug]` enforce a bounded sliding-window IP limiter (`60 req/min/IP` per bucket, max `5,000` tracked keys in `lib/venues/rate-limit.ts`), returning `429` with `Retry-After` and `Cache-Control: no-store`.
- **Known limitation:** This store is process-local in-memory inside each Node.js / Edge isolate and is **not** globally shared across serverless regions or cold starts. For globally distributed enforcement under high traffic, swap `checkVenueRateLimit` to Upstash Redis, Vercel KV, Cloudflare Rate Limiting, or a Durable Object.

---

## 3. Direct Supabase RPC Catalog (17 Application RPCs + 3 Internal Worker RPCs)

| RPC Name | Auth / Role | Security | Migration |
| :--- | :--- | :--- | :--- |
| `search_nearby_venues` | Public (`anon`, `authenticated`) | `SECURITY INVOKER` (RLS-enforced), `search_path = public, extensions, pg_temp` | `202611290003` + `202612020001` |
| `get_venues_in_bounds` | Public (`anon`, `authenticated`) | `SECURITY INVOKER` (RLS-enforced), `search_path = public, extensions, pg_temp` | `202611290003` + `202612020001` |
| `search_songs` | Public (`anon`, `authenticated`) | `SECURITY INVOKER` (RLS-enforced), `search_path = public, extensions, pg_temp` | `202611290003` |
| `confirm_cabinet_working` | Auth non-banned | `SECURITY DEFINER`, 15m per-user/cabinet cooldown | `202611290003` |
| `approve_venue_change_request` | `moderator`/`admin` | `SECURITY DEFINER`, `base_revision_id` optimistic lock | `202611290003` |
| `reject_venue_change_request` | `moderator`/`admin` | `SECURITY DEFINER`, review note >= 3 chars | `202611290003` |
| `mod_update_venue` | `moderator`/`admin` | `SECURITY DEFINER`, immutable revision audit | `202611290003` |
| `set_venue_verified` | `moderator`/`admin` | `SECURITY DEFINER` | `202611290003` |
| `revert_venue_revision` | `moderator`/`admin` | `SECURITY DEFINER` | `202611290003` |
| `set_user_ban` | `admin` (not self) | `SECURITY DEFINER`, blocks self-ban, purges push tokens via trigger | `202611290003` + `202612010002` |
| `toggle_forum_vote` | Auth non-banned | `SECURITY DEFINER`, atomic toggle + recount + rate limit | `202612010001` |
| `mod_update_problem_report` | `moderator`/`admin` | `SECURITY DEFINER`, atomic report + auto-restore cabinet | `202612010001` |
| `mod_resolve_content_flag` | `moderator`/`admin` | `SECURITY DEFINER`, atomic hide + flag resolution | `202612010001` |
| `mod_upsert_song` | `moderator`/`admin` | `SECURITY DEFINER`, atomic song + charts + YouTube URL check | `202612010001` |
| `mod_upsert_game` | `admin` | `SECURITY DEFINER` | `202612010001` |
| `register_push_token` | Auth non-banned | `SECURITY DEFINER`, max 10 tokens/user + account-switch transfer | `202612010002` |
| `mark_all_notifications_read` | Authenticated | `SECURITY DEFINER`, scoped to `auth.uid()` | `202612010002` |
| `enqueue_notification` *(internal)* | `service_role` only | `SECURITY DEFINER`, dedupe + prefs + 15/hr push cap | `202612010002` |
| `claim_notification_deliveries` *(internal)* | `service_role` only | `SECURITY DEFINER`, `FOR UPDATE SKIP LOCKED` + lease | `202612010002` |
| `complete_notification_delivery` *(internal)* | `service_role` only | `SECURITY DEFINER`, retry schedule + invalid-token prune | `202612010002` |

---

## 4. Push Notification Delivery Guarantee & Concurrency Model

- **Delivery Guarantee:** **At-least-once delivery** (NOT exactly-once).
  - Concurrent `dispatch-push` invocations claim disjoint batches via `FOR UPDATE OF d SKIP LOCKED` with a 120-second lease (`lease_expires_at`).
  - If a worker crashes *after* FCM/APNs returns HTTP 200 and *before* `complete_notification_delivery` commits, the row is reclaimed after lease expiry and re-sent; provider collapse keys (`android.collapse_key` / `apns-collapse-id`) collapse duplicate alerts on-device where supported.
- **Privacy:** Push alerts contain only generic titles/snippets (<= 100/180 chars) and allowlisted relative `deep_link_path` values (`^/[a-zA-Z0-9/_?=&%-]+$`). Never include emails, JWTs, raw Markdown, or private moderation notes.

---

## 5. Rollback Safety & Partial-Rollout Compatibility Assessment

| Artifact | Reversible via Down Migration? | Rollback / Partial-Rollout Notes |
| :--- | :---: | :--- |
| `202612010001_mobile_readiness.sql` — new RPCs, `app_config`, `rate_limit_buckets`, `client_request_id` | **Yes** (`20261201_mobile_readiness_down.sql`) | Additive objects; web continues operating normally during partial rollout. |
| `202612010001_mobile_readiness.sql` — 6 `ON DELETE SET NULL` FKs | **Forward-fix only** | Once any account is deleted and produces `NULL` FKs, reverting to `NOT NULL` fails without a pre-migration `pg_dump` restore. Keeping `ON DELETE SET NULL` is backward-compatible. |
| `202612010002_notifications_v1.sql` — tables, triggers, RPCs | **Schema yes; data destructive** | Dropping notification tables erases inbox history, preferences, and push tokens; already-dispatched pushes cannot be recalled. Take `pg_dump` before any rollback. |
| Edge Functions (`account-delete`, `account-export`, `dispatch-push`) | **Code yes; executed deletions irreversible** | Redeploying prior Edge Function revision or disabling webhook stops new runs; previously executed account deletions are permanent by design. |
| `202612020001_m3_venue_discovery.sql` — M3 cabinet-aware venue RPC extensions | **Yes** (`20261202_m3_venue_discovery_down.sql`) | Non-destructive function replacement only (zero table/column/data changes). Trailing defaulted params (`p_min_cabinets`, `p_status`, `p_limit`) keep pre-M3 callers compatible during rolling deploys; down migration restores exact `202611290003` signatures and grants. |

---

## 6. Cabinet-Aware Venue Discovery Semantics (M3 Cross-Platform Contract)

- **Physical cabinet count (`total_cabinet_count`):** Exact count of approved rows in `public.venue_cabinets` (`1 row = 1 physical cabinet`). Pending or rejected `venue_change_requests` never enter `venue_cabinets` and never inflate totals.
- **Working count (`working_count`):** Approved physical cabinets with `condition = 'working'` and no open `severity = 'high'` `problem_reports` targeting that `cabinet_id`. High-severity open reports reduce `working_count` only, never `total_cabinet_count`.
- **Inventory status (`inventory_status`):**
  - `'confirmed'`: `total_cabinet_count > 0`
  - `'zero_confirmed'`: `total_cabinet_count = 0` and `is_verified = true` (marker badge `'0'`)
  - `'unknown'`: `total_cabinet_count = 0` and `is_verified = false` (marker badge `'?'`, never `'0'`; contributes `0` to cluster totals and increments `unknownInventoryVenueCount`)
- **Freshness separation:** `verified_at` reflects moderator venue verification (`venues.verified_at`); `last_inventory_confirmed_at` reflects latest community cabinet confirmation (`MAX(venue_cabinets.last_confirmed_at)`). Never conflate the two.
- **Unified omitted-status default (`M3.6-CONTRACT-01`):** Both `get_venues_in_bounds` (`GET /api/venues/bounds`) and `search_nearby_venues` (`GET /api/venues/nearby`) default `p_status` to `NULL` when omitted or empty, returning `active` + `temporarily_closed` venues and excluding `permanently_closed` (`v.status <> 'permanently_closed'`). Explicit `status` values (`active`, `temporarily_closed`, `permanently_closed`, `all`) filter strictly; invalid values return HTTP `400` / SQL `INVALID_STATUS`.
- **Cross-platform clustering reference:** `lib/venues/cluster-engine.ts` (`CLUSTER_ENGINE_VERSION = 1`) and `docs/api/fixtures/venue-clustering-golden.v1.json`. Web, Android, and Apple MUST match all scenarios in the golden fixture.
