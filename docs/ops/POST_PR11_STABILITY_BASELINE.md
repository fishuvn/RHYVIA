# RHYVIA — Post-PR #11 Operational Stability Baseline (Phase 0)

- **Captured at (UTC):** `2026-12-06T02:27Z`
- **Primary Repository:** `/srv/antigravity/maimap/` (`fishuvn/RHYVIA`; git remote `origin` points to `fishuvn/maimap.git`, redirected by GitHub to `fishuvn/RHYVIA.git`)
- **Active Feature Branch:** `feat/post-pr11-operational-stability` (branched from `origin/feature/m7-9-pre-release-readiness`)
- **Verified Base Commit (PR #11 Merge):** `9630f467b699a3850886dff22ae519c34b37af8c`
- **Production Branch (`origin/main`):** `39af7bdb27c15f5de963867b305c00ff0a862ab8` (unchanged)
- **Authoritative Product Roadmap:** [`docs/mobile/IMPLEMENTATION_ROADMAP.md`](../mobile/IMPLEMENTATION_ROADMAP.md) (preserved unchanged)

---

## 1. Repository, Branch & PR #11 Merge Verification

| Item | Verified State | Status | Evidence |
| :--- | :--- | :---: | :--- |
| **PR #11 Merge** | PR [#11](https://github.com/fishuvn/RHYVIA/pull/11) merged into `feature/m7-9-pre-release-readiness` at `2026-12-06T02:14:50Z` | `PASS` | `mergeCommit.oid = 9630f467b699a3850886dff22ae519c34b37af8c`; `git merge-base --is-ancestor` confirmed true |
| **PR #11 Diff Scope** | 46 files changed (`+3,605 / -334`): Web account self-service, Edge Function pagination/batching, migration `202612050001` + down-migration, ISO BMFF AVIF box walker, nearby `private, no-store`, push-token cleanup on sign-out-all, canceled-upload media cleanup, ops templates/verifier | `PASS` | `git show --stat 9630f467b699a3850886dff22ae519c34b37af8c` |
| **Post-Merge CI Run** | Workflow `RHYVIA Web & Shared Contracts CI` run [`47597222287`](https://github.com/fishuvn/RHYVIA/actions/runs/47597222287) on `9630f467b699a3850886dff22ae519c34b37af8c` | `PASS` | All 3 jobs `success`: `Lint, Typecheck, Tests & Contracts`, `PostgreSQL & PostgREST Privacy Tests`, `Chromium MapLibre E2E Smoke` |
| **Open PRs** | PR #1 (`feature/m7-9-pre-release-readiness` -> `main`, open, unmerged) | `PASS` | `gh pr list --state open` |
| **Pre-Existing Untracked Items** | `RHYVIA_MOBILE_DISCOVERY_ARCHITECTURE_PROMPT.md`, `RHYVIA_MOBILE_ENGINEERING_MASTER_BRIEF.md`, `supabase/.temp/` | `PASS` | Preserved untouched in working tree |
| **Sibling Mobile Repos** | `/srv/antigravity/rhyvia-android` (`daf17cf`, `feature/gate-e1-android-runtime`) and `/srv/antigravity/rhyvia-apple` (`11018e4`, `feature/gate-e1-apple-runtime`) | `PASS` | Read-only `git log` inspection; untouched by this web/backend stability workstream |

### Documented Path & Drift Discrepancies Identified
1. **`docs/api/OPENAPI.md` does not exist**: The authoritative OpenAPI 3.1 specification is [`docs/api/openapi.yaml`](../api/openapi.yaml) (accompanied by [`docs/api/SUPABASE_CONTRACTS.md`](../api/SUPABASE_CONTRACTS.md), [`docs/api/error-codes.json`](../api/error-codes.json), and [`docs/api/fixtures/`](../api/fixtures/)).
2. **[`docs/ops/STAGING_SETUP_GUIDE.md`](./STAGING_SETUP_GUIDE.md) is partially stale**: Lists migrations only through `202612020001` (missing `202612020002`–`202612050001`), still documents `/api/venues/nearby` returning `Cache-Control: public, s-maxage=30` (superseded in PR #11 by `private, no-store, max-age=0`), and does not reconcile the owner's interim shared-Supabase `rhyvia-staging.vercel.app` setup against the target isolated `staging.rhyvia.app` architecture.
3. **[`docs/QUALITY_SCORE.md`](../QUALITY_SCORE.md) is stale (`2026-12-02`)**: Reports `33/33` suites (`187` tests) and lists adding `.github/workflows/ci.yml` as open debt; actual verified state is `46/46` suites (`351` tests) with active 3-job GitHub Actions CI.

---

## 2. Existing Implementation Inventory

- **Web & API Routes (`app/api/`):** `geocode`, `songs`, `v1/meta`, `v1/media/upload-authorizations`, `v1/media/[mediaId]`, `v1/media/[mediaId]/complete`, `v1/media/[mediaId]/url`, `v1/media/internal/outbox-drain`, `venues/bounds`, `venues/nearby`, `venues/[slug]`.
  - **Gap Identified:** No dedicated operational health/readiness endpoint (`GET /api/v1/health`) and no shared structured JSON logger or `X-Request-Id` correlation helper across API routes (only `outbox-drain` currently emits structured JSON telemetry).
- **Database Migrations (`supabase/migrations/`):** 14 SQL migrations (`202611290001` through `202612050001`) with paired non-destructive down-migrations for `20261201`–`20261205` under `supabase/rollbacks/`, full disposable `supabase/rollback.sql`, `supabase/seed.sql`, and mandatory post-restore ACL repair [`supabase/ops/post_restore_reapply_acls.sql`](../../supabase/ops/post_restore_reapply_acls.sql).
- **Supabase Edge Functions (`supabase/functions/`):** `account-export` (`verify_jwt = true`), `account-delete` (`verify_jwt = true`), `dispatch-push` (`verify_jwt = false`, `X-Rhyvia-Webhook-Secret` + `PUSH_DRY_RUN=true`).
- **Operational Scripts (`scripts/`):**
  - `staging-migrate.mjs` (refuses `.env.local` and production refs; defaults to `--dry-run`)
  - `verify-outbox-worker.mjs` (loopback-only HMAC verifier with `redirect: 'error'`)
  - `test-pg-security.mjs`, `test-postgrest-privacy.mjs`, `test-media-security.mjs` (ephemeral Docker PostGIS 17 + PostgREST v12.2.3 security harnesses)
- **Local Host Tooling Inventory:** `node`, `npm`, `docker`, `age` (`/usr/local/bin/age`), `dig`, `curl`, `gh` installed; `supabase`, `vercel`, `pg_dump`, `pg_restore` are **not** installed natively on the host (`pg_dump`/`pg_restore` 17.x are available inside the local `postgis/postgis:17-3.5-alpine` Docker image).

---

## 3. Live Staging & External Infrastructure Baseline (Read-Only Probes)

Strictly passive, read-only DNS and HTTP probes executed at `2026-12-06T02:27Z` (zero mutations):

| Target / Service | Probe Result | Status | Finding |
| :--- | :--- | :---: | :--- |
| **`https://rhyvia-staging.vercel.app`** | `GET /api/v1/meta` -> `HTTP 200` (`videoReportsEnabled: true`, `updatedAt: 2026-12-01T13:52:12Z`); `GET /api/venues/nearby` -> `HTTP 200` with **`cache-control: public`**; `GET /privacy`, `/terms`, `/maintenance`, `/api/v1/media/internal/outbox-drain` -> **`HTTP 404`**; `GET /account/delete`, `/.well-known/assetlinks.json` -> `HTTP 200` | `FAIL` (Stale Deployment) | Live `rhyvia-staging.vercel.app` is still serving the old `origin/staging` commit (`4b6e820`, pre-M7.9/M8/Gate E/PR #11). `vercel.json` disables `staging` auto-deploys (`git.deploymentEnabled.staging = false`). |
| **`https://staging.rhyvia.app`** | `dig CNAME staging.rhyvia.app` empty; `curl` -> `Could not resolve host` | `BLOCKED` | Dedicated staging subdomain DNS is not provisioned. |
| **`https://rhyvia.app` & DNS** | `NS`: `apollo.dns-parking.com`, `athena.dns-parking.com`; `A`: `162.159.143.30`, `172.66.3.26`; `curl` -> TLS handshake failure; `TXT` (SPF) empty; `_dmarc.rhyvia.app` `TXT` empty | `BLOCKED` | Domain remains on registrar parking; neither web DNS/TLS nor SMTP SPF/DKIM/DMARC are configured. |
| **Supabase (`dfngybicrsbgbdwcefin`)** | Shared between `rhyvia-staging.vercel.app` and intended production; `updatedAt` + `videoReportsEnabled: true` prove `202612050001` is **not** applied; local `supabase` CLI & management/staging credentials absent | `BLOCKED` | Dedicated staging Supabase project (`rhyvia-staging`) not provisioned; live mutations to `dfngybicrsbgbdwcefin` are prohibited without explicit owner approval + `BP-3` backup. |
| **Cloudflare R2 / Turnstile / External Cron** | No live Cloudflare API tokens, R2 credentials, or Turnstile secrets in local environment (`.env.local` contains only `NEXT_PUBLIC_SITE_URL`, `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `VERCEL_OIDC_TOKEN`) | `BLOCKED` | Live R2 bucket/CORS/CDN, Turnstile siteverify, and external `POST`+HMAC cron verification require owner-provisioned staging credentials. |
| **Hosted Backups / PITR** | `backups: []`, `pitr_enabled: false` on Free-tier `dfngybicrsbgbdwcefin`; checkpoints `BP-1`–`BP-4` pending owner approval | `BLOCKED` (Hosted) / `PASS` (Isolated Drill Planned) | Live hosted backup provisioning requires owner approval; isolated end-to-end `age`-encrypted dump/restore + PostgREST connectivity drill can be executed locally in Phase 4. |

---

## 4. Tests Already Executed vs. Not Yet Executed

### Executed & Passing (Baseline at `9630f467`)
- `npm run lint` (`eslint .`) — `PASS` (local & CI run `47597222287`)
- `npm run typecheck` (`tsc --noEmit`) + Deno-compatible strict TS check on Edge Functions — `PASS`
- `npm test` (`vitest run`: 46/46 files, 351/351 tests) — `PASS`
- `npm run build` (`next build`, Turbopack) — `PASS`
- `@redocly/cli@1.34.5 lint docs/api/openapi.yaml` — `PASS`
- `npm run test:e2e` (Chromium MapLibre E2E Smoke in CI run `47597222287`) — `PASS` (local Chromium binary not installed on host)
- `scripts/test-pg-security.mjs` — `PASS` (local & CI)
- `scripts/test-postgrest-privacy.mjs` (8 roles + 14 live `account-export` queries) — `PASS` (local & CI)
- `scripts/test-media-security.mjs` (Matrices I + A–G) — `PASS` (local & CI)

### Not Executed / Blocked at Baseline & Why
1. **Isolated end-to-end encrypted backup + restore + live app-connectivity drill (`age` + `pg_dump` + `pg_restore` + `post_restore_reapply_acls.sql` + live PostgREST + Next.js health check):** `NOT RUN` — will be implemented and executed locally in **Phase 4** (`scripts/test-backup-restore-drill.mjs`).
2. **Operational health endpoint & controlled-failure observability demonstration:** `NOT RUN` — `GET /api/v1/health` and shared structured logging/redaction helper do not exist yet; will be implemented and demonstrated in **Phase 5**.
3. **Live staging verification against updated deployment (`rhyvia-staging.vercel.app` or `staging.rhyvia.app`):** `BLOCKED` — live staging is stale (`4b6e820`), shares `dfngybicrsbgbdwcefin` with production, and lacks owner-authorized staging deployment/credentials.
4. **Live Cloudflare R2, Cloudflare Turnstile, custom SMTP/DNS, and external `POST`+HMAC cron tests:** `BLOCKED` — external infrastructure and staging credentials are not provisioned on this host.
5. **Physical Android / Apple hardware & live FCM/APNs push verification:** `NOT APPLICABLE` for this Web/backend operational stability pass (tracked under `M6`/`M7` in [`docs/mobile/IMPLEMENTATION_ROADMAP.md`](../mobile/IMPLEMENTATION_ROADMAP.md)).

---

## 5. Risks & Dependencies

1. **Shared Staging/Production DB Blast Radius (High):** `rhyvia-staging.vercel.app` currently targets `dfngybicrsbgbdwcefin` with `backups: []` and `pitr_enabled: false`. No schema migration or destructive staging test may run against `dfngybicrsbgbdwcefin` until either a dedicated staging Supabase project is created or `BP-1`–`BP-3` encrypted backup checkpoints are approved and verified.
2. **Staging Drift (High):** `origin/staging` (`4b6e820`) lacks PRs #8–#11, so `rhyvia-staging.vercel.app` currently serves public-cached `/api/venues/nearby` and 404s on `/privacy`, `/terms`, `/maintenance`, and `/api/v1/media/internal/outbox-drain`.
3. **Limited Runtime Observability (Medium):** Only `outbox-drain` emits structured JSON logs with `requestId`; core API routes lack correlation IDs, secret redaction guarantees, and a standardized `/api/v1/health` probe.
4. **External Service Provisioning Dependencies (High for Launch, Non-Blocking for Local/CI):** Domain DNS migration from registrar parking, SMTP/SPF/DKIM/DMARC, dedicated R2 public+private buckets, Turnstile keys, external HMAC cron, and deferred legal text.

---

## 6. Recommended Implementation Order (Safe Local/Isolated First)

1. **Phase 1 & 2 (Staging & External Infra Verification — Read-Only):** Document exact live staging drift, isolation findings, and missing external prerequisites without touching production or creating paid services.
2. **Phase 5 (Observability & Health Endpoint):** Implement edge-portable `lib/ops/observability.ts` (correlation IDs + secret-redacting structured JSON logging), `GET /api/v1/health` (`app/api/v1/health/route.ts` + OpenAPI 3.1 contract), wire structured logging + `X-Request-Id` into API routes, and prove controlled-failure detection/diagnosis via unit tests and live local server smoke test.
3. **Phase 4 (Mandatory Isolated Backup & Restore Drill + DR Runbook):** Implement and execute `scripts/test-backup-restore-drill.mjs` (full `pg_dump` -> SHA-256 -> `age` encrypt -> decrypt -> checksum verify -> clean PG 17 Supabase-default-privileges restore -> `post_restore_reapply_acls.sql` -> live PostgREST API + Next.js `/api/v1/health` connectivity check -> measured timings) and write [`docs/ops/DISASTER_RECOVERY_RUNBOOK.md`](./DISASTER_RECOVERY_RUNBOOK.md).
4. **Phase 3 & 6 (End-to-End Stability & Security Verification):** Execute full `lint`, `typecheck`, Edge Function TS check, `vitest`, `next build`, `redocly lint`, all 4 isolated Docker DB/DR security suites, loopback HMAC verifier, and local Next.js live-server smoke + controlled-failure demonstration.
5. **Phase 7 (Authoritative Documentation & Roadmap Handoff):** Update `WEB_FIRST_OPERATIONAL_READINESS.md`, `STAGING_SETUP_GUIDE.md`, and `QUALITY_SCORE.md`; classify remaining work into the 4 roadmap tiers without altering `docs/mobile/IMPLEMENTATION_ROADMAP.md`; report full evidence matrix and stop awaiting owner approval before any push/PR/remote action.
