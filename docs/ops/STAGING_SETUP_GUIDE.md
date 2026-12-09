# RHYVIA Staging Environment Setup & Verification Runbook (`PRE-04` / `PRE-05`)

> **Scope:** Cloud staging operation on the existing Vercel staging project (`rhyvia-staging` -> `https://rhyvia-staging.vercel.app`) connected to RHYVIA's **single shared Supabase project** (`dfngybicrsbgbdwcefin`).
> **Authoritative Domain Policy:**
> - **Production:** `https://rhyvia.fishu.io.vn`
> - **Staging:** `https://rhyvia-staging.vercel.app`
> - **Local development:** `http://localhost:3000`
> - The owner operates only `fishu.io.vn` (primary) and `fishutechno.id.vn` (secondary). Do **not** purchase, register, or introduce additional domains or DNS zones.
> **Shared-Database Blast-Radius Rule:** RHYVIA uses **ONE** Supabase project (`dfngybicrsbgbdwcefin`) shared across Web, Android, and Apple (local, staging, and production). Do **not** create a second Supabase project. Every DDL change, migration, Auth edit, or data mutation affects production immediately and requires explicit owner approval plus a verified pre-migration encrypted backup. Never run destructive staging tests, `supabase db reset`, or `supabase/rollback.sql` against `dfngybicrsbgbdwcefin`.

Historical baseline note: [`POST_PR11_STABILITY_BASELINE.md`](./POST_PR11_STABILITY_BASELINE.md) preserves the `2026-12-06T02:27Z` read-only snapshot prior to PR #13, PR #14, and the `2026-12-06` coordinated migration window.

---

## 1. Single-Project Supabase Architecture (`dfngybicrsbgbdwcefin`)

1. **Single Shared Project:** Use the existing Supabase project `dfngybicrsbgbdwcefin` (`ap-northeast-1`, PostgreSQL `17.12`). Do **not** provision a separate staging Supabase project or paid subscription.
2. **Blast-Radius Controls:**
   - All `public.*`, `auth.*`, `storage.*` schemas, Edge Functions, and Auth SMTP settings are project-wide across local, `https://rhyvia-staging.vercel.app`, and `https://rhyvia.fishu.io.vn`.
   - **No destructive staging tests:** Never run `supabase db reset`, destructive rollback drills, or automated E2E/load signup tests against `dfngybicrsbgbdwcefin`.
   - **Disposable test accounts only:** Manual staging Auth/account QA must use owner-controlled disposable test accounts (e.g., `+` aliases) and clean up only those disposable rows afterward; never alter real user data.
   - **Owner approval required:** Every schema migration, Auth setting change, or Edge Function redeployment on `dfngybicrsbgbdwcefin` requires explicit owner approval and a verified encrypted backup first (see [`DISASTER_RECOVERY_RUNBOOK.md`](./DISASTER_RECOVERY_RUNBOOK.md)).
   - **Isolated local drills:** Schema/RLS/rollback and DR verification run strictly against ephemeral local Docker containers (`npm run test:db-security`, `npm run test:dr-drill`).

---

## 2. Vercel Staging Project (`rhyvia-staging` -> `https://rhyvia-staging.vercel.app`)

1. Use the existing **`rhyvia-staging`** Vercel project attached to `fishuvn/RHYVIA` (kept separate from the production `rhyvia` Vercel project).
2. Configure **Production-scope** environment variables on `rhyvia-staging` for the staging alias `https://rhyvia-staging.vercel.app` (keys only — never commit secret values):
   - `NEXT_PUBLIC_SITE_URL` = `https://rhyvia-staging.vercel.app`
   - `NEXT_PUBLIC_SUPABASE_URL` = `https://dfngybicrsbgbdwcefin.supabase.co`
   - `NEXT_PUBLIC_SUPABASE_ANON_KEY` = `<SUPABASE_ANON_KEY_FOR_dfngybicrsbgbdwcefin>`
   - `NEXT_PUBLIC_MAP_STYLE_URL` = `https://tiles.openfreemap.org/styles/liberty` (optional override; defaults to OpenFreeMap Daylight/Night)
   - Turnstile verification (required on Vercel because `VERCEL=1` + `NODE_ENV=production` fails closed unless configured):
     - `NEXT_PUBLIC_TURNSTILE_SITE_KEY`
     - `CLOUDFLARE_TURNSTILE_SECRET_KEY`
     - `CLOUDFLARE_TURNSTILE_ALLOWED_HOSTNAMES` = `rhyvia-staging.vercel.app`
     - `RHYVIA_TURNSTILE_ENFORCE` = `true` (or explicit owner-approved staging override)
3. Preserve **Vercel Authentication Protection** on unrelated Preview deployments; deploy only owner-approved commits to `rhyvia-staging` Production so `https://rhyvia-staging.vercel.app` serves verified builds without globally disabling Preview protection.
4. No custom staging DNS zone or domain transfer is required for `https://rhyvia-staging.vercel.app`. Confirm endpoint resolution after an approved deployment:
   ```bash
   curl -fsSI https://rhyvia-staging.vercel.app/api/v1/meta
   curl -fsSI https://rhyvia-staging.vercel.app/api/v1/health?strict=1
   ```

---

## 3. Shared Supabase Auth Redirect Allowlists & TinoMail SMTP (`dfngybicrsbgbdwcefin`)

Because Supabase Auth URL configuration and SMTP are **project-wide** on `dfngybicrsbgbdwcefin`, do not remove production/local entries when maintaining staging entries, and do not modify Auth or SMTP settings without explicit owner approval.

- **Exact Redirect URL Allowlist (no wildcard `*.vercel.app` patterns):**
  - `https://rhyvia.fishu.io.vn/auth/callback`
  - `https://rhyvia.fishu.io.vn/auth/reset-password`
  - `https://rhyvia-staging.vercel.app/auth/callback`
  - `https://rhyvia-staging.vercel.app/auth/reset-password`
  - `http://localhost:3000/auth/callback`
  - `http://localhost:3000/auth/reset-password`
  - Mobile custom schemes (`rhyvia-staging://auth/callback`, `rhyvia-dev://auth/callback`, and production mobile scheme when mobile releases)
- **Site URL (Immutable Production Canonical):** Always keep Supabase Auth `Site URL` set to `https://rhyvia.fishu.io.vn`. Never change the global `Site URL` to staging, Preview, localhost, or a deployment-specific Vercel hostname; use explicit environment-specific redirect URLs (`emailRedirectTo` / `redirectTo`) from the allowlist above instead.
- **Transactional SMTP (Existing TinoMail on `fishu.io.vn`):**
  - Uses existing TinoMail SMTP (`smtp.tino.vn:587`, STARTTLS, sender `RHYVIA <noreply@fishu.io.vn>`).
  - GoTrue enforces `30` emails/hour and a `60s` per-user cooldown across all environments sharing `dfngybicrsbgbdwcefin`. Never run automated signup/reset load tests against `dfngybicrsbgbdwcefin`; restrict manual email QA strictly to owner-controlled mailboxes so zero bounces hit `fishu.io.vn`.
- **OAuth Providers (Shared Project):**
  - Do **not** create separate staging OAuth applications without explicit owner approval.
  - Current shared Auth provider state (`2026-12-06` read-only audit): Discord enabled (`external_discord_enabled: true`); Google disabled (`external_google_enabled: false`). Coordinate any OAuth callback/provider changes explicitly with the owner.

---

## 4. Shared Edge Functions (`dfngybicrsbgbdwcefin`)

Functions located under `supabase/functions/` and deployed on `dfngybicrsbgbdwcefin`:
1. `account-delete` (`POST /functions/v1/account-delete`, `verify_jwt = true`)
2. `account-export` (`GET /functions/v1/account-export`, `verify_jwt = true`)
3. `dispatch-push` (`POST /functions/v1/dispatch-push`, `verify_jwt = false`, `X-Rhyvia-Webhook-Secret`)

Shared-project Edge Function rules:
- Do **not** configure separate second-project Edge Function secrets or redeploy functions without owner approval.
- Keep `PUSH_DRY_RUN=true` until explicit mobile push launch approval.
- Defense-in-depth origin guard (NOT database isolation): `RHYVIA_ACCOUNT_LIFECYCLE_BLOCKED_ORIGINS` (and optional `RHYVIA_STAGING_TEST_USER_IDS` allowlist) only restricts browser requests carrying a matching `Origin` or `Referer` header (e.g., `https://rhyvia-staging.vercel.app`). It does **not** isolate the shared `dfngybicrsbgbdwcefin` database, does **not** block requests without `Origin`/`Referer` headers (such as native mobile clients or direct HTTP tools), and test-account allowlisting does not establish database isolation. Provisioning a separate Supabase staging project is a long-term architecture option requiring explicit owner authorization, not a substitute for these shared-project controls today.

---

## 5. Staging Environment Variable Inventory (Keys Only)

| Surface | Key Name | Required? | Notes |
| :--- | :--- | :---: | :--- |
| **Web (`rhyvia-staging` Vercel Prod scope)** | `NEXT_PUBLIC_SITE_URL` | Yes | `https://rhyvia-staging.vercel.app` |
| **Web (`rhyvia-staging` Vercel Prod scope)** | `NEXT_PUBLIC_SUPABASE_URL` | Yes | `https://dfngybicrsbgbdwcefin.supabase.co` |
| **Web (`rhyvia-staging` Vercel Prod scope)** | `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Yes | Shared project anon key only (never `service_role`) |
| **Web (`rhyvia-staging` Vercel Prod scope)** | `NEXT_PUBLIC_MAP_STYLE_URL` | Optional | Defaults to OpenFreeMap `liberty` / `dark` |
| **Web (`rhyvia-staging` Vercel Prod scope)** | `NEXT_PUBLIC_TURNSTILE_SITE_KEY`, `CLOUDFLARE_TURNSTILE_SECRET_KEY`, `CLOUDFLARE_TURNSTILE_ALLOWED_HOSTNAMES`, `RHYVIA_TURNSTILE_ENFORCE` | Yes (on Vercel) | Scope allowed hostnames to `rhyvia-staging.vercel.app` |
| **Supabase Edge (`dfngybicrsbgbdwcefin`)** | `RHYVIA_PUSH_WEBHOOK_SECRET`, `RHYVIA_CANONICAL_ORIGIN`, `PUSH_DRY_RUN` | Existing | Managed on `dfngybicrsbgbdwcefin`; keep `PUSH_DRY_RUN="true"` |
| **Android / Apple (separate repos)** | `STAGING_SUPABASE_URL` / `RHYVIA_SUPABASE_URL`, anon key | Separate track | Configured in independent `rhyvia-android` and `rhyvia-apple` repos |

---

## 6. Migration Lineage & Local-Only Rollback Drill Policy

All 14 SQL migrations (`202611290001` through `202612050001`) are verified in `supabase/migrations/` and were applied to `dfngybicrsbgbdwcefin` during the owner-approved `2026-12-06` maintenance window (`14/14` in `supabase_migrations.schema_migrations`):
- `202611290001_extensions_and_core.sql` through `202612020003_m8_media_infrastructure.sql`
- `202612030001_gate_e1_security_hardening.sql` (Gate E1)
- `202612040001_gate_e2_shield_privacy_rls.sql` (Gate E2.1 Shield)
- `202612040002_gate_e2_3_outbox_bucket_scoping.sql` (Gate E2.3)
- `202612040003_gate_e_media_deletion_auth_hardening.sql` (Gate E Media Auth)
- `202612050001_gate_e_a3_public_privacy_hardening.sql` (Gate E A3)

**Mandatory Safety Rules:**
1. **Never run rollback drills against `dfngybicrsbgbdwcefin`.** Execute paired down-migration and DR drills strictly in ephemeral local Docker containers (`PG_TEST_IMAGE=postgis/postgis:17-3.5-alpine npm run test:db-security` and `npm run test:dr-drill`).
2. **Future shared-DB migrations:** Require (a) verified pre-migration encrypted backup + local PG 17 restore check, (b) explicit owner approval, and (c) coordinated Web + Edge Function deployment so clients and schema never drift.
3. Note: [`scripts/staging-migrate.mjs`](../../scripts/staging-migrate.mjs) and [`config/staging.env.template.json`](../../config/staging.env.template.json) are fail-closed guard utilities designed for a hypothetical dedicated staging project ref; **no separate staging Supabase database currently exists** (`dfngybicrsbgbdwcefin` is the sole shared production-impacting database). Do not bypass those guards against `dfngybicrsbgbdwcefin` and do not assume any "staging migration" is isolated from production.

---

## 7. Non-Destructive Post-Deployment Smoke-Test Checklist (`https://rhyvia-staging.vercel.app`)

Run read-only HTTP checks after an owner-approved staging deployment (zero destructive DB writes):

- [ ] `GET https://rhyvia-staging.vercel.app/api/v1/health?strict=1` returns `200` (`status: "healthy"`, `checks.database.status: "ok"`) with `Cache-Control: private, no-store, max-age=0` and `X-Request-Id`.
- [ ] `GET https://rhyvia-staging.vercel.app/api/v1/meta` returns `200` with `canonicalDomain: "https://rhyvia.fishu.io.vn"`, `mapStyles.light` / `mapStyles.dark`, `featureFlags.videoReportsEnabled: false`, and `X-Request-Id`.
- [ ] `GET https://rhyvia-staging.vercel.app/api/venues/bounds` returns `200` with `Cache-Control: public, s-maxage=30, stale-while-revalidate=120`; `GET https://rhyvia-staging.vercel.app/api/venues/nearby` returns `200` with `Cache-Control: private, no-store, max-age=0` (protects user GPS coordinates).
- [ ] Omitted `status` on `/api/venues/nearby` matches `/api/venues/bounds` (`active` + `temporarily_closed`, excludes `permanently_closed`); invalid `status=invalid` returns `400` (`no-store` on bounds; `private, no-store, max-age=0` on nearby).
- [ ] Antimeridian-crossing bounds (`minLng=178&maxLng=-178`) return venues on both sides of `±180°`.
- [ ] `GET https://rhyvia-staging.vercel.app/api/venues/<slug>` returns `200` with zero `reporter_id`, `uploaded_by`, `verified_by`, or internal moderation fields.
- [ ] `/map`, `/forum`, `/privacy`, `/terms`, `/auth/login` (with "Forgot password?" trigger), and `/auth/reset-password` return `200`.
- [ ] Unauthenticated `POST /functions/v1/account-delete`, `GET /functions/v1/account-export`, and `POST /functions/v1/dispatch-push` on `dfngybicrsbgbdwcefin` return `401`.
- [ ] Owner-supervised disposable-account QA only (never automated load): signup confirmation -> forgot-password -> PKCE `/auth/callback` -> `/auth/reset-password` -> login with new password, plus read-only `account-export` verification.

---

## 8. Vercel Deployment Branch Constraints

- **Self-hosted typography:** `app/layout.tsx` loads Bricolage Grotesque, Public Sans, and JetBrains Mono from local variable `.woff2` assets in `app/fonts/` via `next/font/local` (zero build-time `next/font/google` network calls).
- **Staging deployments** follow the `staging` branch on `rhyvia-staging`. Its ignored-build command skips other branches. Keep the staging branch's `vercel.json` free of the staging deployment block when integrating updates from `main`. Verify the live staging alias and commit SHA before smoke checks.
- **Shared backend** changes require the separate release procedure in Section 6. A web deployment does not apply migrations or deploy Edge Functions.
- `main` remains the Production branch and is never deployed by staging runs.
