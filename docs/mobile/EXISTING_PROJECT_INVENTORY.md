# Existing RHYVIA Project Inventory

**Repository:** `/srv/antigravity/maimap` (GitHub remote redirected to `fishuvn/RHYVIA`)  
**Inspected Commit:** `76ce9fc`  
**Verification Baseline:** `npm run lint` (`0` errors), `npm run typecheck` (`0` errors), `npm test` (`22/22` suites, `104/104` tests) `[VERIFIED]`

---

## 1. Technology & Service Inventory

| Component / Service | Current Implementation | Purpose in Web App | Reuse on Mobile? |
| :--- | :--- | :--- | :--- |
| **Framework** | Next.js 16.2.4 (App Router + `proxy.ts`) + React 19 + TypeScript 5 (`strict: true`) | SSR/RSC web UI, 4 public Route Handlers, **32** Server Actions (29 auth + 3 public auth entrypoints) | **Partial:** Reuse public `/api/*` endpoints & host Universal/App Links on `https://rhyvia.app`; do **not** wrap web UI in WebViews. See [SERVER_ACTIONS_MIGRATION_MATRIX.md](./SERVER_ACTIONS_MIGRATION_MATRIX.md). |
| **Styling & Design System** | Tailwind CSS v4 (`app/globals.css`, `DESIGN.md`) | Daylight & Night Editorial Cartography tokens, WCAG 2.2 AA | **Tokens reused:** Mirror exact hex tokens, typography scale, status semantics in Material 3 & SwiftUI. |
| **Database** | Supabase PostgreSQL + PostGIS + `pg_trgm` | 15 relational/spatial tables, RLS policies, 10 `SECURITY DEFINER` RPCs | **100% Reused:** Single shared database for Web, Android, and Apple. |
| **Authentication** | Supabase Auth (`@supabase/ssr`, `@supabase/supabase-js`) | Email/password, Discord OAuth, Google OAuth, PKCE `/auth/callback` | **100% Reused:** Via official `supabase-kt` (Android) and `supabase-swift` (Apple) PKCE flows. |
| **Media Storage** | Supabase Storage (`venue-media`, `report-media`) | Direct browser uploads with user-folder RLS (`{uid}/{uuid}.{ext}`) | **100% Reused:** Native apps upload directly via Supabase Storage SDK with identical path & MIME rules. |
| **Maps & Vector Tiles** | MapLibre GL JS 5.24.1 + OpenFreeMap (`liberty` / `dark`) | Interactive global vector map, clustering, live GPS beacon, theme switching | **Tiles & styles 100% reused:** Native MapLibre SDKs load identical OpenFreeMap style URLs. |
| **Geocoding** | Photon (`photon.komoot.io`) proxied via `app/api/geocode/route.ts` | City/district/address autocomplete with LRU cache & 30 req/min IP rate limit | **Reused via RHYVIA proxy:** Mobile calls RHYVIA's `/api/geocode` (avoiding direct Photon rate-limit exposure). |
| **Validation** | Zod 3.24.2 (`lib/validation/schemas.ts`, `lib/media/validation.ts`, `lib/songs/importer.ts`) | Shared input validation rules & bulk JSON song normalization | **Rules mirrored:** Keep DB constraints as source of truth; mirror client validation in Kotlin/Swift. |
| **Markdown Safety** | Custom AST sanitizer (`lib/markdown/sanitize.ts`) + `SafeMarkdownBody.tsx` | Zero-HTML XSS-safe forum rendering (`https://` links only, no raw HTML) | **Rules mirrored:** Native Markdown renderers (no WebView HTML injection, `https://`-only link allowlist). |
| **Testing** | Vitest 3.2.7 + Testing Library (`jsdom`) — 22 suites, 104 tests | Pure logic, component behavior, `/api/geocode`, SQL migration/RLS/RPC invariants | **Expanded:** Keep SQL contract tests in `maimap`; add native unit/UI/contract tests per mobile repo. |
| **Hosting** | Vercel primary target (portable to Cloudflare OpenNext) | Hosts web app + public `/api/*` + `.well-known/*` link verification | **Reused:** Hosts `/api/geocode`, `/api/v1/meta`, account-deletion web fallback, and AASA/assetlinks. |
| **CI/CD** | None (`.github/workflows/` absent) | Manual local verification (`npm run lint/typecheck/test/build`) | **Must be created** for web + both mobile repositories. |

---

## 2. Database Schema & Server Logic Inventory (`supabase/migrations/`)

### Tables (15 total — ALL have RLS enabled `[VERIFIED]`)
1. `public.profiles` — User identity (`username`, `display_name`, `avatar_url`, `bio`, `home_country`, `role` in `user|moderator|admin`, `is_banned`, `created_at`, `updated_at`). Trigger `handle_new_user()` creates row on signup; `guard_profile_update()` blocks non-admin role/ban tampering.
2. `public.games` — Extensible rhythm-game catalog (14 canonical games seeded in `supabase/seed.sql`: `maimai-dx`, `chunithm`, `ongeki`, `sound-voltex`, `ddr`, `beatmania-iidx`, `taiko-no-tatsujin`, `pump-it-up`, `wacca`, `jubeat`, `popn-music`, `gitadora`, `groove-coaster`, `dancerush-stardom`).
3. `public.venues` — Arcade locations with PostGIS `location geography(Point, 4326)`, `slug`, `name`, `address`, `city`, `region`, `country_code`, `lat`, `lng`, `hours_text`, `website_url`, `notes`, `status` (`active|temporarily_closed|permanently_closed`), `is_verified`, `verified_at`, `verified_by`.
4. `public.venue_cabinets` — Per-venue machine units (`game_id`, `label`, `version_edition`, `payment_type`, `price_amount`, `price_currency`, `condition`, `condition_note`, `last_confirmed_at`, `last_confirmed_by`). Protected by `guard_venue_cabinet_update()`.
5. `public.venue_photos` — Categorized real venue photos (`venue_id`, optional `cabinet_id`, `uploaded_by`, `media_url`, `caption`, `photo_type` in `cabinet|atmosphere|entrance|other`, `is_cover`). Synced automatically on new-venue approval via `sync_approved_venue_photos()`.
6. `public.problem_reports` — Instant player reports (`venue_id`, optional `cabinet_id`, `reporter_id`, `category`, `severity`, `title`, `description`, optional paired `media_url` + `media_type` in `image|video`, `status`, `resolution_note`). Protected by `guard_problem_report_update()` and `guard_problem_report_media_update()`.
7. `public.venue_change_requests` — Moderated `create_venue` / `update_venue` / `cabinet_change` queue with `base_revision_id`, `payload` JSONB, `reason`, `status`, `review_note`.
8. `public.venue_revisions` — Append-only immutable audit log (`prevent_venue_revisions_update()` trigger blocks edits/deletes).
9. `public.forum_categories` — 5 seeded global categories (`general`, `arcade-hunting`, `hardware-tech`, `events-meetups`, `site-feedback`).
10. `public.forum_threads` — Global, venue-linked (`venue_id`), and game-tagged (`game_id`) threads (`is_pinned`, `is_locked`, `is_hidden`, `reply_count`, `last_activity_at`).
11. `public.forum_posts` — Nested replies (`parent_post_id` validated via `validate_forum_post_parent()`, `sync_thread_reply_stats()` trigger).
12. `public.forum_votes` — Upvotes on threads or posts (`target_type`, `target_id`, `user_id`).
13. `public.content_flags` — Moderation flags on `thread`, `post`, or `problem_report`.
14. `public.songs` — Per-game song entries (`game_id`, `external_id`, `title`, `artist`, `genre`, `bpm_text`, `version_added`, `release_date`, `jacket_url`, `youtube_url`, `is_deleted`).
15. `public.song_charts` — Per-song chart entries (`song_id`, `chart_type`, `difficulty`, `level_display`, `level_value`, `note_designer`, `total_notes`, `youtube_url`).

### PostgreSQL RPCs (10 `SECURITY DEFINER`, `search_path`-pinned `[VERIFIED]`)
| RPC | Caller Permission | Purpose |
| :--- | :--- | :--- |
| `search_nearby_venues` | Public (`anon`, `authenticated`) | PostGIS `ST_DWithin` radius search with game/verified/working/keyword filters |
| `get_venues_in_bounds` | Public (`anon`, `authenticated`) | Spatial bounding-box search with antimeridian wrap support |
| `search_songs` | Public (`anon`, `authenticated`) | Full-text + `pg_trgm` song/chart search, level range, sort, pagination |
| `confirm_cabinet_working` | Authenticated non-banned | Updates `last_confirmed_at`/`last_confirmed_by` and restores `unknown` -> `working` |
| `approve_venue_change_request` | Moderator / Admin | Atomically creates/updates venue or applies cabinet diff, enforces `base_revision_id`, writes `venue_revisions` |
| `reject_venue_change_request` | Moderator / Admin | Marks pending change request rejected with required `review_note` |
| `mod_update_venue` | Moderator / Admin | Direct moderator venue metadata update with revision logging |
| `set_venue_verified` | Moderator / Admin | Toggles venue verification status + timestamp |
| `revert_venue_revision` | Moderator / Admin | Reverts venue to prior revision snapshot and logs `reverted` revision |
| `set_user_ban` | Admin only | Bans/unbans user (with admin self-protection) and optionally hides forum posts |

---

## 3. Existing Web Routes & Mutation Surface

- **Public Pages (SSR/RSC):** `/`, `/map`, `/venues/[slug]`, `/songs`, `/forum`, `/forum/[id]`, `/auth/login`, `/auth/register`.
- **Authenticated Pages (guarded by `proxy.ts`):** `/profile` (4 tabs: Info, Security, Linked Services, Content Published), `/venues/new`.
- **Role-Gated Pages (`proxy.ts` + server guard):** `/mod` (6 tabs: Venue Requests, Problem Reports, Forum Flags, Song Database, plus Admin-only Game Catalog & Users/Roles).
- **Public HTTP Route Handlers (4):** `GET /api/venues/bounds`, `GET /api/venues/nearby`, `GET /api/songs`, `GET /api/geocode` (+ `GET /auth/callback` for web PKCE).
- **Next.js Server Actions (31 across 7 files in `actions/`):** `auth.ts` (4), `profile.ts` (5), `forum.ts` (6), `reports.ts` (3), `venue-changes.ts` (3), `venue-photos.ts` (2), `moderation.ts` (9).

---

## 4. Known Technical Debt & Spec-vs-Code Findings `[VERIFIED]`

1. **In-memory rate limiting only (`app/api/geocode/route.ts`, `actions/forum.ts`)**: Per-instance `Map`; resets on cold starts and does not protect direct mobile PostgREST writes to `forum_threads`/`forum_posts`.
2. **Compound moderation logic trapped in Next.js Server Actions**: `updateProblemReportModAction`, `resolveContentFlagAction`, `upsertSongAction`, `bulkImportSongsAction`, and `upsertGameAction` execute multi-table writes sequentially inside `actions/moderation.ts` rather than atomic Postgres RPCs.
3. **No OpenAPI spec, no API versioning, no CI workflow**: Tracked in `docs/QUALITY_SCORE.md`.
4. **Direct Supabase queries in 2 pages**: `app/profile/page.tsx` and `app/venues/new/page.tsx` query Supabase directly instead of `lib/data/*` (low impact on mobile, tracked in `docs/QUALITY_SCORE.md`).
5. **Large web client components**: `VenueDetailClient.tsx` (~1,199L), `ModConsoleClient.tsx` (~1,190L), `MapExplorer.tsx` (~1,130L) — web-only, serve as behavioral references for mobile screen specs.
6. **External map link**: Venue detail page opens external directions in Google Maps (`https://www.google.com/maps/search/?api=1&query=...`) while embedded interactive map stays 100% MapLibre + OpenFreeMap.
7. **Geocoder User-Agent**: `app/api/geocode/route.ts:14` still sends `RHYVIA/1.0 (https://github.com/fishuvn/maimap)` — minor rename opportunity to `fishuvn/RHYVIA` when updating backend.
