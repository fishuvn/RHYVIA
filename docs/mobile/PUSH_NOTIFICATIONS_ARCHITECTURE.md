# Push Notifications Architecture & v1.0 MVP Scope (`CAP-6`)

**Status:** Included in **v1.0 MVP** (Authoritative Product Decision, 2026-12-01)  
**Canonical Domain:** `https://rhyvia.app`  
**Delivery Providers:** Firebase Cloud Messaging (**FCM HTTP v1**) for Android · Apple Push Notification service (**APNs HTTP/2 JWT**) for iPhone & iPad  
**Shared Backend:** Supabase PostgreSQL (schema, preferences, triggers, deduplication) + Supabase Edge Function (`dispatch-push`)

---

## 1. Architectural Principles

1. **One Shared Backend Capability:** Android and Apple consume the exact same `notifications`, `notification_preferences`, and `device_push_tokens` contracts and deep-link schema. Never build separate backend pipelines per platform.
2. **Event Allowlist Only (Zero Database Firehose):** Only explicitly approved community, moderation, and account-security events generate notifications. Routine catalog updates, map edits by unrelated users, and vote toggles do **not** emit push notifications in v1.0.
3. **Server-Side Secrets Only:** FCM service-account credentials and APNs `.p8` private keys live exclusively in Supabase Edge Function secrets (separate Staging vs. Production secrets). Mobile binaries never contain push dispatch secrets.
4. **Privacy & Preference First:** Push payloads use minimal non-sensitive preview copy on lock screens (no passwords, emails, private moderation notes, or full long posts), honor per-category user preferences and mute state, and immediately drop push tokens on logout, account deletion, or admin ban.

---

## 2. v1.0 MVP Event Scope (Explicit Allowlist)

| Event Type (`type`) | Trigger Source | Recipient(s) | Preference Key | Deduplication / Coalescing Rule | Default Enabled | Deep Link Target |
| :--- | :--- | :--- | :--- | :--- | :---: | :--- |
| `forum_reply` | New `forum_posts` row | Thread author (and parent reply author if nested reply, excluding actor) | `forum_replies` | Coalesce key `forum_reply:{thread_id}:{recipient_id}` within 5 min window; max 1 push per thread per 5 min | `true` | `https://rhyvia.app/forum/{thread_id}?post={post_id}` |
| `forum_mention` | `@username` parsed server-side on `forum_posts` / `forum_threads` insert (max 5 unique mentions per post) | Mentioned active non-banned users (excluding actor and users already notified via `forum_reply` for the same post) | `forum_mentions` | Unique `(recipient_id, source_post_id)` — never send both `forum_reply` and `forum_mention` for the same post | `true` | `https://rhyvia.app/forum/{thread_id}?post={post_id}` |
| `venue_request_approved` | `approve_venue_change_request` RPC | `venue_change_requests.submitted_by` (excluding self-approval) | `venue_updates` | Unique `(recipient_id, request_id)` | `true` | `https://rhyvia.app/venues/{venue_slug}` |
| `venue_request_rejected` | `reject_venue_change_request` RPC | `venue_change_requests.submitted_by` | `venue_updates` | Unique `(recipient_id, request_id)` | `true` | `https://rhyvia.app/profile?tab=contributions` |
| `problem_report_updated` | `mod_update_problem_report` RPC (when status becomes `acknowledged`, `resolved`, or `dismissed`) | `problem_reports.reporter_id` (excluding self-resolve) | `report_updates` | Coalesce key `report:{report_id}:{status}` | `true` | `https://rhyvia.app/venues/{venue_slug}` |
| `account_security` | Password changed, OAuth provider linked/unlinked, role promoted/demoted, or account suspended | Affected user | *Mandatory (cannot disable push/in-app for security)* | Unique `(recipient_id, event_id)` | `true` (locked) | `https://rhyvia.app/profile?tab=security` |

### Explicitly Excluded from v1.0 MVP
- Forum upvotes (`forum_votes`) — noisy, low signal.
- New song imports or game catalog additions — bulk noise.
- Cabinet "Confirmed Working" taps (`confirm_cabinet_working`) — too frequent.
- New venue submissions broadcast to all nearby users — deferred to Post-MVP (v1.1+ watched-venue subscriptions).
- Moderator queue alerts for new flags/requests — deferred to Post-MVP (v1.1+ opt-in moderator digest).

---

## 3. Database Schema & RLS Contract (Defined in M0 Migration)

### 3.1 Tables

1. **`public.notifications`**
   - `id uuid PRIMARY KEY DEFAULT gen_random_uuid()`
   - `recipient_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE`
   - `actor_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL`
   - `type text NOT NULL CHECK (type IN ('forum_reply', 'forum_mention', 'venue_request_approved', 'venue_request_rejected', 'problem_report_updated', 'account_security'))`
   - `title text NOT NULL` (<= 120 chars)
   - `body text NOT NULL` (<= 240 chars, plain text — stripped of Markdown/HTML)
   - `deep_link_path text NOT NULL` (relative canonical path, e.g., `/forum/<uuid>?post=<uuid>`, validated `^/[a-zA-Z0-9/_?=&-]+$`)
   - `entity_type text` (`thread` | `post` | `venue` | `change_request` | `problem_report` | `account`)
   - `entity_id uuid`
   - `dedupe_key text` (nullable; partial unique index `(recipient_id, dedupe_key) WHERE dedupe_key IS NOT NULL` prevents duplicate inserts)
   - `read_at timestamptz`
   - `created_at timestamptz NOT NULL DEFAULT now()`
   - **Indexes:** `(recipient_id, created_at DESC)`, `(recipient_id) WHERE read_at IS NULL` (fast unread badge count).

2. **`public.notification_preferences`**
   - `user_id uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE`
   - `push_enabled boolean NOT NULL DEFAULT true`
   - `forum_replies boolean NOT NULL DEFAULT true`
   - `forum_mentions boolean NOT NULL DEFAULT true`
   - `venue_updates boolean NOT NULL DEFAULT true`
   - `report_updates boolean NOT NULL DEFAULT true`
   - `updated_at timestamptz NOT NULL DEFAULT now()`
   - Auto-provisioned with defaults on first read or in `handle_new_user()`.

3. **`public.device_push_tokens`**
   - `id uuid PRIMARY KEY DEFAULT gen_random_uuid()`
   - `user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE`
   - `platform text NOT NULL CHECK (platform IN ('android', 'ios'))`
   - `provider text NOT NULL CHECK (provider IN ('fcm', 'apns'))`
   - `environment text NOT NULL CHECK (environment IN ('sandbox', 'production'))`
   - `token text NOT NULL` (length 32..4096)
   - `device_id_hash text NOT NULL` (salted SHA-256 of app-scoped install UUID — never raw IMEI/IDFA)
   - `app_version text NOT NULL`
   - `last_seen_at timestamptz NOT NULL DEFAULT now()`
   - `created_at timestamptz NOT NULL DEFAULT now()`
   - **Unique Constraint:** `(provider, token)` — if a device switches accounts, upsert reassigns ownership atomically via `register_push_token` RPC so the previous account never receives notifications on that device.

4. **`public.notification_deliveries`** *(internal server-only delivery queue & audit log; RLS enabled with zero anon/authenticated policies — accessed only by `dispatch-push` Edge Function)*
   - `id uuid PRIMARY KEY DEFAULT gen_random_uuid()`
   - `notification_id uuid NOT NULL REFERENCES public.notifications(id) ON DELETE CASCADE`
   - `token_id uuid REFERENCES public.device_push_tokens(id) ON DELETE SET NULL`
   - `provider text NOT NULL CHECK (provider IN ('fcm', 'apns'))`
   - `status text NOT NULL CHECK (status IN ('pending', 'sent', 'failed_retryable', 'failed_permanent', 'suppressed'))`
   - `attempt_count int NOT NULL DEFAULT 0`
   - `next_retry_at timestamptz`
   - `provider_error_code text`
   - `sent_at timestamptz`
   - `created_at timestamptz NOT NULL DEFAULT now()`

### 3.2 RLS Policies & RPCs
- `notifications`: `SELECT` and `UPDATE (read_at only)` restricted to `recipient_id = auth.uid()`. Direct `INSERT`/`DELETE` denied to clients (created strictly by DB triggers / `SECURITY DEFINER` helpers).
- `notification_preferences`: `SELECT`, `INSERT`, `UPDATE` restricted to `user_id = auth.uid()`.
- `device_push_tokens`: `SELECT`, `DELETE` restricted to `user_id = auth.uid()`. Registration goes through `register_push_token(p_platform, p_provider, p_environment, p_token, p_device_id_hash, p_app_version)` (`SECURITY DEFINER`) which enforces max 10 active tokens per user (LRU eviction of oldest `last_seen_at`) and cleanly transfers token ownership if the same physical device signs into a new account.
- `mark_all_notifications_read()` (`SECURITY DEFINER`): marks all unread notifications for `auth.uid()` in one round trip.

---

## 4. Server-Side Dispatch, Deduplication, Retry & Abuse Prevention

1. **Dispatch Trigger Mechanism:**
   - Domain triggers (`trg_notify_forum_post`, `trg_notify_venue_request`, `trg_notify_problem_report`) call internal `enqueue_notification(...)` (`SECURITY DEFINER`), which:
     1. Checks recipient is not banned (`NOT is_banned`) and is not the actor.
     2. Checks `notification_preferences` (except mandatory `account_security`).
     3. Enforces per-recipient push rate cap (**max 15 push dispatches per hour per recipient**, **max 1 push per thread per 5 minutes**) — notifications beyond the push cap still appear in the in-app Notification Center (`status = 'suppressed'`), preventing push flooding/harassment.
     4. Inserts `notifications` row with `ON CONFLICT (recipient_id, dedupe_key) DO NOTHING`.
     5. Enqueues `notification_deliveries` rows for each active `device_push_tokens` row of the recipient.
   - A Supabase Database Webhook (or scheduled 1-minute `pg_cron` sweep + immediate webhook trigger) invokes `POST /functions/v1/dispatch-push` authenticated with a shared internal webhook secret header (`X-Rhyvia-Webhook-Secret`, timing-safe compare).
2. **Provider Delivery (`dispatch-push` Edge Function):**
   - **Android (FCM HTTP v1):** Uses OAuth2 JWT signed with Google Firebase service account JSON -> `https://fcm.googleapis.com/v1/projects/{project_id}/messages:send` with `android.collapse_key` = `dedupe_key` and `data.deep_link`.
   - **Apple (APNs HTTP/2):** Uses ES256 JWT signed with APNs `.p8` key (`kid`, `iss` = Team ID) -> `api.sandbox.push.apple.com` (when `environment = 'sandbox'`) or `api.push.apple.com` (when `environment = 'production'`) with `apns-topic: app.rhyvia.apple` *(provisional)*, `apns-collapse-id`, and `aps.mutable-content = 0`.
3. **Retry & Token Invalidation:**
   - **Retryable errors** (HTTP `429`, `500`, `503`, network timeout): exponential backoff (`1m`, `5m`, `20m`, max `3` attempts), then mark `failed_permanent`.
   - **Permanent invalid token errors** (FCM `UNREGISTERED` / `INVALID_ARGUMENT`; APNs `410 Unregistered` / `400 BadDeviceToken` / `DeviceTokenNotForTopic`): immediately **delete the stale row from `device_push_tokens`** and mark delivery `failed_permanent`.
4. **Abuse Prevention:**
   - `@mention` parsing caps at **5 unique recipients per post** and ignores blocked/banned actors.
   - Forum rate-limit triggers (`CAP-2`: max 3 threads/min, 10 replies/min) bound upstream event generation.
   - On `set_user_ban(p_is_banned = true)` or `account-delete`, all rows in `device_push_tokens` for that user are immediately deleted.

---

## 5. Mobile Client Lifecycle & Permission UX

1. **Contextual Permission Prompt (Never on First Cold Launch):**
   - Request OS notification permission (`POST_NOTIFICATIONS` on Android 13+, `UNUserNotificationCenter.requestAuthorization([.alert, .badge, .sound])` on iOS/iPadOS) **only after** the user signs in and either (a) enables notifications in Profile -> Notifications, or (b) completes their first community contribution (forum post, venue proposal, or problem report) via a soft pre-permission explanation sheet.
   - Denying OS push permission never degrades the in-app Notification Center (which always works via Supabase queries).
2. **Token Lifecycle:**
   - On authenticated launch & `onNewToken` (Android) / `didRegisterForRemoteNotificationsWithDeviceToken` (Apple): call `register_push_token` RPC.
   - On sign-out (`signOutAction` equivalent), global sign-out, or account deletion: delete current token from `device_push_tokens` **before** revoking the session JWT.
3. **Deep-Link Routing:**
   - Push payload carries `deep_link_path` (e.g., `/forum/<id>?post=<id>` or `/venues/<slug>`).
   - Both apps normalize `deep_link_path` against the exact same allowlisted router as Universal Links (`https://rhyvia.app/...`) and reject any external/unknown scheme or path traversal.
   - Works from cold launch, background tap, and foreground banner tap (Android `NotificationChannel` per category: `forum`, `venues`, `security`; iOS `UNUserNotificationCenterDelegate`).

---

## 6. Verification & Testing Plan

| Layer | Required Tests |
| :--- | :--- |
| **SQL / RLS (`maimap`)** | `migrations.test.ts` checks RLS on all 4 tables, `search_path` on all new RPCs/triggers, zero public access to `notification_deliveries`, dedupe unique index, max-10-token cap, mention cap (<= 5). |
| **Edge Function (`dispatch-push`)** | Unit tests for FCM v1 payload formatting, APNs JWT & sandbox/prod host routing, `410`/`UNREGISTERED` token pruning, exponential retry backoff, invalid webhook secret rejection (`401`). |
| **Android (`rhyvia-android`)** | Unit tests for `PushProvider` abstraction, token registration/logout cleanup, deep-link URI allowlist parser, notification channel setup; staging physical Android device delivery test (foreground, background, cold start). |
| **Apple (`rhyvia-apple`)** | Unit tests for APNs hex-token encoding, `sandbox` vs `production` build-config tagging, logout cleanup, deep-link routing on iPhone & iPad `NavigationSplitView`; **physical iPhone/iPad APNs test** (required because iOS simulator push cannot validate real APNs certs/tokens). |
