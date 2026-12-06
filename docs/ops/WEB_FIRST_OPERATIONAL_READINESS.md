# RHYVIA — Web-First Operational Readiness Plan (Gate E A3.3)

> **Scope & Status:** Repository-level operational readiness preparation for a **Web-first** launch of `https://rhyvia.app`. Native Android and Apple store releases remain deferred. Legal finalization remains explicitly deferred until owner/counsel sign-off. **No hosted services, DNS records, email providers, cron jobs, backups, or GitHub security settings were modified by this document.**

---

## 1. Support & Security Contact Configuration Contract

### Current Safe State
- `NEXT_PUBLIC_SUPPORT_URL` and `NEXT_PUBLIC_SUPPORT_EMAIL` remain **unconfigured (empty)** in `.env.example` and `config/staging.env.template.json` until the owner provisions a monitored domain email/portal.
- `lib/legal/support.ts` enforces strict fail-closed validation (rejects non-HTTPS URLs, embedded credentials, loopback/RFC1918 private hosts, RFC 2606 reserved TLDs `.invalid`/`.test`/`.localhost`/`.example`, placeholder strings, and `mailto:` query/header/control characters).
- When unconfigured, `SupportContactBlock` and `Footer` never present a fake or unmonitored address; they show explicit pre-release status copy plus the verified GitHub repository (`https://github.com/fishuvn/RHYVIA`).
- `SECURITY.md` keeps the current reporting-channel limitation explicit (GitHub Private Vulnerability Reporting is currently disabled and no dedicated security mailbox is configured).

### Activation Contract (When Owner Configures Domain Email / Portal)
1. Provision a monitored inbox or helpdesk portal on the owner's domain.
2. Set `NEXT_PUBLIC_SUPPORT_EMAIL` and/or `NEXT_PUBLIC_SUPPORT_URL` in Vercel **Production** environment variables and trigger a fresh production build/redeploy.
3. Enable **GitHub Private Vulnerability Reporting** on `fishuvn/RHYVIA` (**Settings -> Code security -> Private vulnerability reporting**), ensure `SECURITY.md` is merged to `main`, and remove the public-issue fallback in `SECURITY.md`.

---

## 2. Transactional Email (Provider-Neutral Requirements)

No transactional email provider has been selected or configured.

### Repository Flows Dependent on Production SMTP
| Flow | Code Path | SMTP Dependency |
| :--- | :--- | :--- |
| Email signup confirmation | `actions/auth.ts` (`signUpWithEmailAction`) -> `app/auth/callback/route.ts` | **Required** when Supabase Auth email confirmation is enabled |
| Password recovery email | `actions/auth.ts` (`requestPasswordResetAction`) -> `app/auth/reset-password/page.tsx` | **Required** (note: Web "Forgot password?" UI trigger & PKCE callback exchange on `/auth/reset-password` must be wired and verified before public launch) |
| In-profile password change | `actions/profile.ts` (`updatePasswordAction`) | Optional (only if Supabase Auth security-notification emails or reauthentication OTP are enabled) |
| Account export / delete, notifications, OAuth | `supabase/functions/account-*`, `dispatch-push`, `startOAuthSignInAction` | None (in-app / synchronous JSON only) |

### Provider-Neutral SMTP & DNS Checklist (Before Public Web Registration)
1. **Dedicated Sending Subdomain & DNS Authentication:**
   - Configure a dedicated transactional subdomain under the owner's domain with aligned `MAIL FROM` / Return-Path.
   - Publish **SPF** (`TXT`) authorizing only the chosen SMTP provider (<= 10 DNS lookups; graduate to `-all`).
   - Publish **DKIM** (2048-bit keys, two selectors for rotation, aligned `d=` domain).
   - Publish **DMARC** (`_dmarc.<domain>` `TXT`) starting at `p=none` during owner-only verification and graduating to `p=quarantine` or `p=reject` before public launch.
   - Enforce **TLS 1.2+** (`STARTTLS` on port `587` or `SMTPS` on `465`).
2. **Supabase Auth Custom SMTP Configuration:**
   - Replace Supabase's rate-limited built-in mailer with least-privilege, send-only SMTP credentials.
   - Set explicit Auth email rate limits (`rate_limit_email_sent`, per-IP/per-user cooldowns >= 60s) aligned with Cloudflare Turnstile.
   - Lock **Site URL** to `https://rhyvia.app` and strict **Redirect URL allowlist** (`/auth/callback`, `/auth/reset-password`; no wildcard `*.vercel.app` patterns).
   - Verify Auth email templates use link formats compatible with `/auth/callback` (`?code=` PKCE exchange).
3. **Deliverability & Abuse Safeguards:**
   - Enable automatic hard-bounce and spam-complaint suppression lists.
   - Set alerting on bounce rate (> 2% warn / > 5% critical), complaint rate (> 0.1%), and daily send-volume caps.
4. **Shared-Supabase Staging Rule (`dfngybicrsbgbdwcefin`):**
   - Because Supabase Auth SMTP configuration is project-wide, staging and production currently share the same SMTP credentials and quota.
   - Never run automated E2E/load signup or reset tests against the live shared project; restrict manual staging email checks strictly to owner-controlled mailboxes.

---

## 3. Backups & Recovery — Minimum Operational Risks Preventing Public Launch

Per owner decision, live backup and PITR provisioning remain deferred (`backups: []`, `pitr_enabled: false`, checkpoints `BP-1`–`BP-4` pending in `docs/ops/SHARED_SUPABASE_BACKUP_AND_RECOVERY.md`). Until at least **Tier 0** (automated daily encrypted off-host `pg_dump` + offline `age` key) or **Tier 1** (Supabase Pro daily physical backups) is provisioned and live-drilled:

1. **Infinite RPO / Irrecoverable Data Loss:** Any accidental `DELETE`/`UPDATE`, faulty migration, or credential compromise permanently destroys all 24 `public.*` tables and `auth.users` with zero recovery path.
2. **Shared Staging + Production Blast Radius:** `rhyvia-staging.vercel.app` and `rhyvia.app` share `dfngybicrsbgbdwcefin`, so staging DDL mistakes affect production directly and any restore requires simultaneous downtime for both.
3. **Unmeasured Hosted RPO/RTO & `auth` Reconciliation:** Only disposable local PG 17 drills have been run; live hosted restore timing and GoTrue `auth.users` reconciliation remain unmeasured.
4. **Post-Restore Privilege Re-Exposure Hazard:** Every logical `pg_restore` MUST immediately execute `supabase/ops/post_restore_reapply_acls.sql` before reopening traffic (re-applying table revocations on `problem_reports`, `venue_revisions`, `media_deletion_outbox`, and `media_objects`, plus all 43 `SECURITY DEFINER` RPC ACLs).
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
| Layer | Proven in Local / CI (This Repo) | Requires Live Operational Verification (Deferred to Cutover) |
| :--- | :--- | :--- |
| **Outbox auth & replay** | `GET` -> 405, invalid sig/expired timestamp -> 401, replay -> 409, staging guard -> 403, bucket collision -> 503 (`tests/security/gate-e2-shield.test.ts`, `tests/security/gate-e2-3-shared-env.test.ts`, `scripts/verify-outbox-worker.mjs`) | Edge/WAF header preservation (`X-Rhyvia-Worker-*`), scheduler clock sync, live multi-isolate concurrency relying on DB `FOR UPDATE SKIP LOCKED` |
| **Outbox DB & R2 drain** | Ephemeral PG 17 `claim_media_deletion_jobs` 4-arg bucket scoping, `complete_media_deletion_job` retry/dead-letter, mock R2 provider tests | Live Cloudflare R2 SigV4 `DeleteObject` against production `rhyvia` & `rhyvia-media-private` buckets, scheduled 5-min firing, dead-letter alerting |
| **Account export / delete** | Unit, component & live PostgREST 14-table schema tests (`tests/mobile/account-lifecycle.test.ts`, `tests/components/profile-workspace.test.tsx`, `scripts/test-postgrest-privacy.mjs`) | Deployed `account-export` / `account-delete` Edge Functions on `dfngybicrsbgbdwcefin` invoked from `https://rhyvia.app/profile?tab=security` |
| **Backup & restore DR** | Isolated encrypted `pg_dump` -> `age` -> tamper rejection -> `pg_restore` -> `post_restore_reapply_acls.sql` -> live PostgREST drill (`npm run test:dr-drill`, see `docs/ops/DISASTER_RECOVERY_RUNBOOK.md`) | Live hosted Tier 0/Tier 1 backup activation (`BP-1`–`BP-4`) and hosted RPO/RTO measurement |
| **Observability & health** | `GET /api/v1/health` (maintenance-exempt), `X-Request-Id` correlation & secret-redacting JSON logs (`lib/ops/observability.ts`, `tests/ops/observability-and-health.test.ts`) + controlled 503 failure drill | External uptime monitor polling `GET https://rhyvia.app/api/v1/health?strict=1` + Vercel log drain / alert routing |
| **Push dispatch** | Unit tests confirming fail-closed `PUSH_DRY_RUN=true` (`tests/mobile/push-dispatch.test.ts`) | Deferred (mobile-only: FCM/APNs credentials & physical devices) |

---

## 5. Observability, Health Checks & Log Privacy Rules (Implemented & Verified Locally)

- **Health Endpoint (`GET /api/v1/health`):** Maintenance-exempt, rate-limited, `Cache-Control: private, no-store, max-age=0`, `X-Request-Id` echoed. Verifies live DB connectivity with a bounded 3s timeout (`200 healthy` vs. `503 unhealthy`; `?strict=1` fails closed when unconfigured) and reports strictly boolean non-secret capability readiness (`mediaPipelineConfigured`, `turnstileConfigured`, `workerHmacConfigured`).
- **Correlation & Redaction (`lib/ops/observability.ts`):** All core HTTP API routes (`/api/v1/health`, `/api/v1/meta`, `/api/venues/*`, `/api/songs`, `/api/geocode`) emit sanitized `X-Request-Id` response headers and structured single-line JSON error/warning logs (`ts`, `level`, `service`, `event`, `requestId`, `httpStatus`, `errorCode`); `/api/v1/media/internal/outbox-drain` emits `requestId` in structured JSON logs and error payloads.
- **Strict Log Privacy Policy:** `sanitizeLogFields` redacts passwords, tokens, JWTs, `Bearer` strings, `sb_secret_*` keys, AWS/R2 SigV4 URL parameters, emails, client IPs, and GPS coordinates (`lat`/`lng`). Never log raw request bodies, cookies, or signed private media URLs.
- **Recommended External Monitoring (Zero/Low Cost at Launch):** Poll `GET https://rhyvia.app/api/v1/health?strict=1` every 1–5 minutes and alert on HTTP `503` or timeout; alert on `health_check_database_failed`, `media_outbox_drain_error`, and `media_deletion_outbox` `dead_letter >= 1`.

---

## 6. External Service Dependency & Recovery Matrix

| Service | Owner | Current Status | Staging / Local Proof | Failure & Recovery Procedure |
| :--- | :--- | :--- | :--- | :--- |
| **Supabase (DB, Auth, Edge Functions)** | Project Owner | `Configured` (shared `dfngybicrsbgbdwcefin` on Free tier; migrations `20261203`–`20261205` pending `BP-3`) | Local ephemeral PG 17 + PostgREST `PASS`; isolated staging `BLOCKED` | [`docs/ops/DISASTER_RECOVERY_RUNBOOK.md`](./DISASTER_RECOVERY_RUNBOOK.md) + `post_restore_reapply_acls.sql` |
| **Vercel (Web Hosting)** | Project Owner | `Configured` (`rhyvia` preview `PASS`; `rhyvia-staging.vercel.app` stale at `4b6e820`) | PR #11 preview `PASS`; updated staging deploy `BLOCKED` (awaits owner approval) | Instant deployment rollback in Vercel Dashboard; enable `maintenance_active=true` |
| **Cloudflare R2 & CDN** | Project Owner | `Blocked` (prod buckets & staging credentials not provisioned locally) | Mock SigV4 + PostgreSQL concurrency tests `PASS`; live staging `BLOCKED` | [`docs/media/M8_OPERATIONS_RUNBOOK.md`](../media/M8_OPERATIONS_RUNBOOK.md) (token rotation, `CLOUDFLARE_IMAGES_ENABLED=false` kill-switch) |
| **Cloudflare Turnstile** | Project Owner | `Blocked` (live keys not provisioned locally) | Server-side unit verification `PASS`; live widget/siteverify `BLOCKED` | Rotate Turnstile secret in Vercel; verify `RHYVIA_TURNSTILE_ENFORCE=true` |
| **Transactional SMTP & DNS (`rhyvia.app`)** | Project Owner | `Blocked` (NS still parked on `apollo/athena.dns-parking.com`; no SPF/DKIM/DMARC) | Read-only `dig`/TLS probe confirmed parked state | Switch custom SMTP credentials in Supabase Auth; update SPF/DKIM/DMARC TXT records |
| **External Cron (`outbox-drain`)** | Project Owner | `Blocked` (placeholder template `config/workers.schedule.template.json` ready; not deployed) | Loopback HMAC verifier (`scripts/verify-outbox-worker.mjs`) + route tests `PASS` | Pause external cron during DB restore; rotate `RHYVIA_MEDIA_WORKER_SECRET` atomically |

---

## 7. Remaining Work Classified Against the Original Roadmap

The authoritative product roadmap remains [`docs/mobile/IMPLEMENTATION_ROADMAP.md`](../mobile/IMPLEMENTATION_ROADMAP.md) (`M0`–`M7`). Remaining operational work is classified below without reordering or replacing product milestones:

1. **Critical Stability Blockers (Must resolve before modifying shared/live staging DB):**
   - Separate staging from production (`rhyvia-staging` Supabase project) **OR** approve and verify `BP-1`–`BP-3` encrypted backup before applying `202612030001`–`202612050001` to `dfngybicrsbgbdwcefin`.
   - Deploy updated `feature/m7-9-pre-release-readiness` code to staging (replacing stale `4b6e820` on `rhyvia-staging.vercel.app`) and re-verify `/api/v1/health`, `/api/v1/meta`, `/api/venues/nearby`, `/privacy`, `/terms`, and Edge Functions.
2. **Milestone-Specific Prerequisites (Required only when reaching dependent mobile milestones):**
   - `M1`/`M4` mobile staging integration: dedicated staging Supabase + `staging.rhyvia.app` DNS + staging OAuth/R2 buckets.
   - `M6` mobile push: FCM service account JSON (`PRE-10`), APNs `.p8` key (`PRE-11`), `dispatch-push` scheduling (`PUSH_DRY_RUN=false`), physical iOS/Android devices (`PRE-13`, `PRE-14`).
   - `M7` store release: Apple Developer & Play Console IDs (`PRE-08`, `PRE-09`), `.well-known` production fingerprints, Apple Guideline 1.2 / 4.8 mobile UX prerequisites.
3. **Production Launch Blockers (Required before public Web launch on `https://rhyvia.app`):**
   - **Legal Finalization (Deferred by Owner):** Replace `(Pre-Release Draft)` banners and `[Placeholder ...]` blocks in `/privacy` and `/terms`.
   - **Domain Email, Support & Security Disclosure:** Provision monitored domain email/portal (`NEXT_PUBLIC_SUPPORT_EMAIL`/`NEXT_PUBLIC_SUPPORT_URL`), enable GitHub Private Vulnerability Reporting on `fishuvn/RHYVIA`, and merge `SECURITY.md` to `main`.
   - **Production SMTP + Web Password-Reset UX:** Configure custom SMTP + SPF/DKIM/DMARC in Supabase Auth; wire Web "Forgot password?" trigger + PKCE session exchange on `/auth/reset-password`.
   - **Production Backups & Infra Cutover (Gate E4):** Activate Tier 0/Tier 1 backups + live drill, migrate `rhyvia.app` DNS off registrar parking, provision production R2 public/private buckets + Turnstile keys + external signed `POST` cron for `outbox-drain`, apply pending migrations, and deploy updated `account-export`/`account-delete` Edge Functions.
4. **Post-MVP Improvements (Explicitly v1.1+):**
   - Shared Redis/KV rate-limit store for `/api/geocode` & `/api/venues/*` (`PRE-12`), mobile bulk song importer, offline vector tile packs, watched-venue proximity alerts, and Cloudflare Images paid tier evaluation.
