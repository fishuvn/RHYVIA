# Shared System Architecture & Offline Strategy

**System Goal:** One authoritative backend (`Supabase PostgreSQL/PostGIS + Auth + Storage + Edge Functions` + `Next.js Public Edge Proxy`) serving three independent clients: **RHYVIA Web**, **RHYVIA Android**, and **RHYVIA Apple**.

See visual diagrams in:
- [01-system-architecture.md](./architecture/diagrams/01-system-architecture.md)
- [02-auth-session-lifecycle.md](./architecture/diagrams/02-auth-session-lifecycle.md)
- [03-api-request-flow.md](./architecture/diagrams/03-api-request-flow.md)
- [07-offline-sync.md](./architecture/diagrams/07-offline-sync.md)

---

## 1. High-Level Request & Data Flow

1. **Authentication (PKCE):**
   - Email/password login/signup and Discord/Google OAuth flow directly through **Supabase Auth** (`/auth/v1/*`) using official SDKs (`supabase-kt`, `supabase-swift`, `@supabase/ssr`).
   - Mobile apps receive short-lived JWT access tokens + rotating refresh tokens stored in Android Tink+DataStore and Apple Keychain.
   - All authenticated requests send `Authorization: Bearer <access_token>` plus the public `apikey` (anon key). **No client ever holds `service_role`.**
2. **Public & Authenticated Reads/Writes (Supabase PostgREST + PostgreSQL RPCs):**
   - Spatial queries (`search_nearby_venues`, `get_venues_in_bounds`) and song catalog searches (`search_songs`) call hardened PostgreSQL `SECURITY DEFINER` RPCs directly (or via cached `GET /api/*` routes for unauthenticated web/mobile reads).
   - Single-table RLS-guarded writes (`problem_reports`, `venue_change_requests`, `venue_photos`, `forum_threads`, `forum_posts`, `content_flags`, `profiles`) execute via PostgREST with DB triggers enforcing immutability (`guard_*`), server timestamps, DB-level rate limits (`CAP-2`), and per-user idempotency keys (`CAP-3`).
   - Compound mutations (`confirm_cabinet_working`, `toggle_forum_vote`, `approve/reject_venue_change_request`, `mod_update_problem_report`, `mod_resolve_content_flag`, `mod_upsert_song`, `mod_upsert_game`, `set_user_ban`) execute atomically inside PostgreSQL RPCs (`CAP-4`).
3. **Media Uploads (Direct to Supabase Storage):**
   - Clients validate MIME type & byte limit locally (images ≤ 8 MB JPG/PNG/WebP/AVIF; report videos ≤ 25 MB MP4/WebM/MOV), compress oversized camera photos before upload, and upload directly to `venue-media` or `report-media` under `{auth.uid()}/{uuid}.{ext}`.
   - Storage RLS enforces folder ownership (`(storage.foldername(name))[1] = auth.uid()::text`) and non-banned status; the resulting HTTPS public URL is then submitted in the DB insert.
4. **Public Edge Helpers (RHYVIA Next.js Deployment):**
   - `GET /api/geocode`: Proxies Photon (`photon.komoot.io`) with RHYVIA User-Agent, 5-min LRU cache, 30 req/min rate limit, and normalized JSON.
   - `GET /api/v1/meta`: Returns minimum supported Android/iOS versions, recommended versions, maintenance notice, and feature flags (`CAP-5`).
   - `/.well-known/apple-app-site-association` & `/.well-known/assetlinks.json`: Verifies Universal Links and Android App Links for OAuth callbacks, password recovery, and deep links (`/venues/{slug}`, `/forum/{id}`, `/songs`).
5. **Privileged Lifecycle & Push Services (Supabase Edge Functions):**
   - `POST /functions/v1/account-delete` & `GET /functions/v1/account-export`: Verifies caller JWT, executes privileged `auth.users` deletion / Storage cleanup / JSON export (`CAP-1`).
   - `dispatch-push` (Milestone M6): Triggered by database webhooks on `public.notifications` inserts; sends payloads to FCM (Android) and APNs (Apple) after checking `notification_preferences`.
6. **Vector Maps:**
   - All three clients fetch vector tiles directly from OpenFreeMap (`https://tiles.openfreemap.org/styles/liberty` for Daylight, `https://tiles.openfreemap.org/styles/dark` for Night) using MapLibre (GL JS on Web, MapLibre Native on Android/iOS).

---

## 2. Offline & Synchronization Strategy

Guided by ADR-0004 and Brief §11: **Keep offline simple and honest.** Do not build complex CRDT/offline-write sync engines that risk stale moderation conflicts or duplicate reports.

### 2.1 Feature Classification Matrix

| Feature | Classification | Local Storage | TTL / Freshness | Offline UX Behavior |
| :--- | :--- | :--- | :--- | :--- |
| **App Compatibility Metadata (`/api/v1/meta`)** | Cache-readable offline | DataStore / UserDefaults | 6 hours | Uses last known flags; never locks out user offline unless previously flagged unsupported. |
| **Rhythm-Game Directory (`games`)** | Cache-readable offline | Room / SwiftData | 24 hours (stale-while-revalidate) | Full browsing & filtering offline; bundled fallback list of 14 canonical games on first cold offline launch. |
| **Song & Chart Database (`songs`, `song_charts`)** | Cache-readable offline | Room / SwiftData | 24 hours per query/page (LRU cap 500 songs) | Browse & search cached songs/charts offline with "Offline — showing cached catalog" banner; YouTube links show offline notice. |
| **Venue Discovery & Recently Viewed Venues** | Cache-readable offline | Room / SwiftData | 1 hour (stale badge after 15 min) | Displays cached venues & last-seen cabinet statuses with explicit `"Last synced X ago"` timestamp; disables live GPS nearby RPC with clear retry banner; manual filter over cached venues still works. |
| **Venue Photos & Report Media** | Cache-readable offline (images only) | Coil / Kingfisher disk LRU (100 MB cap) | Standard HTTP cache / LRU | Previously viewed venue thumbnails load offline; uncached images/videos show clear offline placeholder. |
| **Community Forum (Reading)** | Cache-readable offline | Room / SwiftData | 30 min (LRU cap 50 threads) | Read recently opened threads & replies offline with stale timestamp; posting/voting disabled while offline. |
| **Problem Reports, Venue Edits, Forum Posts, Votes, Flags** | **Online-only** (draft preserved locally) | Local unsent draft state (in-memory + form draft store) | Until submitted or discarded | **Never show unconfirmed submission as posted.** Preserve user's typed text/selected media as a local draft, disable submit with `"You are offline — draft saved"` banner, and attach a stable `client_request_id` UUID when submitting so retries on flaky networks never duplicate rows (`CAP-3`). |
| **Profile Editing, Security, Linked Services, Account Deletion** | **Online-only** | None | N/A | Requires active network + server confirmation. |
| **Moderation Console** | **Online-only** | None | N/A | Always fetches fresh queue state; rejects actions offline (`base_revision_id` protects against stale approval conflicts). |

### 2.2 Network Resilience Rules (Both Clients)
- **Timeouts:** Connect `10s`, Read `15s` (JSON/RPC), Upload `60s` (media up to 25 MB).
- **Safe Retries Only:** Exponential backoff (`500ms → 1.5s → 3.5s`, max 2 retries, with jitter) **only** on idempotent `GET` / read RPCs (`408`, `429`, `502`, `503`, `504`, transient socket drop).
- **Non-Idempotent Writes:** Never blindly auto-retry without a `client_request_id`. When a timeout occurs on a write with `client_request_id`, present an explicit **Retry** button that reuses the **same** `client_request_id`; if the server already committed it, PostgreSQL's unique constraint returns a clean duplicate-acknowledged outcome instead of creating two entries.
- **Request Cancellation:** Tie every network call to lifecycle scopes (`viewModelScope` on Android, `.task` / structured `Task` on SwiftUI) and cancel superseded search/map-bounds requests (`collectLatest` / cancelling prior task).
- **Graceful Provider Degradation:**
  - OpenFreeMap tiles down → Venue list, filters, and manual city search remain 100% functional; show non-blocking notice banner.
  - Photon `/api/geocode` down → Keyword venue name/city filter works locally against PostGIS venues.
  - GPS permission denied → Manual search & map panning remain 100% functional without nag dialogs.
  - YouTube app unavailable → Open browser URL or copy gameplay search query.
  - FCM/APNs unavailable → In-app notification inbox remains accessible via Supabase.
