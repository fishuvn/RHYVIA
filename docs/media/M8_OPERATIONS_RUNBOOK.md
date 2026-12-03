# RHYVIA M8.7 — Media Operations Runbook & Provider Configuration Reference

> **Scope**: Server-side media pipeline operations, deletion outbox recovery, orphan cleanup, monitoring, and Cloudflare staging/production prerequisites. **Contains variable names only — zero credentials.**

---

## 1. Provider Configuration Reference (Server-Only Environment Variables)

All Cloudflare R2 and Supabase service-role credentials are **strictly server-only**. Never expose any variable below with a `NEXT_PUBLIC_` prefix or embed them in Web/Android/Apple bundles.

| Variable Name | Required | Example / Format | Purpose |
| :--- | :---: | :--- | :--- |
| `RHYVIA_MEDIA_PROVIDER` | Optional | `cloudflare_r2` | Active storage provider (`cloudflare_r2` default). Fails closed if required R2 vars are absent; never silently falls back. |
| `CLOUDFLARE_R2_ACCOUNT_ID` | **Yes** | `<32-char Cloudflare account ID>` | Builds default R2 S3 endpoint `https://<accountId>.r2.cloudflarestorage.com`. |
| `CLOUDFLARE_R2_BUCKET` | **Yes** | `rhyvia-media-staging` | Target public R2 Standard bucket name (3–63 lowercase alphanumeric/hyphen chars). Must differ from `CLOUDFLARE_R2_PRIVATE_BUCKET`. |
| `CLOUDFLARE_R2_PRIVATE_BUCKET` | **Yes** | `rhyvia-media-private-staging` | Dedicated private R2 bucket for `report_media` (`m/rm/*`) with public access disabled (3–63 lowercase alphanumeric/hyphen chars, distinct from `CLOUDFLARE_R2_BUCKET`). |
| `RHYVIA_APP_ENV` | **Yes** (server) | `staging` / `production` | Trusted server-only runtime label. Fails closed on staging/preview/development/test/malformed/conflicting signals so non-production runtimes cannot target protected production buckets or run `outbox-drain` by default. |
| `RHYVIA_MEDIA_WORKER_ALLOW_STAGING` | Optional | `false` (default) | Explicit opt-in required to run `outbox-drain` in non-production environments (still blocked if targeting protected production buckets). |
| `RHYVIA_MEDIA_PRODUCTION_BUCKETS` | Optional | `rhyvia,rhyvia-media-private` | Additional comma-separated protected production R2 bucket names blocked on non-production runtimes. |
| `CLOUDFLARE_R2_ACCESS_KEY_ID` | **Yes** | `<R2 S3 API Access Key ID>` | Least-privilege R2 Object Read & Write token scoped to this single bucket. |
| `CLOUDFLARE_R2_SECRET_ACCESS_KEY` | **Yes** | `<R2 S3 API Secret Access Key>` | SigV4 signing secret (never logged, never in client responses). |
| `CLOUDFLARE_R2_ENDPOINT` | Optional | `https://<accountId>.r2.cloudflarestorage.com` | Explicit S3 endpoint override (e.g., local MinIO/emulator in CI tests). |
| `CLOUDFLARE_R2_PUBLIC_BASE_URL` | **Yes** (public media) | `https://media-staging.rhyvia.app` | HTTPS custom domain for public `venue_photo` & `avatar` delivery (private IPs & credentials rejected). |
| `CLOUDFLARE_IMAGES_ENABLED` | Optional | `false` / `true` | Enables `/cdn-cgi/image/...` approved variant URLs (`thumb`, `card`, `detail`). Default `false` (direct R2 delivery). |
| `CLOUDFLARE_IMAGES_TRANSFORM_BASE_URL` | Conditional | `https://media-staging.rhyvia.app` | Custom Cloudflare zone origin where Image Transformations are enabled (required if `CLOUDFLARE_IMAGES_ENABLED=true` and differs from `CLOUDFLARE_R2_PUBLIC_BASE_URL`). |
| `RHYVIA_MEDIA_UPLOAD_TTL_SECONDS` | Optional | `300` (bounded `60..900`) | Presigned `PUT` upload grant expiration window. |
| `RHYVIA_MEDIA_SIGNED_READ_TTL_SECONDS` | Optional | `300` (bounded `60..900`) | Short-lived presigned `GET` TTL for private `report_media` objects. |
| `RHYVIA_MEDIA_TIMEOUT_MS` | Optional | `10000` (bounded `1000..30000`) | Per-attempt R2 HTTP request timeout. |
| `RHYVIA_MEDIA_MAX_RETRIES` | Optional | `2` (bounded `0..5`) | Bounded retry count for transient `429`/`5xx`/network failures. |
| `SUPABASE_SERVICE_ROLE_KEY` | **Yes** | `<Supabase service_role key>` | Server-only access for `media_objects`, `media_deletion_outbox`, and worker RPCs. |

---

## 2. Cloudflare Account Resources Required for Future Staging Integration Gate

M8 intentionally creates **zero** external Cloudflare resources. Before approving a future staging integration gate, an operator must provision:

1. **Cloudflare R2 Standard Bucket (Staging)**: e.g., `rhyvia-media-staging` (do NOT share with production).
2. **Bucket CORS Policy (Staging)**: Allow `PUT` from `https://rhyvia-staging.vercel.app` (and local dev origin if needed) with allowed header `Content-Type` and `MaxAgeSeconds: 3600`. Native Android/Apple clients do not require CORS.
3. **Custom Public Delivery Domain & Dedicated Private Bucket (Staging)**:
   - **Mandatory Separation (`lib/media/config.ts` enforces distinct buckets):** Provision **two separate staging R2 buckets**:
     - Public bucket (e.g., `rhyvia-media-staging`) connected to `media-staging.rhyvia.app` for public `venue_photo` & `avatar` assets.
     - Private bucket (e.g., `rhyvia-media-private-staging`) with public access **disabled** so `report_media` (`m/rm/*`) is accessible **only** via short-lived S3 SigV4 presigned URLs. Single-bucket sharing is rejected fail-closed at startup.
4. **Scoped R2 API Token (Staging)**: Object Read & Write permission scoped strictly to the staging bucket(s) — never Account Admin or Global API Key.
5. **Cloudflare Images Transformations (Optional)**: Enable Image Transformations on the custom zone ONLY after verifying the account plan's 5,000 free unique transformations/month cap and billing alert threshold. Keep `CLOUDFLARE_IMAGES_ENABLED=false` until verified.
6. **Vercel & Supabase Staging Env Vars**: Set the server-only env vars from Section 1 on Vercel staging (`rhyvia-staging`) and staging Supabase Edge Functions.

---

## 3. Routine Background Operations & Production Cron Specification

> **Status**: Application-side worker endpoints and replay guards are implemented and tested; **live scheduler provisioning (Cloudflare Workers Cron or external cron runner) is deferred to the separately approved Gate E4/E6 provisioning step.**

### A. Durable Deletion Outbox Worker & Expired Upload Sweeper
- **Endpoint**: `POST https://rhyvia.app/api/v1/media/internal/outbox-drain` (`GET` returns `405 Method Not Allowed`; `Cache-Control: private, no-store`).
- **Recommended Schedule**: Every **5 minutes** (`*/5 * * * *`) — each invocation runs `sweepExpiredPendingUploads(sweepLimit=50)` followed by `processDeletionOutboxBatch(drainLimit=25, leaseSeconds=60)` within a bounded `maxDurationMs=20000` execution budget.
- **Required Secrets & Authentication**:
  - `RHYVIA_MEDIA_WORKER_SECRET` (>= 16 chars; >= 32 random bytes recommended in production), passed via `X-Rhyvia-Media-Worker-Secret`.
  - **Recommended Production Replay Protection (`RHYVIA_MEDIA_WORKER_REQUIRE_HMAC=true`)**:
    - `X-Rhyvia-Worker-Timestamp`: Unix epoch seconds (must be within ±300s of server time).
    - `X-Rhyvia-Worker-Idempotency-Key`: unique per scheduled tick (e.g., `outbox-2026-12-03T08:05Z`).
    - `X-Rhyvia-Worker-Signature`: `sha256=<hex(HMAC-SHA256(secret, "${timestamp}.POST./api/v1/media/internal/outbox-drain.${idempotencyKey}"))>`.
  - Optional `CRON_SECRET` (`Authorization: Bearer <CRON_SECRET>`) is supported only when `RHYVIA_MEDIA_WORKER_REQUIRE_HMAC=false`.
- **RPCs (service_role only)**: `public.claim_media_deletion_jobs(p_limit, p_lease_seconds, p_provider, p_allowed_buckets)` (strictly scoped `FOR UPDATE SKIP LOCKED` + lease; rejects NULL/empty/invalid/mixed-environment scope fail-closed) and `public.complete_media_deletion_job(job_id, succeeded, error_code)`.
- **Retry & Dead-Letter Policy**: Exponential backoff `min(3600s, 2^attempts * 15s)` up to `max_attempts = 8`, then transitions to `status = 'dead_letter'` and `media_objects.deletion_status = 'failed'`.
- **Missed or Duplicate Invocation Safety**:
  - Duplicate concurrent ticks cannot double-claim jobs because `claim_media_deletion_jobs` locks rows with `FOR UPDATE SKIP LOCKED` and leases them for `leaseSeconds`; signed duplicate ticks within 300s are also rejected with `409 WORKER_REPLAY`.
  - Missed ticks catch up automatically across subsequent 5-minute runs without losing expired pending uploads (`sweepExpiredPendingUploads` is idempotent).
- **Observability (Zero Secrets / Zero PII)**: Every successful run logs one structured JSON line (`event: "media_outbox_drain"`, `appEnv`, `requestId`, `authMode`, `durationMs`, `swept`, `claimed`, `completed`, `retried`, `routingRejected`, `completionErrors`, `budgetExhausted`); any per-job DB completion failure logs `event: "media_outbox_drain_completion_errors"`; any unhandled or provider failure logs one structured JSON error line (`event: "media_outbox_drain_error"`, `appEnv`, `requestId`, `authMode`, `durationMs`, `code`, `httpStatus`, `retryable`).

### B. Push Notification Dispatch Worker (Dry-Run Until Gate E6)
- **Endpoint**: `POST https://<prod-supabase-ref>.supabase.co/functions/v1/dispatch-push`
- **Recommended Schedule**: Every **5 minutes** (`*/5 * * * *`) once enabled in Gate E6.
- **Required Secrets**: `RHYVIA_PUSH_WEBHOOK_SECRET` via `X-Rhyvia-Webhook-Secret`; keep `PUSH_DRY_RUN=true` until Gate E6 live push approval.

---

## 4. Monitoring & Alert Thresholds

| Metric / Query | Healthy Baseline | Alert Threshold | Action |
| :--- | :--- | :--- | :--- |
| Pending `media_deletion_outbox` age | < 10 min | > 30 min | Check worker schedule & R2 API token validity. |
| `media_deletion_outbox` rows in `dead_letter` | `0` | `>= 1` | Inspect `last_error_code`, fix auth/bucket config, reset `status = 'pending', attempts = 0` for replay. |
| `media_objects` in `status = 'failed'` (24h) | < 2% of uploads | > 10% of uploads | Inspect `failure_code` (`MIME_MISMATCH`, `DECOMPRESSION_BOMB`, `UNSTRIPPED_METADATA`, `TIMEOUT`). |
| R2 Storage / Class A / Class B usage | < 70% free tier | >= 80% free tier | Review per-user quotas (`MEDIA_USER_QUOTA_LIMITS`), verify sweeper ran, audit cache hit ratio. |
| Cloudflare Images unique transformations | < 4,000 / mo (Free tier cap 5,000) | >= 4,000 / mo | Check for unexpected cache misses or non-variant URLs; disable `CLOUDFLARE_IMAGES_ENABLED` if approaching Free plan `9422` cutoff. |

---

## 5. Incident Response Playbooks

### Incident 1: R2 API Token Compromised or Expired (`AUTH_ERROR` / HTTP 403)
1. Rotate the scoped R2 API token in Cloudflare Dashboard.
2. Update `CLOUDFLARE_R2_ACCESS_KEY_ID` and `CLOUDFLARE_R2_SECRET_ACCESS_KEY` in server env (never in client builds).
3. Verify `DELETE` / `HEAD` / `PUT` succeed; requeue any `dead_letter` outbox jobs failed with `AUTH_ERROR`.

### Incident 2: Unexpected Storage Growth / Abuse Spike
1. Query top owners in `public.media_objects` by `COUNT(*)` and `SUM(byte_size)` over last 24h.
2. Ban abusive account via existing `set_user_ban()` RPC (immediately blocks all new `/api/v1/media/upload-authorizations` with `403 SUSPENDED`).
3. Run expired pending upload sweep and outbox drain to reclaim abandoned blobs.

### Incident 3: Cloudflare Images Transformation Limit Hit (Error `9422`)
1. Immediately set `CLOUDFLARE_IMAGES_ENABLED=false` on the server — delivery seamlessly serves direct immutable R2 URLs without transformation fees or `9422` errors.
2. Investigate cache hit ratio or upgrade plan only after explicit cost approval.
