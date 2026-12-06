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
| **Account export / delete** | Unit & component tests (`tests/mobile/account-lifecycle.test.ts`, `tests/components/profile-workspace.test.tsx`), bounded pagination & payload-scrub tests | Deployed `account-export` / `account-delete` Edge Functions on `dfngybicrsbgbdwcefin` invoked from `https://rhyvia.app/profile?tab=security` |
| **Push dispatch** | Unit tests confirming fail-closed `PUSH_DRY_RUN=true` (`tests/mobile/push-dispatch.test.ts`) | Deferred (mobile-only: FCM/APNs credentials & physical devices) |

---

## 5. Remaining Blockers Split: Web-Only Launch vs. Deferred Mobile-Only

### Remaining **Web-Only Public Launch Blockers**
1. **Legal Finalization (Deferred by Owner):** Finalize individual/entity operator notice, correspondence address, governing law/jurisdiction, minimum age & signup consent, limitation of liability, copyright/takedown/counter-notice/repeat-infringer policy, and statutory privacy rights in `/privacy` and `/terms`, then remove `(Pre-Release Draft)` banners and `[Placeholder ...]` blocks.
2. **Domain Email, Support & Security Disclosure Activation:** Provision monitored domain email/portal (`NEXT_PUBLIC_SUPPORT_EMAIL` / `NEXT_PUBLIC_SUPPORT_URL`), enable GitHub Private Vulnerability Reporting on `fishuvn/RHYVIA`, merge `SECURITY.md` to `main`, and author a security incident response / breach notification runbook.
3. **Production Transactional SMTP + Web Password-Reset UX:** Select & configure custom SMTP + SPF/DKIM/DMARC in Supabase Auth; wire Web "Forgot password?" UI + PKCE recovery session exchange on `/auth/reset-password`.
4. **Production Database Backups & Recovery Floor:** Approve and activate at least Tier 0 encrypted daily `pg_dump` (or Tier 1 Supabase Pro) + execute one verified restore drill + `post_restore_reapply_acls.sql`.
5. **Production Infrastructure Cutover (Gate E4):** Provision production DNS (`rhyvia.app`), production Cloudflare R2 public + private buckets, live Cloudflare Turnstile keys, external signed `POST` cron for `outbox-drain`, apply pending migrations (`202612030001`..`202612050001`) after `BP-3` backup, and deploy updated `account-delete` / `account-export` Edge Functions.

### **Deferred Mobile-Only Blockers** (Do NOT Block Public Web Launch)
1. Live FCM / APNs push notification credentials, `dispatch-push` scheduling (`PUSH_DRY_RUN=false`), and physical device delivery testing.
2. Replacing `REPLACE_WITH_*` placeholders in `public/.well-known/apple-app-site-association` and `public/.well-known/assetlinks.json`.
3. Mobile custom-scheme OAuth redirects (`rhyvia://auth/callback`), store signing keys, and Apple/Google store metadata.
4. Apple App Store Guideline 1.2 / 4.8 mobile prerequisites (`user_blocks`, non-forum UGC flagging UI, Sign in with Apple evaluation).
