# ADR-0003: Hybrid API Contract Strategy (Supabase Direct + Versioned HTTP/Edge)

- **Status:** Proposed (Pending Approval)
- **Date:** 2026-12-01
- **Deciders:** RHYVIA Engineering
- **Related Docs:** [API_CONTRACT_PLAN.md](../../API_CONTRACT_PLAN.md), [BACKEND_READINESS.md](../../BACKEND_READINESS.md), [SHARED_SYSTEM_ARCHITECTURE.md](../../SHARED_SYSTEM_ARCHITECTURE.md)

---

## Context

In `/srv/antigravity/maimap`, all 15 PostgreSQL tables already enforce Row-Level Security (RLS) and column-immutability triggers (`guard_*`), 10 hardened `SECURITY DEFINER` RPCs handle spatial search/moderation/song search, 2 Storage buckets enforce UID-scoped uploads, and 4 public GET endpoints exist under `app/api/**`. However, all **32 exported Server Actions** (29 authenticated + 3 auth entrypoints; see [SERVER_ACTIONS_MIGRATION_MATRIX.md](../../SERVER_ACTIONS_MIGRATION_MATRIX.md)) live in `actions/*.ts`, which mobile clients cannot call.

We need a clean, secure, low-overhead API architecture that avoids duplicating the entire backend into a brand-new BFF while closing all security and orchestration gaps currently living in `actions/*.ts`.

## Decision

Adopt a **Hybrid Direct-Supabase + Targeted HTTP/Edge Contract**:

1. **Direct Supabase PostgREST + `SECURITY DEFINER` RPCs (Primary Data Plane):**
   - Public and authenticated reads (`games`, `venues`, `venue_cabinets`, `venue_photos`, `venue_revisions`, `forum_*`, `profiles`) and simple single-table RLS-guarded writes go directly to Supabase via `supabase-kt` / `supabase-swift`.
   - Multi-step business mutations and privileged moderation workflows are promoted into atomic `SECURITY DEFINER` (`SET search_path = public, extensions`) PostgreSQL RPCs (`CAP-4`: `toggle_forum_vote`, `mod_update_problem_report`, `mod_resolve_content_flag`, `mod_upsert_song`, `mod_upsert_game`) alongside the 10 existing RPCs.
   - Abuse controls (rate limiting on `forum_threads`, `forum_posts`, `problem_reports`) live in PostgreSQL triggers (`CAP-2`), and write retries use `client_request_id UUID` partial unique indexes (`CAP-3`).
2. **Direct Supabase Storage Uploads:**
   - Media uploads (`venue-media`, `report-media`) go directly from mobile clients to Supabase Storage under Storage RLS (`<uid>/...`), avoiding double-hopping 25 MB videos through Next.js serverless functions.
3. **Targeted HTTP & Supabase Edge Functions (Only Where Server Privilege or External Proxying Is Needed):**
   - `GET /api/geocode` (existing Photon proxy with server-side caching/rate-limiting).
   - `GET /api/v1/meta` (`CAP-5`: app version gate & feature flags).
   - `POST /functions/v1/account-delete` & `GET /functions/v1/account-export` (`CAP-1`: requires `service_role` to remove `auth.users`).
   - `POST /functions/v1/dispatch-push` (`CAP-6`, M6: holds FCM/APNs credentials).
4. **Contract Governance:**
   - Maintain `docs/api/openapi.yaml` (OpenAPI 3.1) + shared golden JSON fixtures (`docs/api/fixtures/*.json`) validated in CI with `redocly lint` and `oasdiff breaking`.

## Alternatives Considered

| Alternative | Why Rejected |
| :--- | :--- |
| **Build a Full Custom REST/GraphQL BFF Wrapping Every Table** | Duplicates 15 tables, 10+ RPCs, and RLS policies; adds latency and cold-start costs; forces large media uploads through Next.js/Cloudflare Worker body-size limits; slows time-to-MVP dramatically. |
| **Expose Next.js Server Actions to Mobile** | Unsupported private RSC wire protocol tied to Next.js build hashes and cookies; brittle across web deployments. |
| **Put Multi-Step Moderation/Vote Logic in Mobile Clients** | Causes partial-write corruption on flaky mobile connections and diverges across Android, Apple, and Web. |

## Consequences

- **Zero backend rewrite:** Reuses 100% of existing RLS, PostGIS spatial RPCs, `pg_trgm` song search, and Storage buckets.
- **Stronger security for Web too:** Moving forum rate limiting from an in-memory `Map` into PostgreSQL triggers hardens the web app across serverless instances as well.
- **Requires SQL discipline:** Every new table/RPC must pass `tests/supabase/migrations.test.ts` (RLS enabled, `search_path` pinned, explicit `auth.uid()`/`is_moderator()` checks).

## Maintenance Implications

- Additive-only expand-and-contract migrations for at least 2 minor mobile releases / 90 days.
- Both mobile apps run contract deserialization unit tests against `docs/api/fixtures/*.json` on every PR.
