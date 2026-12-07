# RHYVIA — Web-First Operational Readiness Plan (Gate E A3.3)

> **Scope & Status:** Repository-level operational readiness plan for a **Web-first** launch at canonical production origin **`https://rhyvia.fishu.io.vn`** (staging: **`https://rhyvia-staging.vercel.app`**, local: **`http://localhost:3000`**) backed by RHYVIA's **single shared Supabase project (`dfngybicrsbgbdwcefin`)**. Native Android (`fishuvn/rhyvia-android`) and Apple (`fishuvn/rhyvia-apple`) store releases remain independent deferred tracks. Legal finalization remains explicitly deferred until owner/counsel sign-off. **This document records verified repository and audit status; editing it performs zero hosted mutations.**

---

## 1. Support & Security Contact Configuration Contract

### Current Safe State (`PASS` in Repo · `BLOCKED` for Public Launch)
- `NEXT_PUBLIC_SUPPORT_URL` and `NEXT_PUBLIC_SUPPORT_EMAIL` remain **unconfigured (empty)** in `.env.example` until the owner activates a monitored support mailbox/portal on `fishu.io.vn` (or `fishutechno.id.vn`).
- `lib/legal/support.ts` enforces strict fail-closed validation (rejects non-HTTPS URLs, embedded credentials, loopback/RFC1918 private hosts, RFC 2606 reserved TLDs `.invalid`/`.test`/`.localhost`/`.example`, placeholder strings, and `mailto:` query/header/control characters).
- When unconfigured, `SupportContactBlock` and `Footer` never present a fake or unmonitored address; they display explicit pre-release status copy plus the verified GitHub repository (`https://github.com/fishuvn/RHYVIA`).
- `SECURITY.md` keeps the current reporting-channel limitation explicit (GitHub Private Vulnerability Reporting is disabled and no dedicated security mailbox is configured).

### Activation Contract (Before Public Web Launch)
1. Provision a monitored inbox or helpdesk portal on an owner-owned domain (`fishu.io.vn` or `fishutechno.id.vn`).
2. Set `NEXT_PUBLIC_SUPPORT_EMAIL` and/or `NEXT_PUBLIC_SUPPORT_URL` in Vercel **Production** environment variables and trigger a fresh production build/redeploy.
3. Enable **GitHub Private Vulnerability Reporting** on `fishuvn/RHYVIA` (**Settings -> Code security -> Private vulnerability reporting**), ensure `SECURITY.md` is merged to `main`, and remove the public-issue fallback in `SECURITY.md`.

---

## 2. Transactional Email (TinoMail on `fishu.io.vn`) & Password Recovery Status

### Verified SMTP & DNS Configuration (`dfngybicrsbgbdwcefin` — `2026-12-06` Read-Only Audit)
- **SMTP Transport (`PASS`):** Existing TinoMail SMTP configured in Supabase Auth (`smtp.tino.vn:587`, STARTTLS TLSv1.3 verified, sender `RHYVIA <noreply@fishu.io.vn>`).
- **Sender DNS on `fishu.io.vn` (`PASS`):** `MX` (`mx.tino.vn`, `mxalt.tino.vn`), `SPF` (`v=spf1 include:spf1.tino.vn ~all`), 2048-bit `DKIM` (`tino._domainkey.fishu.io.vn`), and `DMARC` (`v=DMARC1; p=none; rua=mailto:dmarc-reports@fishu.io.vn`) verified present. Tighten `DMARC` (`p=quarantine` / `p=reject`) after live traffic observation.
- **Rate Limits & Quotas (`PASS` with Monitoring Caveat):** GoTrue enforces `rate_limit_email_sent: 30` emails/hour and `smtp_max_frequency: 60s` per user across all environments sharing `dfngybicrsbgbdwcefin`. Confirm TinoMail hourly/daily outbound limits before public launch announcements.
- **Live Inbox Delivery & Bounce Verification (`NOT TESTED` / `BLOCKED`):** `auth.audit_log_entries` had `0` live mail deliveries at audit time; requires an owner-controlled disposable mailbox for live round-trip QA.

### Repository Flows Dependent on Production SMTP
| Flow | Code Path | Code / Unit / CI Status | Live Hosted `dfngybicrsbgbdwcefin` Status |
| :--- | :--- | :---: | :---: |
| Email signup confirmation | `actions/auth.ts` (`signUpWithEmailAction`) -> `app/auth/callback/route.ts` | **`PASS`** | **`NOT TESTED`** (`BLOCKED` on disposable mailbox QA) |
| Password recovery request, PKCE callback & reset | `components/auth/AuthForms.tsx` ("Forgot password?" UI), `actions/auth.ts` (`requestPasswordResetAction`), `app/auth/callback/route.ts`, `app/auth/reset-password/page.tsx`, `components/auth/ResetPasswordForm.tsx`, `lib/auth/recovery.ts` (merged in PR #13 `f38a04e9`; 24 unit/component tests) | **`PASS`** | **`NOT TESTED`** (`BLOCKED` on owner-controlled disposable mailbox + hosted staging/prod Auth allowlist QA) |
| In-profile password change | `actions/profile.ts` (`updatePasswordAction`) | **`PASS`** | **`NOT TESTED`** |
| Account export / delete, notifications, OAuth | `supabase/functions/account-*`, `dispatch-push`, `startOAuthSignInAction` | **`PASS`** | Edge Functions deployed (`PASS` auth-boundary `401`); authenticated `200` export/delete **`NOT TESTED`** (disposable account required) |

### Auth & Shared-SMTP Operational Rules (`dfngybicrsbgbdwcefin`)
1. **Shared-Supabase Blast Radius:** Because Supabase Auth SMTP, `auth.users`, and `uri_allow_list` are project-wide on `dfngybicrsbgbdwcefin`, staging (`https://rhyvia-staging.vercel.app`) and production (`https://rhyvia.fishu.io.vn`) share SMTP credentials, rate limits, and user records. Never run automated E2E/load signup or reset tests against `dfngybicrsbgbdwcefin`; use owner-controlled disposable mailboxes only.
2. **Auth URL & Provider Cutover Checklist (`BLOCKED` until Production Cutover):**
   - Add exact production redirect URLs (`https://rhyvia.fishu.io.vn/auth/callback`, `https://rhyvia.fishu.io.vn/auth/reset-password`) and `http://localhost:3000/auth/reset-password` to `uri_allow_list` (zero wildcard `*.vercel.app` patterns), and switch `site_url` to `https://rhyvia.fishu.io.vn` at production cutover.
   - Reconcile Google OAuth (`external_google_enabled: false` on `dfngybicrsbgbdwcefin` while login UI offers Google sign-in; Discord is enabled) and align Supabase `password_min_length` (`6`) with Web UI (`8`).

---

## 3. Single-Project Supabase Backups & Recovery Posture (`dfngybicrsbgbdwcefin`)

RHYVIA uses **one** existing Free-tier Supabase project (`dfngybicrsbgbdwcefin`, shared across Web, Android, and Apple; do **not** create a second Supabase project).

- **Pre-Migration Tier 0 Encrypted Snapshot (`PASS` — `2026-12-06`):** Snapshot `20261206T085119Z` (`pg_dump` custom format + `schema_migrations`, `age`-encrypted) passed isolated local PG 17 restore (`24/24` RLS tables, `24/24` table MD5 parity, atomic `post_restore_reapply_acls.sql`), independent SHA-256 verification on a physically separate external USB drive, and offline private-key vaulting.
- **Automated Recurring Backups (`BLOCKED` — Pending `BP-1`/`BP-2`):** Supabase Free tier has `backups: []` and `pitr_enabled: false`, and no automated daily off-host `pg_dump` schedule is active yet. Until recurring Tier 0 off-host dumps (or optional Tier 1) are scheduled:
  1. **Growing RPO Since Last Manual Snapshot:** Any unrecoverable write/DDL error loses changes written after the most recent verified manual encrypted snapshot.
  2. **Shared Staging + Production Blast Radius:** `https://rhyvia-staging.vercel.app` and `https://rhyvia.fishu.io.vn` share `dfngybicrsbgbdwcefin`. All shared database mutations require explicit owner approval; any live restore requires simultaneous downtime for both.
  3. **Unmeasured Hosted RTO & `auth` Reconciliation:** Only isolated local PG 17 restore drills have been timed; hosted restore duration and live GoTrue `auth.users` reconciliation remain `NOT TESTED`.
  4. **Mandatory Post-Restore ACL Repair:** Every logical `pg_restore` MUST immediately execute `supabase/ops/post_restore_reapply_acls.sql` before reopening traffic (re-applying table revocations on `problem_reports`, `venue_revisions`, `media_deletion_outbox`, and `media_objects`, plus all 43 `SECURITY DEFINER` RPC ACLs).
  5. **Non-DB Asset Divergence:** Postgres dumps do not back up Cloudflare R2 objects, Vercel/Supabase/Cloudflare secrets, or DNS/WAF config; `outbox-drain` must be paused during any restore to prevent purging R2 blobs referenced by restored rows.

---

## 4. Outbox & Scheduled Worker Readiness (Local/CI vs. Live Verification)

Template contract: `config/workers.schedule.template.json` (placeholder-only; `vercel.json` is intentionally unchanged).  
Local loopback verifier: `scripts/verify-outbox-worker.mjs` (refuses non-loopback URLs).

### Important Scheduler Constraint (`outbox-drain`)
- `POST /api/v1/media/internal/outbox-drain` strictly rejects `GET` (`405`) and disables Bearer `CRON_SECRET` when `RHYVIA_MEDIA_WORKER_REQUIRE_HMAC=true`.
- **Vercel Cron is incompatible** with this endpoint because Vercel Cron issues `GET` requests with `Authorization: Bearer <CRON_SECRET>`.
- Production requires an external scheduler (e.g., Cloudflare Cron Trigger or GitHub Actions schedule) sending signed **`POST`** requests with `X-Rhyvia-Worker-Timestamp`, `X-Rhyvia-Worker-Idempotency-Key`, and `X-Rhyvia-Worker-Signature` every 5 minutes (`*/5 * * * *`).
- `dispatch-push` remains **deferred (mobile-only)** with `PUSH_DRY_RUN=true`.

### Local/CI Verification vs. Live Operational Verification
| Layer | Proven in Local / CI (This Repo) | Live Hosted Status (`PASS` / `BLOCKED` / `NOT TESTED`) |
| :--- | :--- | :--- |
| **Outbox auth & replay** | `GET` -> 405, invalid sig/expired timestamp -> 401, replay -> 409, staging guard -> 403, bucket collision -> 503 (`tests/security/gate-e2-shield.test.ts`, `tests/security/gate-e2-3-shared-env.test.ts`, `scripts/verify-outbox-worker.mjs`) — **`PASS`** | **`BLOCKED`** — live external `POST`+HMAC scheduler & edge header preservation pending cutover |
| **Outbox DB & R2 drain** | Ephemeral PG 17 `claim_media_deletion_jobs` 4-arg bucket scoping, `complete_media_deletion_job` retry/dead-letter, mock R2 provider tests — **`PASS`** | **`BLOCKED`** — live Cloudflare R2 buckets (`rhyvia`, `rhyvia-media-private`) & scheduled 5-min drain not provisioned |
| **Account export / delete** | Unit, component & live PostgREST 14-table schema tests (`tests/mobile/account-lifecycle.test.ts`, `tests/components/profile-workspace.test.tsx`, `scripts/test-postgrest-privacy.mjs`) — **`PASS`** | Edge Functions deployed (`account-delete` v6, `account-export` v5) & unauthenticated `401` verified (**`PASS`**); authenticated `200` payload from `https://rhyvia.fishu.io.vn/profile?tab=security` **`NOT TESTED`** (awaits disposable test account) |
| **Backup & restore DR** | Isolated encrypted `pg_dump` -> `age` -> tamper rejection -> `pg_restore` -> `post_restore_reapply_acls.sql` -> live PostgREST drill (`npm run test:dr-drill`, see `docs/ops/DISASTER_RECOVERY_RUNBOOK.md`) — **`PASS`** | Pre-migration snapshot `20261206T085119Z` + USB SHA-256 + local PG 17 restore **`PASS`**; recurring off-host schedule (`BP-1`/`BP-2`) **`BLOCKED`**; hosted RTO **`NOT TESTED`** |
| **Observability & health** | `GET /api/v1/health` (maintenance-exempt, 120 req/min/IP `429`, 3s timeout `503`), `X-Request-Id` correlation & secret-redacting JSON logs (`lib/ops/observability.ts`, `tests/ops/observability-and-health.test.ts`) — **`PASS`** | **`BLOCKED`** — external uptime monitor polling `GET https://rhyvia.fishu.io.vn/api/v1/health?strict=1` & log alert routing pending cutover |
| **Push dispatch** | Unit tests confirming fail-closed `PUSH_DRY_RUN=true` (`tests/mobile/push-dispatch.test.ts`) — **`PASS`** | `dispatch-push` v5 deployed with `PUSH_DRY_RUN=true` (**`PASS`**); live FCM/APNs delivery deferred (mobile-only) |

---

## 5. Observability, Health Checks & Log Privacy Rules (Implemented & Verified Locally)

- **Health Endpoint (`GET /api/v1/health`):** Maintenance-exempt, rate-limited (`120 req/min/IP` -> `429` with `Retry-After`), `Cache-Control: private, no-store, max-age=0`, `X-Request-Id` echoed. Uses a strictly cookie-less Supabase client to verify live DB connectivity with a bounded 3s timeout (`200 healthy` vs. `503 unhealthy`; `?strict=1` fails closed when unconfigured) and reports strictly boolean non-secret capability readiness (`mediaPipelineConfigured`, `turnstileConfigured`, `workerHmacConfigured`).
- **Correlation & Redaction (`lib/ops/observability.ts`):** All core HTTP API routes (`/api/v1/health`, `/api/v1/meta`, `/api/venues/*`, `/api/songs`, `/api/geocode`) emit sanitized `X-Request-Id` response headers and structured single-line JSON error/warning logs (`ts`, `level`, `service`, `event`, `requestId`, `httpStatus`, `errorCode`); `/api/v1/media/internal/outbox-drain` emits `requestId` in structured JSON logs and error payloads.
- **Strict Log Privacy Policy:** `sanitizeLogFields` redacts passwords, tokens, JWTs, `Bearer` strings, `sb_secret_*` keys, AWS/R2 SigV4 URL parameters, URI credentials, emails, client IPs, and GPS coordinates (`lat`/`lng`). Never log raw request bodies, cookies, or signed private media URLs.
- **Recommended External Monitoring (Zero/Low Cost at Launch):** Poll `GET https://rhyvia.fishu.io.vn/api/v1/health?strict=1` every 1–5 minutes and alert on HTTP `503` or timeout; alert on `health_check_database_failed`, `media_outbox_drain_error`, and `media_deletion_outbox` `dead_letter >= 1`.

---

## 6. External Service Dependency & Recovery Matrix

| Service | Owner | Current Verified Status | Proof Level | Failure & Recovery Procedure |
| :--- | :--- | :--- | :--- | :--- |
| **Supabase (`dfngybicrsbgbdwcefin` — Single Shared Project)** | Project Owner | `PASS` (14/14 migrations applied `2026-12-06`; Edge Functions `account-delete` v6, `account-export` v5, `dispatch-push` v5 active; RLS/ACL verified) · Recurring backups `BLOCKED` | Local PG 17 + PostgREST `PASS`; live catalog/PostgREST/Edge `401` checks `PASS`; authenticated export `NOT TESTED` | [`docs/ops/DISASTER_RECOVERY_RUNBOOK.md`](./DISASTER_RECOVERY_RUNBOOK.md) + `post_restore_reapply_acls.sql` |
| **Vercel (`rhyvia` & `rhyvia-staging`)** | Project Owner | `rhyvia-staging.vercel.app` hosting verification **`BLOCKED`** pending approved staging rollout of reconciled branch; `rhyvia.fishu.io.vn` production binding **`BLOCKED`** until cutover | PR CI + local production build against live `dfngybicrsbgbdwcefin` `PASS`; hosted `https://rhyvia.fishu.io.vn` `NOT TESTED` | Instant deployment rollback in Vercel Dashboard; enable `maintenance_active=true` |
| **Cloudflare R2 & CDN** | Project Owner | `BLOCKED` (prod buckets & R2 credentials not provisioned on hosted web/Edge) | Mock SigV4 + PostgreSQL concurrency tests `PASS`; live R2 `NOT TESTED` | [`docs/media/M8_OPERATIONS_RUNBOOK.md`](../media/M8_OPERATIONS_RUNBOOK.md) (token rotation, `CLOUDFLARE_IMAGES_ENABLED=false` kill-switch) |
| **Cloudflare Turnstile** | Project Owner | Staging Production-scope vars configured (`rhyvia-staging`); production `rhyvia.fishu.io.vn` keys/allowlist **`BLOCKED`** until cutover | Server-side unit verification `PASS`; live browser widget/siteverify `NOT TESTED` | Rotate Turnstile secret in Vercel; verify `RHYVIA_TURNSTILE_ENFORCE=true` |
| **Transactional SMTP & DNS (`fishu.io.vn`, TinoMail)** | Project Owner | `PASS` (SMTP `smtp.tino.vn:587` STARTTLS + `SPF`/2048-bit `DKIM`/`DMARC p=none` verified) · Live inbox QA **`NOT TESTED`** | Live TLS & DNS probe `PASS`; disposable-account email delivery `NOT TESTED` | Switch SMTP credentials in Supabase Auth; monitor TinoMail hourly quota & tighten DMARC |
| **Production Subdomain DNS (`rhyvia.fishu.io.vn`)** | Project Owner | `BLOCKED` (production subdomain CNAME/TLS binding on `fishu.io.vn` deferred to production cutover; do not purchase new domains) | Canonical metadata contract (`PR #14`) `PASS` in repo; live HTTPS `NOT TESTED` | Bind `rhyvia` CNAME under existing `fishu.io.vn` zone to Vercel at cutover |
| **External Cron (`outbox-drain`)** | Project Owner | `BLOCKED` (placeholder template `config/workers.schedule.template.json` ready; scheduler not deployed) | Loopback HMAC verifier (`scripts/verify-outbox-worker.mjs`) + route tests `PASS` | Pause external cron during DB restore; rotate `RHYVIA_MEDIA_WORKER_SECRET` atomically |

---

## 7. Remaining Work Classified Against the Original Roadmap

The authoritative product roadmap remains [`docs/mobile/IMPLEMENTATION_ROADMAP.md`](../mobile/IMPLEMENTATION_ROADMAP.md) (`M0`–`M7`). Remaining operational work is classified below without reordering or replacing product milestones:

1. **Pre-Cutover Verification & Staging Readiness:**
   - Reconcile, verify CI on, and (after separate owner approval) merge PR #12 into `feature/m7-9-pre-release-readiness`, then deploy the approved build to `https://rhyvia-staging.vercel.app` and verify `/api/v1/health?strict=1`, `/api/v1/meta`, `/api/venues/nearby`, `/privacy`, `/terms`, `/auth/login`, and `/auth/reset-password`.
   - Execute owner-supervised disposable-account live QA on `dfngybicrsbgbdwcefin` (signup email confirmation -> forgot-password -> PKCE `/auth/callback` -> `/auth/reset-password` -> new-password login -> `account-export`).
2. **Milestone-Specific Prerequisites (Required only when reaching dependent mobile milestones):**
   - `M1`/`M4` mobile contract sync: update `rhyvia-android` & `rhyvia-apple` test fixtures/allowlists to `https://rhyvia.fishu.io.vn` and migrate direct `profiles` forum joins to `get_public_profiles(uuid[])`.
   - `M6` mobile push: FCM service account JSON (`PRE-10`), APNs `.p8` key (`PRE-11`), `dispatch-push` scheduling (`PUSH_DRY_RUN=false`), physical iOS/Android devices (`PRE-13`, `PRE-14`).
   - `M7` store release: Apple Developer & Play Console IDs (`PRE-08`, `PRE-09`), `.well-known` production fingerprints on `https://rhyvia.fishu.io.vn`, Apple Guideline 1.2 / 4.8 mobile UX prerequisites.
3. **Production Launch Blockers (Required before public Web launch on `https://rhyvia.fishu.io.vn`):**
   - **Legal Finalization (Deferred by Owner):** Replace `(Pre-Release Draft)` banners and `[Placeholder ...]` blocks in `/privacy` and `/terms`.
   - **Domain Email, Support & Security Disclosure:** Provision monitored support email/portal (`NEXT_PUBLIC_SUPPORT_EMAIL`/`NEXT_PUBLIC_SUPPORT_URL`), enable GitHub Private Vulnerability Reporting on `fishuvn/RHYVIA`, and merge `SECURITY.md` to `main`.
   - **Live Auth / SMTP / OAuth Cutover QA:** Add `https://rhyvia.fishu.io.vn/auth/callback` & `/auth/reset-password` to `dfngybicrsbgbdwcefin` `uri_allow_list`, switch `site_url` at cutover, reconcile Google OAuth state (`external_google_enabled: false`), and complete live disposable-account TinoMail + PKCE password-recovery verification.
   - **Production Infra Cutover & Recurring Backups (Gate E4):** Bind `rhyvia.fishu.io.vn` under existing `fishu.io.vn` DNS to Vercel Production, activate recurring automated Tier 0 encrypted off-host backups (`BP-1`/`BP-2`), provision production R2 public/private buckets + Turnstile keys + external signed `POST`+HMAC cron for `outbox-drain`, and point external uptime alerting at `GET https://rhyvia.fishu.io.vn/api/v1/health?strict=1`.
4. **Post-MVP Improvements (Explicitly v1.1+):**
   - Shared Redis/KV rate-limit store for `/api/geocode` & `/api/venues/*` (`PRE-12`), mobile bulk song importer, offline vector tile packs, watched-venue proximity alerts, and Cloudflare Images paid tier evaluation.
