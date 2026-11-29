# RHYVIA — Clean Rebuild Design Document

Date: 2026-11-29  
Repository: `fishuvn/maimap` (clean rebuild on `main`)  
Product: **RHYVIA** — *"One rhythm. Many worlds."*

---

## 1. Intent & Why

The existing `fishuvn/maimap` repository was a single-game (maimai DX) Next.js + SQLite prototype with a hardcoded 60-venue JSON seed, basic per-location comments, and a Google Maps integration that suffered from API key restriction failures.

**RHYVIA** starts over cleanly from the beginning as a global community platform for all rhythm-game enthusiasts worldwide. Players need one reliable place to:
1. Discover arcades worldwide that carry specific rhythm games, using live GPS location and "Find Nearby" search.
2. See real, up-to-date cabinet status and immediately report hardware/network/venue problems when something is broken.
3. Contribute new venues and venue updates through a transparent, auditable moderator verification workflow.
4. Participate in an integrated global and venue-linked community forum.

---

## 2. Goals, Non-Goals & Anti-Goals

### Goals
- **Clean slate on `main`**: Remove legacy `maimap` app files, SQLite database code, Leaflet/Google Maps dependencies, and the old 60-venue seed dataset (all legacy code remains safely in git history prior to the rebuild commit).
- **Worldwide multi-game arcade map**: Smooth MapLibre GL JS + OpenStreetMap (OpenFreeMap vector tiles) interactive map with clustering, game multi-filter, cabinet condition filter, and no Google Maps API key lock-in.
- **Live location & Find Nearby**: Browser geolocation (`watchPosition`) with accuracy indicator, explicit user consent, graceful denied-permission fallback (manual place/city search), and PostGIS radius/distance-sorted search (`ST_DWithin` / `ST_Distance`).
- **Extensible rhythm-game catalog**: Pre-seeded with major global rhythm games; admins can add/edit games without code deploys.
- **Per-cabinet detail & instant problem reporting**: Logged-in users can immediately file cabinet-level or venue-level problem reports (visible immediately on the venue and in the moderator queue).
- **Moderated venue updates with change history**: Logged-in users can propose new venues or edits to venue metadata, coordinates, and cabinets; moderators review diffs and approve/reject, creating a permanent public revision history.
- **Integrated forum**: Global discussion categories plus venue-linked and game-tagged threads with threaded replies, reactions, search, and content flagging.
- **Song & chart database** (inspired by `arcade-songs.zetaraku.dev`): Filterable per-game song database displaying title, artist, genre/category, BPM, version, date added to the game, per-chart difficulty tiers and levels (display string + numeric internal level), and one-click YouTube gameplay video search links (plus optional curated gameplay URL).
- **Guest-friendly browsing**: Guests can browse the global map, run Find Nearby, view venue/cabinet details and problem reports, search the song database, and read the forum without signing in.

### Non-Goals (Phase 1)
- Real-time WebSocket presence / live arcade queue counters (deferred; can layer on later with Supabase Realtime).
- Arcade card network integrations (Aime, e-amusement, NESiCA, Banapassport) or player score tracking.
- Native iOS/Android mobile apps (responsive mobile web only).
- Migrating legacy `maimap` data or user accounts.
- Paid plans, sponsorships, or payment processing.

### Anti-Goals
- Requiring paid map API keys that break the map when restricted or over quota.
- Allowing silent, un-audited overwrites of venue coordinates or cabinet lists.
- Gating map discovery or forum reading behind a login wall.
- Fabricating fake arcade listings, player counts, or testimonials in the clean production dataset.

---

## 3. Constraints & Confirmed Decisions

### User-Confirmed Decisions
- **Product Name & Tagline**: **RHYVIA** — *"One rhythm. Many worlds."*
- **Dataset**: Wipe legacy 60 venues; start with a clean empty venues table and a pre-seeded global rhythm-game catalog.
- **Stack**: Next.js (App Router) + TypeScript + Tailwind CSS v4 + Supabase (PostgreSQL + PostGIS + Supabase Auth) + MapLibre GL JS / OpenStreetMap.
- **Authentication**: Supabase Auth supporting Email/Password, Discord OAuth, and Google OAuth.
- **Governance**:
  - Guests: read-only access to map, nearby search, venues, cabinets, problem reports, and forum.
  - Logged-in users: instant problem reports and instant forum threads/replies; venue additions and edits go through moderator review with change history.
  - Moderators/Admins: review change requests, resolve/dismiss problem reports, moderate forum flags/threads; Admins also manage user roles/bans and the rhythm-game catalog.
- **Git Strategy**: Clean rebuild directly on `main` (old code preserved in git commit history).
- **Build Path**: Comp-first for landing/showcase surfaces (`/`), code-first for application screens (map, venue detail, forum, moderation).

### Builder Calls (Stated Explicitly for Review)
- **Primary Deploy Target**: Target **Vercel** (standard Next.js App Router Node runtime) as the default cloud deployment while avoiding filesystem writes or Node-only native addons (like `better-sqlite3`) so the app remains cleanly portable to Cloudflare (`@opennextjs/cloudflare`) if desired.
- **Map Tile Provider**: **OpenFreeMap** (`https://tiles.openfreemap.org/styles/...`) as the zero-key default vector style for MapLibre GL JS, configurable via `NEXT_PUBLIC_MAP_STYLE_URL` so any custom MapTiler/Protomaps style can be swapped in via env var without code changes.
- **Geocoding (Address / City Search)**: Server-side Next.js Route Handler (`/api/geocode`) proxying Photon/Nominatim with strict `User-Agent`, input validation, and rate-limiting/caching so the browser never leaks requests directly or violates OSM tile/geocoder policies.
- **Cabinet Granularity**: Track individual cabinet entries (`venue_cabinets`) per venue+game (e.g., `maimai DX #1`, `maimai DX #2` with version, payment type, price, condition, and note) rather than only aggregate counts, so players can report issues on a specific machine while the map aggregates totals per game automatically.
- **Initial Rhythm Game Seed (14 Canonical Titles)**: `maimai DX`, `CHUNITHM`, `O.N.G.E.K.I.`, `SOUND VOLTEX`, `DanceDanceRevolution`, `beatmania IIDX`, `Taiko no Tatsujin`, `Pump It Up`, `WACCA`, `jubeat`, `pop'n music`, `GITADORA`, `GROOVE COASTER`, `DANCERUSH STARDOM`.
- **Supabase Local / Preview Resilience**: Provide SQL migrations (`supabase/migrations/`) and clean service boundaries (`lib/supabase/` + `lib/data/`). When `NEXT_PUBLIC_SUPABASE_URL` is absent in local sandbox/CI builds, fail gracefully with clear setup diagnostics rather than crashing static builds, and allow unit/E2E testing against mocked or local Supabase instances.
- **Instant Problem Reports vs. Cabinet Condition (Anti-Griefing)**: Instant `problem_reports` remain advisory (they immediately display as active issue badges/alerts on the venue, cabinet row, and map pin) and do **not** silently overwrite `venue_cabinets.condition` or `venues.status`—moderators update canonical condition/status when acknowledging or resolving reports. The map `working_only` filter requires `condition = 'working'` **and** zero open `high`-severity reports on that cabinet. Logged-in, non-banned users get a one-tap **"Confirm working"** action (rate-limited RPC `confirm_cabinet_working`) that stamps `venue_cabinets.last_confirmed_at = now()`.
- **Verified Venue Tier (`venues.is_verified`)**: Approving a `create_venue` request publishes the venue into the directory (`is_verified = false` by default unless the approving moderator checks "Mark as Verified"). `is_verified = true` represents confirmed physical/on-site accuracy (coordinates + cabinet lineup), toggleable via `set_venue_verified` RPC by moderators; coordinate changes reset `is_verified = false` unless re-confirmed during approval. Both `search_nearby_venues` and `get_venues_in_bounds` support `p_verified_only`.
- **Change Request Diffs, Concurrency & Revert**: `cabinet_change` payloads use granular operations keyed by `cabinet_id` (`add[]`, `update[]`, `remove[]`) so existing `problem_reports.cabinet_id` FKs and live `condition`/`last_confirmed_at` fields are preserved. Each `venue_change_requests` row stores `base_revision_id` for optimistic concurrency (stale requests warn the moderator before applying). Moderators may directly edit venues/cabinets via `mod_update_venue` (which also logs a `venue_revisions` entry) and revert venue metadata to a prior revision via `revert_venue_revision` (`action = 'reverted'`).
- **Banning Semantics**: Because guests already have read-only access, banning (`profiles.is_banned = true`) blocks all authenticated writes (RLS + Server Actions) and restricted routes (`/venues/new`, `/mod`) while displaying an "Account Suspended" banner—without blocking read-only browsing. The admin Ban RPC (`set_user_ban`) leaves past content intact by default, with an explicit optional flag (`p_hide_forum_content`) to bulk-hide the user's forum threads and replies.

---

## 4. Approaches Considered

| Approach | Summary | Trade-offs | Decision |
|---|---|---|---|
| **A. Next.js + Supabase PostGIS RPCs & RLS + MapLibre GL** | Single Next.js App Router app using `@supabase/ssr`, Postgres PostGIS spatial RPCs (`nearby_venues`, `venues_in_bounds`), and Postgres Row-Level Security for role/permission enforcement. | Tighter coupling to Supabase Auth & PostGIS RPCs, but fastest to ship safely, zero duplicate auth logic, and native geospatial speed. | **Selected by user** |
| **B. Next.js + Drizzle ORM over Supabase Postgres** | Same frontend/auth/PostGIS, but queries through Drizzle ORM in API routes instead of Supabase client + RLS. | Easier future migration to raw Postgres and compile-time SQL types, but duplicates permission checks in app code and requires Supavisor/PgBouncer pooling config. | Rejected |
| **C. Approach A + Supabase Realtime Presence/Streams** | Adds WebSocket Realtime subscriptions for live cabinet status and player check-ins. | Higher state complexity and free-tier Realtime connection limits before core platform is proven; easy Phase 2 add-on. | Deferred |

---

## 5. System Architecture (Approach A)

### 5.1 High-Level Flow

```text
Browser (Next.js App Router + MapLibre GL JS)
  ├── Public reads (Map viewport, Find Nearby, Venue detail, Forum)
  │     └── Next.js Server Components / Route Handlers / Supabase anon client (RLS public read)
  ├── Authenticated actions (Problem reports, Venue change requests, Forum posts/replies, Flags)
  │     └── Next.js Server Actions (Zod validated) -> Supabase SSR client (RLS user policies)
  ├── Moderator / Admin actions (Approve/reject venue changes, Resolve reports, Manage games/users)
  │     └── Protected /mod routes + Postgres SECURITY DEFINER RPCs & RLS role checks
  └── Geocoding (/api/geocode)
        └── Cached proxy to Photon/Nominatim for city/address lookup & pin placement
```

### 5.2 Database Schema (Supabase PostgreSQL + PostGIS)

Extensions: `postgis`, `pg_trgm` (for fast venue & forum full-text/fuzzy search).

#### Core Tables

1. **`profiles`** (1:1 with `auth.users`, auto-inserted via Postgres trigger on signup)
   - `id uuid primary key references auth.users(id) on delete cascade`
   - `username text unique not null` (auto-derived uniquely on OAuth signup, editable in profile)
   - `display_name text`
   - `avatar_url text`
   - `bio text`
   - `home_country char(2)`
   - `role text not null default 'user' check (role in ('user', 'moderator', 'admin'))`
   - `is_banned boolean not null default false`
   - `created_at timestamptz not null default now()`
   - `updated_at timestamptz not null default now()`

2. **`games`** (Global extensible rhythm-game catalog)
   - `id uuid primary key default gen_random_uuid()`
   - `slug text unique not null`
   - `name text not null`
   - `short_name text not null`
   - `publisher text not null`
   - `accent_color text` (optional semantic hex token for game badge distinction)
   - `is_active boolean not null default true`
   - `sort_order integer not null default 0`
   - `created_at timestamptz not null default now()`

3. **`venues`**
   - `id uuid primary key default gen_random_uuid()`
   - `slug text unique not null`
   - `name text not null`
   - `address text not null`
   - `city text not null`
   - `region text`
   - `country_code char(2) not null`
   - `location geography(Point, 4326) not null` (GIST indexed)
   - `lat double precision not null`
   - `lng double precision not null`
   - `hours_text text`
   - `website_url text`
   - `notes text`
   - `status text not null default 'active' check (status in ('active', 'temporarily_closed', 'permanently_closed'))`
   - `is_verified boolean not null default false`
   - `verified_by uuid references profiles(id)`
   - `verified_at timestamptz`
   - `created_by uuid references profiles(id)`
   - `created_at timestamptz not null default now()`
   - `updated_at timestamptz not null default now()`

4. **`venue_cabinets`**
   - `id uuid primary key default gen_random_uuid()`
   - `venue_id uuid not null references venues(id) on delete cascade`
   - `game_id uuid not null references games(id) on delete restrict`
   - `label text not null` (e.g., `"Cab #1"`, `"DX Prism #2"`)
   - `version_edition text` (e.g., `"PRiSM"`, `"Luminous"`, `"Exceed Gear"`)
   - `payment_type text not null default 'card' check (payment_type in ('coins', 'card', 'cashless', 'both'))`
   - `price_amount numeric(10,2)`
   - `price_currency text` (e.g., `"VND"`, `"JPY"`, `"AUD"`, `"USD"`, `"credits"`)
   - `condition text not null default 'working' check (condition in ('working', 'minor_issue', 'out_of_order', 'unknown'))`
   - `condition_note text`
   - `last_confirmed_at timestamptz`
   - `created_at timestamptz not null default now()`
   - `updated_at timestamptz not null default now()`

5. **`problem_reports`** (Instant publish for logged-in, non-banned users)
   - `id uuid primary key default gen_random_uuid()`
   - `venue_id uuid not null references venues(id) on delete cascade`
   - `cabinet_id uuid references venue_cabinets(id) on delete set null`
   - `reporter_id uuid not null references profiles(id)`
   - `category text not null check (category in ('hardware_issue', 'network_offline', 'payment_issue', 'venue_closed', 'wrong_location', 'other'))`
   - `severity text not null default 'medium' check (severity in ('low', 'medium', 'high'))`
   - `title text not null`
   - `description text not null`
   - `status text not null default 'open' check (status in ('open', 'acknowledged', 'resolved', 'dismissed'))`
   - `resolved_by uuid references profiles(id)`
   - `resolved_at timestamptz`
   - `resolution_note text`
   - `created_at timestamptz not null default now()`

6. **`venue_change_requests`** (Moderated creation & edit queue)
   - `id uuid primary key default gen_random_uuid()`
   - `request_type text not null check (request_type in ('create_venue', 'update_venue', 'cabinet_change'))`
   - `venue_id uuid references venues(id) on delete cascade` (null for `create_venue`)
   - `base_revision_id uuid references venue_revisions(id) on delete set null` (optimistic concurrency anchor for updates)
   - `submitted_by uuid not null references profiles(id)`
   - `payload jsonb not null` (for `create_venue`/`update_venue`: partial venue fields; for `cabinet_change`: `{ add: [...], update: [{ cabinet_id, ... }], remove: [cabinet_id] }` preserving `cabinet_id` FKs and live `condition`)
   - `reason text not null`
   - `status text not null default 'pending' check (status in ('pending', 'approved', 'rejected'))`
   - `reviewed_by uuid references profiles(id)`
   - `reviewed_at timestamptz`
   - `review_note text`
   - `created_at timestamptz not null default now()`

7. **`venue_revisions`** (Immutable public audit history written on every approved change)
   - `id uuid primary key default gen_random_uuid()`
   - `venue_id uuid not null references venues(id) on delete cascade`
   - `change_request_id uuid references venue_change_requests(id) on delete set null`
   - `submitted_by uuid references profiles(id)`
   - `approved_by uuid references profiles(id)`
   - `action text not null` (`created | updated | cabinets_updated | reverted`)
   - `previous_snapshot jsonb`
   - `new_snapshot jsonb not null`
   - `summary text not null`
   - `created_at timestamptz not null default now()`

8. **Integrated Forum Tables**
   - **`forum_categories`**: `id`, `slug`, `name`, `description`, `sort_order`. Seeded with: `general`, `arcade-hunting`, `hardware-tech`, `events-meetups`, `site-feedback`.
   - **`forum_threads`**: `id`, `category_id` (FK), `venue_id` (nullable FK — links thread to a specific venue), `game_id` (nullable FK — tags thread with a specific rhythm game), `author_id` (FK), `title`, `body`, `is_pinned`, `is_locked`, `is_hidden`, `reply_count`, `last_activity_at`, `created_at`, `updated_at`.
   - **`forum_posts`** (replies): `id`, `thread_id` (FK), `parent_id` (nullable FK for nested reply), `author_id` (FK), `body`, `is_hidden`, `created_at`, `updated_at`.
   - **`forum_votes`**: `(user_id, target_type in ('thread','post'), target_id)` composite PK for upvotes/helpful marks.
   - **`content_flags`**: `id`, `reporter_id`, `target_type` (`thread | post | problem_report`), `target_id`, `reason`, `status` (`open | resolved | dismissed`), `resolved_by`, `resolved_at`, `created_at`.

9. **Song & Chart Database Tables** (inspired by `arcade-songs.zetaraku.dev`)
   - **`songs`**:
     - `id uuid primary key default gen_random_uuid()`
     - `game_id uuid not null references games(id) on delete cascade`
     - `external_id text` (optional stable key for idempotent bulk imports, e.g. DPData/arcade-songs ID; unique per `(game_id, external_id)`)
     - `title text not null`
     - `artist text not null`
     - `genre text not null` (category/genre in-game, e.g. `POPS & ANIME`, `niconico & VOCALOID`, `Touhou Project`, `ORIGINAL`, `VARIETY`, `BEMANI`, `GAME`)
     - `bpm_text text` (e.g. `"185"` or `"140-210"`)
     - `version_added text` (e.g. `"maimai DX PRiSM"`, `"CHUNITHM VERSE"`, `"SDVX EXCEED GEAR"`)
     - `release_date date` (date added to the game)
     - `jacket_url text` (optional jacket/cover image URL)
     - `youtube_url text` (optional curated gameplay video URL; UI always generates a deterministic YouTube gameplay search link per song/chart when absent or alongside it)
     - `is_locked boolean not null default false`
     - `is_deleted boolean not null default false`
     - `created_at timestamptz not null default now()`
     - `updated_at timestamptz not null default now()`
     - Indexed with `pg_trgm` GIN indexes on `title` and `artist`, plus `(game_id, genre)` and `(game_id, release_date desc)`.
   - **`song_charts`**:
     - `id uuid primary key default gen_random_uuid()`
     - `song_id uuid not null references songs(id) on delete cascade`
     - `chart_type text not null default 'STD'` (e.g., `STD`, `DX`, `SP`, `DP`, `SINGLE`, `DOUBLE`)
     - `difficulty text not null` (e.g., `BASIC`, `ADVANCED`, `EXPERT`, `MASTER`, `Re:MASTER`, `ULTIMA`, `NOV`, `ADV`, `EXH`, `MXM`, `ANOTHER`, `ONI`)
     - `level_display text not null` (e.g., `"13+"`, `"14"`, `"18"`, `"12"`)
     - `level_value numeric(4,1)` (numeric sort/filter constant, e.g. `13.7`, `14.2`, `18.0`)
     - `note_designer text`
     - `total_notes integer`
     - `youtube_url text` (optional chart-specific gameplay video URL; falls back to auto-generated YouTube search link `https://www.youtube.com/results?search_query=<game>+<title>+<difficulty>+<chart_type>`)
     - `unique (song_id, chart_type, difficulty)`

### 5.3 PostGIS Spatial, Song Search & Moderation RPCs

1. **`search_nearby_venues(p_lat, p_lng, p_radius_km, p_game_slugs, p_status, p_verified_only, p_working_only, p_query, p_limit, p_offset)`**
   - Uses `ST_DWithin(v.location, ST_SetSRID(ST_MakePoint(p_lng, p_lat), 4326)::geography, p_radius_km * 1000)` and orders by `ST_Distance(...) ASC`.
   - When `p_working_only = true`, requires matching cabinets with `condition = 'working'` and zero open `high`-severity `problem_reports`.
   - Returns venue fields, `distance_km`, aggregated `games` array (slug, name, cabinet count, working count), and `open_reports_count`.
2. **`get_venues_in_bounds(p_min_lat, p_min_lng, p_max_lat, p_max_lng, p_game_slugs, p_verified_only, p_working_only, p_query)`**
   - Uses `ST_Intersects(v.location::geometry, ST_MakeEnvelope(...))` for fast map pan/zoom rendering (handles antimeridian-crossing viewports cleanly by splitting bounds when `p_min_lng > p_max_lng`). Uses the same `p_working_only` and `p_verified_only` semantics as `search_nearby_venues`.
3. **`confirm_cabinet_working(p_cabinet_id)`** (`SECURITY DEFINER`, checks authenticated + `is_not_banned()`, enforces per-user cooldown)
   - Stamps `venue_cabinets.last_confirmed_at = now()` so players can verify live cabinet health without needing moderator privileges.
4. **`approve_venue_change_request(p_request_id, p_review_note, p_mark_verified, p_force_apply)`** (`SECURITY DEFINER`, checks caller is `moderator` or `admin` and not banned)
   - Atomically validates `status = 'pending'`, checks `base_revision_id` against the venue's latest revision (rejects with conflict error unless `p_force_apply = true`), creates or updates `venues` / applies granular `venue_cabinets` add/update/remove operations, updates `is_verified` (resetting to `false` on coordinate change unless `p_mark_verified = true`), inserts a `venue_revisions` snapshot, and marks `venue_change_requests.status = 'approved'`.
5. **`reject_venue_change_request(p_request_id, p_review_note)`** (`SECURITY DEFINER`)
   - Marks request rejected with moderator note; leaves venue untouched.
6. **`mod_update_venue(p_venue_id, p_payload, p_summary)`**, **`set_venue_verified(p_venue_id, p_is_verified)`**, and **`revert_venue_revision(p_venue_id, p_revision_id, p_reason)`** (`SECURITY DEFINER`, moderator/admin only)
   - Allow moderators to edit venues directly, toggle physical verification, or revert venue metadata to a prior snapshot—always writing an immutable `venue_revisions` record.
7. **`set_user_ban(p_target_user_id, p_is_banned, p_hide_forum_content)`** (`SECURITY DEFINER`, admin only, blocks self-ban)
   - Updates `profiles.is_banned` and optionally bulk-hides the user's `forum_threads` and `forum_posts`.
8. **`search_songs(p_game_slug, p_query, p_genre, p_difficulty, p_min_level, p_max_level, p_version, p_sort, p_limit, p_offset)`**
   - Filters `songs` joined with `song_charts` by game, fuzzy title/artist query, genre, difficulty tier, numeric level range (`level_value`), and version; sorts by `release_date_desc`, `level_desc`, `level_asc`, or `title_asc`; returns song metadata plus aggregated `charts` JSON array and `total_count`.

### 5.4 Row-Level Security (RLS) Rules

Helper SQL functions: `current_user_role()`, `is_not_banned()`, `is_mod_or_admin()`, `is_admin()`.
- **Public `SELECT`**: `games`, `songs` (where `not is_deleted` or mod/admin), `song_charts`, `venues`, `venue_cabinets`, `venue_revisions`, `problem_reports` (non-dismissed/public), `forum_categories`, `forum_threads` (where `not is_hidden` or mod/admin), `forum_posts` (where `not is_hidden` or mod/admin), public profile fields (`username`, `display_name`, `avatar_url`, `bio`, `home_country`, `role`).
- **Authenticated non-banned `INSERT`**:
  - `problem_reports` (with `reporter_id = auth.uid()`).
  - `venue_change_requests` (with `submitted_by = auth.uid()` and `status = 'pending'`).
  - `forum_threads` and `forum_posts` (with `author_id = auth.uid()`, checking thread is not locked).
  - `forum_votes` and `content_flags`.
- **Author / Authenticated `UPDATE` & RPCs**:
  - Own `profiles` fields (strictly disallowing self-modification of `role` or `is_banned`).
  - Own `forum_threads` / `forum_posts` body (if not locked/hidden).
  - Own `problem_reports` (may mark own open report `resolved` with note).
  - `confirm_cabinet_working(p_cabinet_id)` RPC (authenticated non-banned, rate-limited).
- **Moderator/Admin**:
  - Approve/reject `venue_change_requests`, directly edit venues (`mod_update_venue`), toggle physical verification (`set_venue_verified`), and revert venue snapshots (`revert_venue_revision`) via RPCs.
  - Resolve/dismiss any `problem_reports` and update `venue_cabinets.condition`.
  - Pin/lock/hide `forum_threads` and `forum_posts`; resolve `content_flags`.
- **Admin only**:
  - Create/edit `games`, `songs`, and `song_charts` (including bulk JSON import from `/mod` Songs tab; moderators may also add/edit songs & charts).
  - Update user `role` and ban/unban via `set_user_ban` RPC (blocks self-ban/self-demotion; optional bulk-hide of forum content).

---

## 6. User Journeys & Page Map

| Route | Purpose | Access |
|---|---|---|
| `/` | RHYVIA landing & discovery showcase (comp-first visual direction): hero with instant "Find Nearby" + game quick-filter jump into `/map`, song database entry, live community highlights (graceful empty state when fresh), and clear contribution CTAs. | Public |
| `/map` | Full-viewport MapLibre GL global map + collapsible side/bottom drawer: live GPS button (`watchPosition`), radius selector (5/15/50/100 km), game multi-select chips, working-only & verified toggles, city/venue search, sorted nearby results list, and map pin cards. | Public |
| `/songs` | Rhythm-game song & chart database (inspired by `arcade-songs.zetaraku.dev`): game selector tabs/pills, search by title/artist, genre filter, difficulty & numeric level range filter (`min`/`max`), version & date-added sort, expandable chart difficulty badges, and one-click YouTube gameplay video search links per song and per chart. | Public |
| `/venues/[slug]` | Venue detail page: address, mini-map & directions link, verified badge, **Cabinets** table grouped by rhythm game (edition, payment, cost, condition badge), **Problem Reports** feed + "Report Problem" modal/drawer, **Suggest Update** flow + **Revision History** log, and **Venue Forum** tab (threads linked to this venue). | Public read; Auth write |
| `/venues/new` | "Add an Arcade" submission form: address autocomplete (`/api/geocode`), draggable MapLibre pin picker, venue info, and initial rhythm games/cabinets list -> creates pending `venue_change_requests`. | Authenticated |
| `/forum` | Integrated community forum: filter by global category, rhythm game, or linked venue; search threads; sort by latest activity or helpful votes; create new thread (optionally tagging a game and/or linking a venue). | Public read; Auth write |
| `/forum/[id]` | Thread view: original post with venue/game badges, upvotes, nested replies, report/flag control, and moderator pin/lock/hide controls. | Public read; Auth write |
| `/mod` | Moderator & Admin workspace with tabs: Venue Change Requests (field-by-field diff + before/after map pin comparison), Problem Reports queue, Flagged Forum Content, Song Database (create/edit & bulk JSON import compatible with arcade-songs schema), Game Catalog (admin), Users & Roles (admin). | Mod / Admin |
| `/auth/login`, `/auth/register`, `/auth/callback` | Supabase Auth screens supporting Email/Password + Discord & Google OAuth buttons. | Public |
| `/profile` | User profile editor (username, display name, bio, home country) + personal contributions (submitted venues/edits with review status, problem reports, forum threads). | Authenticated |

---

## 7. Security, Performance & Reliability

- **Input validation**: Every Server Action and Route Handler validates payloads with Zod schemas before touching Supabase.
- **XSS safety**: Forum bodies and notes render sanitized Markdown/plain text without raw HTML injection.
- **Anti-abuse**: Server-side rate limiting on report creation, cabinet confirmations, venue submissions, and forum posts; banned users are blocked from all writes (RLS + Server Actions) and restricted routes (`/venues/new`, `/mod`) while keeping public read-only browsing with an "Account Suspended" banner.
- **Map resilience**: MapLibre GL JS with OpenFreeMap tiles needs no API key; if tile network fails or WebGL is unavailable, the nearby/list view remains 100% functional and keyboard-accessible.
- **Geolocation privacy**: Coordinates from browser `navigator.geolocation` are never persisted to the database; they are used ephemerally for map centering and nearby radius queries.

---

## 8. What's Left to the Builder

- Visual world, typography, color tokens, and `DESIGN.md` (to be established via Impeccable `new-work` with comp-first for `/` and code-first for app screens after this spec is approved).
- Exact UI primitive library choice (e.g., Radix/Base UI or shadcn/ui components) and icon pack.
- Test runner setup (Vitest for schema/validation/RPC unit tests + Playwright for key user journeys).
- Exact pagination page sizes, cache TTLs for `/api/geocode`, and toast/notification UX details.
