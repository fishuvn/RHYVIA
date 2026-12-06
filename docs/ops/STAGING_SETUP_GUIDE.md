# RHYVIA Staging Environment Setup & Verification Runbook (`PRE-04` / `PRE-05`)

> **Scope:** Cloud staging bring-up for `https://staging.rhyvia.app` and dedicated Supabase staging project `rhyvia-staging`.
> **Observed Interim State (`2026-12-06`):** `staging.rhyvia.app` has no DNS records yet; interim preview host `https://rhyvia-staging.vercel.app` is still serving stale `origin/staging` commit `4b6e820` (pre-M7.9/M8/PR #11) and shares Supabase project `dfngybicrsbgbdwcefin`. See [`POST_PR11_STABILITY_BASELINE.md`](./POST_PR11_STABILITY_BASELINE.md).
> **Strict Safety Rule:** Target staging must be 100% isolated from production. Never reuse production credentials, never copy production user data, and never run destructive/unapproved commands against `dfngybicrsbgbdwcefin`.

Machine-readable placeholder template: [`config/staging.env.template.json`](../../config/staging.env.template.json)
Target safety guard CLI: [`scripts/staging-migrate.mjs`](../../scripts/staging-migrate.mjs)

---

## 1. Dedicated Supabase Staging Project (`rhyvia-staging`)

1. Sign in to the Supabase Dashboard and create a **new, dedicated project** named `rhyvia-staging` in the intended staging region (e.g. `ap-southeast-1` or `us-east-1`).
2. Record the generated 20-character lowercase project ref (`<STAGING_PROJECT_REF>`). Confirm it is **different** from any production project ref and different from any unclassified local ref.
3. Generate a staging-scoped personal/CI access token (`SUPABASE_ACCESS_TOKEN`) or log in interactively (`supabase login`) on an operator machine.
4. Keep staging database data disposable (seeded canonical games/categories from `supabase/seed.sql` plus synthetic test venues only — zero real user PII).

---

## 2. Vercel Staging Project / Environment (`https://staging.rhyvia.app`)

1. Create a dedicated Vercel staging project or an isolated **Staging** environment attached to `fishuvn/RHYVIA` (do not attach `staging.rhyvia.app` to the Production environment or share Production env vars).
2. Configure **Staging-scoped** environment variables only:
   - `NEXT_PUBLIC_SITE_URL` = `https://staging.rhyvia.app`
   - `NEXT_PUBLIC_SUPABASE_URL` = `https://<STAGING_PROJECT_REF>.supabase.co`
   - `NEXT_PUBLIC_SUPABASE_ANON_KEY` = `<STAGING_SUPABASE_ANON_KEY>`
   - `NEXT_PUBLIC_MAP_STYLE_URL` = `https://tiles.openfreemap.org/styles/liberty` (optional override; defaults to OpenFreeMap Daylight/Night)
3. Bind custom domain `staging.rhyvia.app` to the Staging environment only.

---

## 3. DNS Requirements for `staging.rhyvia.app`

Current observed baseline: `rhyvia.app` nameservers point to registrar parking (`apollo.dns-parking.com`, `athena.dns-parking.com`), and `staging.rhyvia.app` has no DNS records.

1. Transfer authoritative DNS for `rhyvia.app` to the chosen DNS provider (e.g. Cloudflare DNS).
2. Create the staging record only:
   - **Type:** `CNAME`
   - **Name:** `staging` (`staging.rhyvia.app`)
   - **Target:** `<VERCEL_STAGING_CNAME_TARGET>` (typically `cname.vercel-dns.com` or project-specific Vercel CNAME)
   - **Proxy / TLS:** DNS-only during initial Vercel TLS certificate issuance; verify HTTPS certificate covers `staging.rhyvia.app`.
3. Confirm resolution before running Auth or API smoke tests:
   ```bash
   dig +short CNAME staging.rhyvia.app
   curl -fsSI https://staging.rhyvia.app/api/v1/meta
   ```

---

## 4. Supabase Auth Redirect Allowlists (Staging)

In Supabase Dashboard (`rhyvia-staging` -> **Authentication -> URL Configuration**):

- **Site URL:** `https://staging.rhyvia.app`
- **Additional Redirect URLs:**
  - `https://staging.rhyvia.app/auth/callback`
  - `https://staging.rhyvia.app/auth/reset-password`
  - `rhyvia-staging://auth/callback`
  - `rhyvia-dev://auth/callback`
  - `http://localhost:3000/auth/callback`
- **Do NOT add** `https://rhyvia.app/**` or `rhyvia://**` (production) to the staging project.

---

## 5. Discord & Google OAuth Setup (Staging-Only Apps)

Create **separate staging OAuth applications** (never reuse production OAuth client secrets):

- **Supabase Staging Callback URI (register in both providers):**
  `https://<STAGING_PROJECT_REF>.supabase.co/auth/v1/callback`
- **Discord Developer Portal (`RHYVIA Staging`):**
  - Configure OAuth2 Redirect URI -> `https://<STAGING_PROJECT_REF>.supabase.co/auth/v1/callback`
  - Enter staging Client ID & Secret into `rhyvia-staging` Supabase Auth -> Providers -> Discord.
- **Google Cloud Console (`RHYVIA Staging`):**
  - Configure Authorized JavaScript Origin -> `https://staging.rhyvia.app`
  - Configure Authorized Redirect URI -> `https://<STAGING_PROJECT_REF>.supabase.co/auth/v1/callback`
  - Enter staging Web Client ID & Secret into `rhyvia-staging` Supabase Auth -> Providers -> Google.

---

## 6. Android App Links & Apple Universal Links (Staging)

Staging web origin (`https://staging.rhyvia.app`) must serve valid `.well-known` association files for the staging mobile identifiers:

1. **Android App Links (`public/.well-known/assetlinks.json`):**
   - Staging package name: `app.rhyvia.android.staging` (defined in `rhyvia-android/app/build.gradle.kts`, `staging` flavor)
   - Add entry with `package_name: "app.rhyvia.android.staging"` and `sha256_cert_fingerprints: ["<STAGING_ANDROID_SIGNING_SHA256>"]` (separate from production release keystore).
   - Verify header `Content-Type: application/json` and HTTP `200` at `https://staging.rhyvia.app/.well-known/assetlinks.json`.
2. **Apple Universal Links (`public/.well-known/apple-app-site-association`):**
   - Staging bundle ID: `<APPLE_TEAM_ID>.app.rhyvia.apple.staging` (defined in `rhyvia-apple/Config/Staging.xcconfig`, entitlement `applinks:staging.rhyvia.app` in `Rhyvia.entitlements`).
   - Add `<APPLE_TEAM_ID>.app.rhyvia.apple.staging` to `applinks.details[0].appIDs`.
   - Verify HTTP `200` without redirects at `https://staging.rhyvia.app/.well-known/apple-app-site-association`.

---

## 7. Required Edge Functions & Secrets (Staging)

Functions located under `supabase/functions/`:
1. `account-delete` (`POST /functions/v1/account-delete`)
2. `account-export` (`GET /functions/v1/account-export`)
3. `dispatch-push` (`POST /functions/v1/dispatch-push`)

Required Staging Edge Function Secrets (`supabase secrets set --project-ref <STAGING_PROJECT_REF>`):
- Provided automatically by Supabase runtime: `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`
- Operator-configured staging secrets (never reuse production keys):
  - `RHYVIA_PUSH_WEBHOOK_SECRET` (random 32+ byte staging webhook secret)
  - `RHYVIA_CANONICAL_ORIGIN` = `https://staging.rhyvia.app`
  - `PUSH_DRY_RUN` = `true` (mandatory in staging until explicit test-device push approval)
  - Optional when testing sandbox push delivery: `FCM_SERVICE_ACCOUNT_JSON`, `APNS_KEY_ID`, `APNS_TEAM_ID`, `APNS_PRIVATE_KEY_P8`, `APNS_BUNDLE_ID` (`app.rhyvia.apple.staging`)

---

## 8. Complete Staging Environment Variable Inventory (Keys Only)

| Surface | Key Name | Required? | Notes |
| :--- | :--- | :---: | :--- |
| **Web (Vercel Staging)** | `NEXT_PUBLIC_SITE_URL` | Yes | `https://staging.rhyvia.app` |
| **Web (Vercel Staging)** | `NEXT_PUBLIC_SUPABASE_URL` | Yes | `https://<STAGING_PROJECT_REF>.supabase.co` |
| **Web (Vercel Staging)** | `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Yes | Staging anon key only (never `service_role`) |
| **Web (Vercel Staging)** | `NEXT_PUBLIC_MAP_STYLE_URL` | Optional | Defaults to OpenFreeMap `liberty` / `dark` |
| **Supabase Edge (`dispatch-push`)** | `RHYVIA_PUSH_WEBHOOK_SECRET` | Yes | Dedicated staging random secret |
| **Supabase Edge (`dispatch-push`)** | `RHYVIA_CANONICAL_ORIGIN` | Yes | `https://staging.rhyvia.app` |
| **Supabase Edge (`dispatch-push`)** | `PUSH_DRY_RUN` | Yes | Keep `"true"` in staging unless testing sandbox devices |
| **Supabase Edge (`dispatch-push`)** | `FCM_SERVICE_ACCOUNT_JSON` | Optional | Staging Firebase project only |
| **Supabase Edge (`dispatch-push`)** | `APNS_KEY_ID`, `APNS_TEAM_ID`, `APNS_PRIVATE_KEY_P8`, `APNS_BUNDLE_ID` | Optional | APNs sandbox (`app.rhyvia.apple.staging`) |
| **Android (`staging` Gradle flavor)** | `STAGING_SUPABASE_URL` | Yes | Passed via local Gradle property / CI secret |
| **Android (`staging` Gradle flavor)** | `STAGING_SUPABASE_ANON_KEY` | Yes | Staging anon key only |
| **Apple (`Config/Staging.xcconfig`)** | `RHYVIA_SUPABASE_URL` | Yes | `https:/$()/<STAGING_PROJECT_REF>.supabase.co` |
| **Apple (`Config/Staging.xcconfig`)** | `RHYVIA_SUPABASE_ANON_KEY` | Yes | Staging anon key only |
| **Operator Safety Guard** | `RHYVIA_STAGING_PROJECT_REF` | Yes | Explicit 20-char staging ref for `scripts/staging-migrate.mjs` |
| **Operator Safety Guard** | `RHYVIA_PROD_PROJECT_REF` | Recommended | Explicitly denylisted by staging scripts |

---

## 9. Staging Migration, Rollback & Re-Application Procedure

Always run through the staging target guard (`scripts/staging-migrate.mjs`) first. The script **never** loads `.env.local`, rejects production/unclassified refs, and defaults to `--dry-run`.

1. **Dry-run migration plan (zero remote side effects):**
   ```bash
   node scripts/staging-migrate.mjs \
     --operation migrate \
     --project-ref <STAGING_PROJECT_REF> \
     --origin https://staging.rhyvia.app \
     --dry-run
   ```
2. **Apply full migration sequence to `rhyvia-staging` (after explicit confirmation):**
   - `202611290001_extensions_and_core.sql`
   - `202611290002_forum_and_songs.sql`
   - `202611290003_rls_and_rpcs.sql`
   - `202611300001_media_attachments.sql`
   - `202612010001_mobile_readiness.sql` (M0)
   - `202612010002_notifications_v1.sql` (M0)
   - `202612020001_m3_venue_discovery.sql` (M3 + `M3.6-CONTRACT-01`)
   - `202612020002_harden_rpc_execute_grants.sql`
   - `202612020003_m8_media_infrastructure.sql` (M8)
   - `202612030001_gate_e1_security_hardening.sql` (Gate E1)
   - `202612040001_gate_e2_shield_privacy_rls.sql` (Gate E2.1 Shield)
   - `202612040002_gate_e2_3_outbox_bucket_scoping.sql` (Gate E2.3)
   - `202612040003_gate_e_media_deletion_auth_hardening.sql` (Gate E Media Auth)
   - `202612050001_gate_e_a3_public_privacy_hardening.sql` (Gate E A3)
   - `supabase/seed.sql` (14 canonical games + 5 forum categories; zero venues)
3. **Verify catalog invariants on `rhyvia-staging`:**
   - `public_tables_without_rls = 0`
   - `definer_rpcs_missing_pg_temp = 0`
   - `search_nearby_venues` and `get_venues_in_bounds` are `SECURITY INVOKER` with `search_path = public, extensions, pg_temp`, `p_status DEFAULT NULL`, and `EXECUTE` granted to `anon, authenticated, service_role` only.
4. **Execute paired rollback drill (staging only, on disposable data):**
   - Run `supabase/rollbacks/20261202_m3_venue_discovery_down.sql` and verify restoration of pre-M3 10-arg `search_nearby_venues` & 8-arg `get_venues_in_bounds`.
   - Run `supabase/rollbacks/20261201_mobile_readiness_down.sql` and verify M0 tables/RPCs are removed cleanly.
5. **Re-apply M0 + M3 migrations** (`202612010001`, `202612010002`, `202612020001`) and confirm final 11-arg signatures and grants match.

---

## 10. Post-Provisioning Smoke-Test Checklist

- [ ] `GET https://staging.rhyvia.app/api/v1/health?strict=1` returns `200` (`status: "healthy"`, `checks.database.status: "ok"`) with `Cache-Control: private, no-store, max-age=0` and `X-Request-Id`.
- [ ] `GET https://staging.rhyvia.app/api/v1/meta` returns `200` with `mapStyles.light` / `mapStyles.dark` and `featureFlags.videoReportsEnabled: false`.
- [ ] `GET https://staging.rhyvia.app/api/venues/bounds` returns `200` with `Cache-Control: public, s-maxage=30, stale-while-revalidate=120`; `GET https://staging.rhyvia.app/api/venues/nearby` returns `200` with `Cache-Control: private, no-store, max-age=0` (protects user GPS coordinates).
- [ ] Omitted `status` on `/api/venues/nearby` matches `/api/venues/bounds` (`active` + `temporarily_closed`, excludes `permanently_closed`); invalid `status=invalid` returns `400` (`no-store` on bounds; `private, no-store, max-age=0` on nearby).
- [ ] Antimeridian-crossing bounds (`minLng=178&maxLng=-178`) return venues on both sides of `±180°`.
- [ ] `GET https://staging.rhyvia.app/api/venues/<slug>` returns `200` with zero `reporter_id`, `uploaded_by`, `verified_by`, or internal moderation fields.
- [ ] Exceeding per-IP limit returns `429` with `Retry-After` and `Cache-Control: no-store`.
- [ ] `EXPLAIN (ANALYZE, BUFFERS)` confirms `idx_venues_location` (GiST geography) and `idx_venues_location_geom` (GiST geometry) index scans.
- [ ] Unauthenticated `POST /functions/v1/account-delete`, `GET /functions/v1/account-export`, and `POST /functions/v1/dispatch-push` return `401`.
- [ ] Authorized `dispatch-push` with `PUSH_DRY_RUN=true` returns `200 { ok: true, summary: { dryRun: true, ... } }`.
- [ ] PKCE OAuth round-trip succeeds with disposable test account on Web (`https://staging.rhyvia.app/auth/callback`), Android (`rhyvia-staging://auth/callback`), and Apple (`rhyvia-staging://auth/callback`).

---

## 11. Vercel Preview Branch Workflow (`staging`)

- Pushes to the `staging` branch are isolated from `main` (Production).
- **Self-hosted typography:** `app/layout.tsx` loads Bricolage Grotesque, Public Sans, and JetBrains Mono from local variable `.woff2` assets in `app/fonts/` via `next/font/local` (zero build-time `next/font/google` network calls or Turbopack import-map flakes).
- **Vercel first-deployment constraint:** On a brand-new Vercel project with zero successful Production deployments, Vercel classifies the first deployment as `production` even for non-production branches. To guarantee zero Production impact before launch, either use an isolated staging-only Vercel project (e.g. `rhyvia-staging`) or explicitly gate auto-deployments via `vercel.json` (`git.deploymentEnabled.staging = false`) until deployment approval is granted.
- `main` remains the Production branch and is never deployed by staging Preview runs.
